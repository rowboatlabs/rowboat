import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { WorkDir } from '../../config/config.js';
import type { EmailProviderId, SendReplyOptions, SendReplyResult } from './provider.js';
import type { ScheduledReminder } from './scheduled.js';
import { classifySendFailure, type SendFailureKind } from './send-errors.js';

// Outbox (2026-12-19, 16:00 IST email cycle: offline resilience). A send that
// fails because the network is down or the provider is briefly unwell used to
// end in a "Send failed" toast, with the words left in an open composer the
// user might close. Now the message waits in email_outbox.json and goes when
// the network is back: the composer closes, the thread shows it as queued,
// and nothing is ever dropped without the user saying so.
//
// The rule for retries is the one scheduled.ts set: sending twice is worse
// than asking. A failure that never reached the provider (offline) or that
// the provider called temporary (5xx, 429) retries on its own, backing off.
// A refusal (4xx) stops and waits for the user. A failure after the request
// went out (timeout, reset) may have sent it: the outbox gives every message
// its own Message-ID and asks the mailbox before trying again. When the
// mailbox can't say (Outlook, for now), the message is held for the user to
// check Sent.

export const OUTBOX_FILE = path.join(WorkDir, 'email_outbox.json');

const CHECK_EVERY_MS = 15 * 1000;
/** First retry after about this long; doubles per attempt up to MAX_BACKOFF_MS. */
export const BASE_BACKOFF_MS = 15 * 1000;
export const MAX_BACKOFF_MS = 15 * 60 * 1000;

export type OutboxStatus =
    /** Waiting for `nextAttemptAt` (or the network). */
    | 'queued'
    /** A try is in flight. */
    | 'sending'
    /** Stopped: the provider refused it, or it may already have gone. The user decides. */
    | 'failed'
    /** Taken out to edit in the composer; kept until the edited copy is sent or queued. */
    | 'editing';

export interface OutboxItem {
    queueId: string;
    /** The thread a reply goes into; none for a new message. */
    threadId?: string;
    /** The account it was written from; a different account never sends it. */
    account: { provider: EmailProviderId; email?: string };
    payload: SendReplyOptions;
    queuedAt: string;
    attempts: number;
    lastError?: string;
    /** How the last try failed (send-errors.ts). */
    lastErrorKind?: SendFailureKind;
    status: OutboxStatus;
    nextAttemptAt: string;
    /** The last try may have gone: ask the mailbox before sending again. */
    verifyFirst?: boolean;
    /** The mailbox draft holding the same words, deleted once it is sent. */
    draftId?: string;
    /** "Remind me if no reply" chosen in the composer, started when it goes. */
    reminder?: ScheduledReminder;
}

export function listOutbox(): OutboxItem[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf-8')) as { items?: unknown };
        const items = Array.isArray(parsed?.items) ? parsed.items as OutboxItem[] : [];
        return items
            .filter((i) => i && typeof i.queueId === 'string' && i.payload && typeof i.payload.to === 'string')
            .sort((a, b) => Date.parse(a.queuedAt) - Date.parse(b.queuedAt));
    } catch {
        return [];
    }
}

