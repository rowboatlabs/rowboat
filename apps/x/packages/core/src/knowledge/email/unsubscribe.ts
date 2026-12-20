import { threadUnsubscribeTarget, type UnsubscribeMethod, type UnsubscribeTarget } from '@x/shared/dist/email-unsubscribe.js';
import { readCachedSnapshot, readSearchSnapshot } from './store.js';
import type { SendReplyOptions, SendReplyResult } from './provider.js';

// One-click unsubscribe (2026-12-20, Day 3 10:00 IST email cycle, Shift+U).
// Core does the work so the renderer only asks: an RFC 8058 POST first, since
// it needs no page and no email; then a mail to the list's mailto, sent from
// the user's own account; and last the sender's page, which the renderer
// opens in the browser. The renderer archives the thread after any of these,
// with the usual undo.

export interface UnsubscribeResult {
    ok: boolean;
    method?: UnsubscribeMethod;
    /** For 'browser': the page the renderer opens. */
    url?: string;
    error?: string;
}

const POST_TIMEOUT_MS = 10_000;

type Send = (opts: SendReplyOptions) => Promise<SendReplyResult>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function threadUnsubscribe(threadId: string): UnsubscribeTarget | null {
    const snapshot = readCachedSnapshot(threadId)?.snapshot ?? readSearchSnapshot(threadId)?.snapshot;
    return threadUnsubscribeTarget(snapshot?.messages);
}

async function postOneClick(url: string, fetchImpl: Fetch): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
    try {
        // RFC 8058 §3.1: this exact body, as a form, and no credentials.
        const res = await fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'List-Unsubscribe=One-Click',
            credentials: 'omit',
            signal: controller.signal,
        });
        return res.ok ? null : `The sender answered ${res.status}.`;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    } finally {
        clearTimeout(timer);
    }
}

export async function unsubscribeFromThread(
    threadId: string,
    deps: { send: Send; fetch?: Fetch },
): Promise<UnsubscribeResult> {
    const target = threadUnsubscribe(threadId);
    if (!target) return { ok: false, error: 'This conversation has no unsubscribe link.' };
    const errors: string[] = [];

    if (target.oneClick && target.url) {
        const error = await postOneClick(target.url, deps.fetch ?? fetch);
        if (!error) return { ok: true, method: 'one-click' };
        errors.push(error);
    }

    if (target.mailto) {
        const text = target.mailto.body ?? 'unsubscribe';
        try {
            const result = await deps.send({
                to: target.mailto.to,
                subject: target.mailto.subject ?? 'unsubscribe',
                bodyText: text,
                bodyHtml: `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`,
            });
            if (!result.error) return { ok: true, method: 'mailto' };
            errors.push(result.error);
        } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
        }
    }

    if (target.url) return { ok: true, method: 'browser', url: target.url };
    return { ok: false, error: errors[0] ?? 'Could not unsubscribe.' };
}
