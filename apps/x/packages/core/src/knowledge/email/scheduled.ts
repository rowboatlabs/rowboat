import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { WorkDir } from '../../config/config.js';
import type { EmailProviderId, SendReplyOptions, SendReplyResult } from './provider.js';
import type { ReminderTrigger } from './reminders.js';

// Schedule send (2026-12-18, Superhuman-style "send later" in the local email
// view). Neither provider path here can hand a send to the mailbox to do
// later (Gmail has no scheduled send in its API; Outlook's deferred delivery
// would need its own edit and cancel through the Outbox), so this machine
// sends: the message waits in email_scheduled.json and a loop sends it when
// due. The composer also saves it as a draft first, so the words are in the
// mailbox whatever happens here. If the app was closed at the time, the
// message goes on the next launch with a "sent late" notice.
//
// A send that was in flight when the app stopped is marked failed, never
// retried: it may already have gone, and sending twice is worse than asking.

export const SCHEDULED_FILE = path.join(WorkDir, 'email_scheduled.json');

/** How long past due a send may go before it counts as late. */
export const LATE_AFTER_MS = 2 * 60 * 1000;
const CHECK_EVERY_MS = 30 * 1000;

export interface ScheduledSend {
    id: string;
    /** ISO time to send. */
    sendAt: string;
    createdAt: string;
    /** The account it was written from; a different account never sends it. */
    provider: EmailProviderId;
    /** The mailbox draft holding the same message, deleted once sent. */
    draftId?: string;
    payload: SendReplyOptions;
    status: 'scheduled' | 'sending' | 'failed';
    error?: string;
    /**
     * "Remind me if no reply" chosen in the composer (2026-12-19): the
     * reminder starts when the message actually goes, `afterMs` later.
     */
    reminder?: ScheduledReminder;
}

export interface ScheduledReminder {
    afterMs: number;
    trigger: ReminderTrigger;
}

export function listScheduledSends(): ScheduledSend[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(SCHEDULED_FILE, 'utf-8')) as { sends?: unknown };
        const sends = Array.isArray(parsed?.sends) ? parsed.sends as ScheduledSend[] : [];
        return sends
            .filter((s) => s && typeof s.id === 'string' && Number.isFinite(Date.parse(s.sendAt)) && s.payload)
            .sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
    } catch {
        return [];
    }
}