function writeOutbox(items: OutboxItem[]): void {
    fs.mkdirSync(path.dirname(OUTBOX_FILE), { recursive: true });
    const tmp = `${OUTBOX_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2));
    fs.renameSync(tmp, OUTBOX_FILE);
}

function update(queueId: string, change: (i: OutboxItem) => OutboxItem | null): OutboxItem | null {
    let result: OutboxItem | null = null;
    const out: OutboxItem[] = [];
    for (const i of listOutbox()) {
        if (i.queueId !== queueId) { out.push(i); continue; }
        const next = change(i);
        if (next) { out.push(next); result = next; }
    }
    writeOutbox(out);
    return result;
}

/**
 * Full-jitter exponential backoff: a random wait between half and all of
 * BASE·2^(attempts−1), capped, so many queued sends don't retry in lockstep.
 */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
    const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1));
    return Math.round(ceiling * (0.5 + random() / 2));
}

/** A Message-ID for one outbox message, on the sender's domain. */
export function outboxMessageId(queueId: string, fromEmail?: string): string {
    const domain = fromEmail?.split('@')[1]?.trim() || 'rowboat.local';
    return `<rowboat-outbox-${queueId}@${domain}>`;
}

export interface OutboxDeps {
    activeAccount: () => Promise<{ provider: EmailProviderId; email?: string } | null>;
    send: (payload: SendReplyOptions) => Promise<SendReplyResult>;
    /** Is it in Sent? null when the mailbox can't say. */
    findSent: (clientMessageId: string) => Promise<boolean | null>;
    deleteDraft: (draftId: string) => Promise<unknown>;
    notify: (title: string, message: string) => void;
    /** Set the follow-up reminder a send carried, once it has gone. */
    remind?: (item: OutboxItem, threadId: string, remindAt: Date) => Promise<unknown>;
    /** Whether the provider can look a Message-ID up in Sent at all. */
    canVerify: (provider: EmailProviderId) => boolean;
    random?: () => number;
}

export type OutboxSendResult =
    | { status: 'sent'; messageId?: string; threadId?: string }
    | { status: 'queued'; queueId: string; error?: string; kind?: SendFailureKind }
    | { status: 'failed'; error: string };

export interface OutboxSendInput {
    payload: SendReplyOptions;
    draftId?: string;
    reminder?: ScheduledReminder;
    /** The renderer knows it is offline: queue without trying. */
    offline?: boolean;
    /** An outbox item this send replaces (edited from the outbox). */
    replaces?: string;
}

function describe(i: Pick<OutboxItem, 'payload'>): string {
    return `“${i.payload.subject || '(No subject)'}” to ${i.payload.to}`;
}

/**
 * The composer's send. The message is written to the outbox before the first
 * try, so a crash mid-send leaves it on disk. Sent: removed. Offline or a
 * temporary failure: stays queued for the drain loop. Refused: removed and the
 * error returned, so the composer stays open with the words in it, as before.
 */
export async function sendOrQueue(input: OutboxSendInput, deps: OutboxDeps, now: Date = new Date()): Promise<OutboxSendResult> {
    if (!input.payload.to?.trim()) return { status: 'failed', error: 'Add at least one recipient.' };
    const account = await deps.activeAccount();
    if (!account) return { status: 'failed', error: 'Email is not connected.' };
    const queueId = randomUUID();
    const item: OutboxItem = {
        queueId,
        threadId: input.payload.threadId,
        account,
        payload: { ...input.payload, clientMessageId: outboxMessageId(queueId, account.email) },
        queuedAt: now.toISOString(),
        attempts: 0,
        status: input.offline ? 'queued' : 'sending',
        nextAttemptAt: now.toISOString(),
        ...(input.draftId ? { draftId: input.draftId } : {}),
        ...(input.reminder && input.reminder.afterMs > 0 ? { reminder: input.reminder } : {}),
    };
    // The edited copy takes the old one's place only once it is safely sent
    // or queued; a refusal leaves the old one in the outbox.
    const dropReplaced = () => { if (input.replaces) update(input.replaces, () => null); };
    writeOutbox([...listOutbox(), input.offline ? { ...item, lastError: 'Offline', lastErrorKind: 'offline' } : item]);
    if (input.offline) {
        dropReplaced();
        return { status: 'queued', queueId, error: 'Offline', kind: 'offline' };
    }

    const outcome = await attempt(item, deps, now, { immediate: true });
    if (outcome.status === 'failed') {
        // The composer is still open with the words in it: the user fixes it
        // there, so the outbox doesn't keep a second copy.
        update(queueId, () => null);
        return outcome;
    }
    dropReplaced();
    return outcome;
}

/**
 * One try at an item already marked 'sending'. Leaves the file as the outcome
 * says. `immediate`: the composer's own first try, whose caller still sets the
 * reminder and removes the draft itself, as it did before the outbox.
 */
async function attempt(item: OutboxItem, deps: OutboxDeps, now: Date, opts: { immediate?: boolean } = {}): Promise<OutboxSendResult> {
    let result: SendReplyResult;
    try {
        result = await deps.send(item.payload);
    } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
    }
    if (!result.error) {
        if (opts.immediate) update(item.queueId, () => null);
        else await finish(item, result, deps, now);
        return { status: 'sent', messageId: result.messageId, threadId: result.threadId };
    }
    const kind = classifySendFailure(result);
    const attempts = item.attempts + 1;
    if (kind === 'permanent') {
        update(item.queueId, (cur) => ({ ...cur, status: 'failed', attempts, lastError: result.error, lastErrorKind: kind }));
        return { status: 'failed', error: result.error! };
    }
    update(item.queueId, (cur) => ({
        ...cur,
        status: 'queued',
        attempts,
        lastError: result.error,
        lastErrorKind: kind,
        verifyFirst: kind === 'ambiguous' || cur.verifyFirst,
        nextAttemptAt: new Date(now.getTime() + backoffMs(attempts, deps.random)).toISOString(),
    }));
    return { status: 'queued', queueId: item.queueId, error: result.error, kind };
}

async function finish(item: OutboxItem, result: SendReplyResult, deps: OutboxDeps, now: Date): Promise<void> {
    update(item.queueId, () => null);
    const threadId = result.threadId ?? item.threadId;
    if (item.reminder && threadId && deps.remind) {
        await deps.remind(item, threadId, new Date(now.getTime() + item.reminder.afterMs))
            .catch((err) => console.warn('[Outbox] reminder not set:', err));
    }
    if (item.draftId) await deps.deleteDraft(item.draftId).catch(() => { /* Best effort: the message is sent; a stale draft can be deleted by hand */ });
}

/**
 * Send what is due, one at a time. `force` (Retry now, the network coming
 * back) ignores the backoff wait. Returns the queue ids sent.
 */
export async function drainOutbox(deps: OutboxDeps, now: Date = new Date(), opts: { force?: boolean } = {}): Promise<string[]> {
    const due = listOutbox().filter((i) => i.status === 'queued' && (opts.force || Date.parse(i.nextAttemptAt) <= now.getTime()));
    const sent: string[] = [];
    for (const item of due) {
        const account = await deps.activeAccount();
        if (!account) {
            // Not connected (signed out, or the token is refreshing): wait, don't fail.
            update(item.queueId, (cur) => ({ ...cur, lastError: 'Email is not connected.', nextAttemptAt: new Date(now.getTime() + backoffMs(cur.attempts + 1, deps.random)).toISOString() }));
            continue;
        }
        if (account.provider !== item.account.provider || (item.account.email && account.email && account.email.toLowerCase() !== item.account.email.toLowerCase())) {
            const error = 'A different email account is connected now.';
            update(item.queueId, (cur) => ({ ...cur, status: 'failed', lastError: error, lastErrorKind: 'permanent' }));
            deps.notify('Queued email not sent', `${describe(item)}: ${error}`);
            continue;
        }
        if (item.verifyFirst) {
            const clientId = item.payload.clientMessageId;
            const found = clientId && deps.canVerify(item.account.provider) ? await deps.findSent(clientId) : null;
            if (found === true) {
                await finish(item, { threadId: item.threadId }, deps, now);
                sent.push(item.queueId);
                continue;
            }
            if (found === null) {
                if (!clientId || !deps.canVerify(item.account.provider)) {
                    // The mailbox can't tell us whether the first try went: ask the user.
                    const error = 'The connection dropped while sending. It may have gone: check Sent before retrying.';
                    update(item.queueId, (cur) => ({ ...cur, status: 'failed', lastError: error, lastErrorKind: 'ambiguous' }));
                    deps.notify('Queued email may not have sent', `${describe(item)}: check Sent before retrying.`);
                } else {
                    // Couldn't ask (still offline): wait and ask again.
                    update(item.queueId, (cur) => ({ ...cur, nextAttemptAt: new Date(now.getTime() + backoffMs(cur.attempts + 1, deps.random)).toISOString() }));
                }
                continue;
            }
            // found === false: it never went, so sending is safe.
        }
        const marked = update(item.queueId, (cur) => ({ ...cur, status: 'sending', verifyFirst: false }));
        if (!marked) continue;
        const outcome = await attempt(marked, deps, now);
        if (outcome.status === 'sent') sent.push(item.queueId);
        if (outcome.status === 'failed') deps.notify('Queued email not sent', `${describe(item)}: ${outcome.error}`);
    }
    return sent;
}

/** Retry now: back to the queue, due at once. A held "may have sent" is the user's call to send anyway. */
export function retryOutboxItem(queueId: string, now: Date = new Date()): { ok: boolean; error?: string } {
    try {
        const next = update(queueId, (cur) => cur.status === 'sending' ? cur : {
            ...cur, status: 'queued', nextAttemptAt: now.toISOString(),
            // The user looked in Sent and chose to send: don't ask the mailbox again.
            verifyFirst: cur.lastErrorKind === 'ambiguous' && cur.status === 'failed' ? false : cur.verifyFirst,
        });
        return next ? { ok: true } : { ok: false, error: 'Not in the outbox.' };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/** Discard: only ever on the user's word (the outbox's Discard). */
export function cancelOutboxItem(queueId: string): { ok: boolean; error?: string } {
    try {
        const item = listOutbox().find((i) => i.queueId === queueId);
        if (!item) return { ok: false, error: 'Not in the outbox.' };
        if (item.status === 'sending') return { ok: false, error: 'It is sending right now.' };
        update(queueId, () => null);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Edit draft: hold the item out of the drain loop and hand back its payload
 * for the composer. It stays on disk until the edited copy is sent or queued
 * (sendOrQueue `replaces`), or the user discards it; closing the composer
 * without sending leaves it in the outbox to come back to.
 */
export function editOutboxItem(queueId: string): { ok: true; item: OutboxItem } | { ok: false; error: string } {
    try {
        const item = listOutbox().find((i) => i.queueId === queueId);
        if (!item) return { ok: false, error: 'Not in the outbox.' };
        if (item.status === 'sending') return { ok: false, error: 'It is sending right now.' };
        const next = update(queueId, (cur) => ({ ...cur, status: 'editing' }));
        return next ? { ok: true, item: next } : { ok: false, error: 'Not in the outbox.' };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Items left 'sending' by an app that stopped mid-send: they may have gone,
 * so the next try asks the mailbox first. Items left 'editing' go back to
 * the queue's failed list so they are seen, not silently sent.
 */
export function recoverInterrupted(): void {
    const items = listOutbox();
    if (!items.some((i) => i.status === 'sending' || i.status === 'editing')) return;
    writeOutbox(items.map((i) => {
        if (i.status === 'sending') return { ...i, status: 'queued', verifyFirst: true, lastError: 'The app stopped while sending.', lastErrorKind: 'ambiguous' };
        if (i.status === 'editing') return { ...i, status: 'failed', lastError: 'You were editing this when the app closed.' };
        return i;
    }));
}

/** What the renderer sees of an item: no attachment bytes, no Message-ID. */
export function outboxItemInfo(i: OutboxItem) {
    return {
        queueId: i.queueId,
        threadId: i.threadId,
        to: i.payload.to,
        cc: i.payload.cc,
        subject: i.payload.subject,
        bodyHtml: i.payload.bodyHtml,
        bodyText: i.payload.bodyText,
        attachmentCount: i.payload.attachments?.length ?? 0,
        queuedAt: i.queuedAt,
        attempts: i.attempts,
        lastError: i.lastError,
        lastErrorKind: i.lastErrorKind,
        status: i.status,
        nextAttemptAt: i.nextAttemptAt,
    };
}

let timer: ReturnType<typeof setInterval> | null = null;
let draining = false;

function liveDeps(): OutboxDeps {
    return {
        activeAccount: async () => {
            const provider = await (await import('./active-provider.js')).getActiveEmailProviderId();
            if (!provider) return null;
            const email = await (await import('./dispatcher.js')).getAccountEmail().catch(() => null);
            return { provider, ...(email ? { email } : {}) };
        },
        send: async (payload) => (await import('./dispatcher.js')).sendThreadReply(payload),
        findSent: async (id) => (await import('./dispatcher.js')).findSentMessage(id),
        canVerify: (provider) => provider === 'google',
        deleteDraft: async (draftId) => (await import('./dispatcher.js')).deleteThreadDraft(draftId),
        remind: async (item, threadId, remindAt) => (await import('./reminders.js')).remindOnThread(threadId, {
            remindAt: remindAt.toISOString(),
            trigger: item.reminder?.trigger ?? 'no_reply',
            sent: { to: item.payload.to, cc: item.payload.cc, subject: item.payload.subject, bodyText: item.payload.bodyText },
        }),
        notify: (title, message) => {
            // Email notices share the email toggle in Settings › Notifications.
            void import('../../application/notification/notifier.js').then(({ notifyIfEnabled }) =>
                notifyIfEnabled('new_email', { title, message }));
        },
    };
}

/** The composer's send, with the app's own provider and notifier. */
export function sendOrQueueLive(input: OutboxSendInput): Promise<OutboxSendResult> {
    return sendOrQueue(input, liveDeps());
}

/** Drain now (the renderer saw the network come back, or Retry now). Skips if a drain is running. */
export async function drainOutboxNow(opts: { force?: boolean } = {}): Promise<{ sent: number }> {
    if (draining) return { sent: 0 };
    draining = true;
    try {
        return { sent: (await drainOutbox(liveDeps(), new Date(), opts)).length };
    } catch (err) {
        console.warn('[Outbox] drain failed:', err);
        return { sent: 0 };
    } finally {
        draining = false;
    }
}

/** Start the drain loop (boot/services.ts, beside the scheduled-send loop). */
export function init(): void {
    if (timer) return;
    recoverInterrupted();
    void drainOutboxNow();
    timer = setInterval(() => { void drainOutboxNow(); }, CHECK_EVERY_MS);
}