function writeScheduledSends(sends: ScheduledSend[]): void {
    fs.mkdirSync(path.dirname(SCHEDULED_FILE), { recursive: true });
    const tmp = `${SCHEDULED_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ sends }, null, 2));
    fs.renameSync(tmp, SCHEDULED_FILE);
}

function update(id: string, change: (s: ScheduledSend) => ScheduledSend | null): void {
    const out: ScheduledSend[] = [];
    for (const s of listScheduledSends()) {
        if (s.id !== id) { out.push(s); continue; }
        const next = change(s);
        if (next) out.push(next);
    }
    writeScheduledSends(out);
}

export function scheduleSend(
    input: { payload: SendReplyOptions; sendAt: string; draftId?: string; provider: EmailProviderId | null; reminder?: ScheduledReminder },
    now: Date = new Date(),
): { ok: true; send: ScheduledSend } | { ok: false; error: string } {
    const sendAtMs = Date.parse(input.sendAt);
    if (!Number.isFinite(sendAtMs)) return { ok: false, error: 'Invalid send time.' };
    if (sendAtMs <= now.getTime()) return { ok: false, error: 'Pick a time in the future.' };
    if (!input.provider) return { ok: false, error: 'Email is not connected.' };
    if (!input.payload.to?.trim()) return { ok: false, error: 'Add at least one recipient.' };
    try {
        // One schedule per draft: scheduling the same draft again moves it.
        const others = listScheduledSends().filter((s) => !input.draftId || s.draftId !== input.draftId);
        const send: ScheduledSend = {
            id: randomUUID(),
            sendAt: new Date(sendAtMs).toISOString(),
            createdAt: now.toISOString(),
            provider: input.provider,
            draftId: input.draftId,
            payload: input.payload,
            status: 'scheduled',
            ...(input.reminder && input.reminder.afterMs > 0 ? { reminder: input.reminder } : {}),
        };
        writeScheduledSends([...others, send]);
        return { ok: true, send };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/** Drop a scheduled send; its draft stays in the mailbox. */
export function cancelScheduledSend(id: string): { ok: boolean; error?: string } {
    try {
        update(id, () => null);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/** Put a failed send back in the queue for the next check. */
export function retryScheduledSend(id: string): { ok: boolean; error?: string } {
    try {
        update(id, (s) => ({ ...s, status: 'scheduled', error: undefined }));
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export interface SendDeps {
    activeProvider: () => Promise<EmailProviderId | null>;
    send: (payload: SendReplyOptions) => Promise<SendReplyResult>;
    deleteDraft: (draftId: string) => Promise<unknown>;
    notify: (title: string, message: string) => void;
    /** Set the follow-up reminder a send carried, once it has gone. */
    remind?: (s: ScheduledSend, threadId: string, remindAt: Date) => Promise<unknown>;
}

/** Sends left 'sending' by an app that stopped mid-send: failed, for the user to check. */
export function failInterruptedSends(): void {
    const sends = listScheduledSends();
    if (!sends.some((s) => s.status === 'sending')) return;
    writeScheduledSends(sends.map((s) => s.status === 'sending'
        ? { ...s, status: 'failed', error: 'The app stopped while sending. Check Sent before retrying.' }
        : s));
}

function describe(s: ScheduledSend): string {
    return `“${s.payload.subject || '(No subject)'}” to ${s.payload.to}`;
}

/** Send everything due at `now`, one at a time. Returns the ids sent. */
export async function runDueSends(deps: SendDeps, now: Date = new Date()): Promise<string[]> {
    const due = listScheduledSends().filter((s) => s.status === 'scheduled' && Date.parse(s.sendAt) <= now.getTime());
    const sent: string[] = [];
    for (const s of due) {
        const provider = await deps.activeProvider();
        if (provider !== s.provider) {
            const error = provider ? 'A different email account is connected now.' : 'Email is not connected.';
            update(s.id, (cur) => ({ ...cur, status: 'failed', error }));
            deps.notify('Scheduled email not sent', `${describe(s)}: ${error}`);
            continue;
        }
        // Marked before the send, so a crash mid-send is never sent again.
        update(s.id, (cur) => ({ ...cur, status: 'sending' }));
        let result: SendReplyResult;
        try {
            result = await deps.send(s.payload);
        } catch (err) {
            result = { error: err instanceof Error ? err.message : String(err) };
        }
        if (result.error) {
            update(s.id, (cur) => ({ ...cur, status: 'failed', error: result.error }));
            deps.notify('Scheduled email not sent', `${describe(s)}: ${result.error}`);
            continue;
        }
        update(s.id, () => null);
        sent.push(s.id);
        if (s.reminder && result.threadId && deps.remind) {
            await deps.remind(s, result.threadId, new Date(now.getTime() + s.reminder.afterMs))
                .catch((err) => console.warn('[Scheduled send] reminder not set:', err));
        }
        if (s.draftId) await deps.deleteDraft(s.draftId).catch(() => { /* Best effort: the message is sent; a stale draft can be deleted by hand */ });
        const lateMs = now.getTime() - Date.parse(s.sendAt);
        if (lateMs > LATE_AFTER_MS) {
            const at = new Date(s.sendAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
            deps.notify('Scheduled email sent late', `${describe(s)} was due ${at}; the app was closed then, so it went now.`);
        }
    }
    return sent;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Start the send loop (boot/services.ts, once per app, beside the email syncs). */
export function init(): void {
    if (timer) return;
    failInterruptedSends();
    const deps: SendDeps = {
        activeProvider: async () => (await import('./active-provider.js')).getActiveEmailProviderId(),
        send: async (payload) => (await import('./dispatcher.js')).sendThreadReply(payload),
        deleteDraft: async (draftId) => (await import('./dispatcher.js')).deleteThreadDraft(draftId),
        remind: async (s, threadId, remindAt) => (await import('./reminders.js')).remindOnThread(threadId, {
            remindAt: remindAt.toISOString(),
            trigger: s.reminder?.trigger ?? 'no_reply',
            sent: { to: s.payload.to, cc: s.payload.cc, subject: s.payload.subject, bodyText: s.payload.bodyText },
        }),
        notify: (title, message) => {
            // Email notices share the email toggle in Settings › Notifications.
            void import('../../application/notification/notifier.js').then(({ notifyIfEnabled }) =>
                notifyIfEnabled('new_email', { title, message }));
        },
    };
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await runDueSends(deps);
        } catch (err) {
            console.warn('[Scheduled send] check failed:', err);
        } finally {
            running = false;
        }
    };
    void tick();
    timer = setInterval(() => { void tick(); }, CHECK_EVERY_MS);
}
