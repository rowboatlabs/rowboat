import type { SendReplyResult } from './provider.js';

// Why a send failed, in a form the outbox (outbox.ts) can act on (2026-12-19,
// offline outbox). Providers used to flatten every failure to a message
// string; the outbox needs to tell "never left this machine" (retry) from
// "the mailbox said no" (stop and ask) from "it may have gone" (check first).

export type SendFailureKind =
    /** The request never reached the provider: no network, DNS, refused. Safe to retry. */
    | 'offline'
    /** The provider answered with a temporary failure (5xx, 429). Safe to retry. */
    | 'transient'
    /** The connection broke after the request went out (timeout, reset): it may have been sent. */
    | 'ambiguous'
    /** The provider refused it (4xx, bad recipient, no account). Retrying won't help. */
    | 'permanent';

// Node/undici error codes for a request that never got an answer.
const OFFLINE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'ECONNREFUSED', 'EHOSTUNREACH', 'EHOSTDOWN', 'ERR_INTERNET_DISCONNECTED', 'UND_ERR_CONNECT_TIMEOUT']);
const AMBIGUOUS_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ESOCKETTIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ABORT_ERR']);

function asRecord(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' ? v as Record<string, unknown> : null;
}

/** A provider's catch-all: the message plus the HTTP status and network code when the error carries them. */
export function sendFailure(err: unknown): SendReplyResult {
    const e = asRecord(err);
    const response = asRecord(e?.response);
    const cause = asRecord(e?.cause);
    const rawStatus = response?.status ?? e?.status ?? e?.code;
    const status = typeof rawStatus === 'number' ? rawStatus
        : typeof rawStatus === 'string' && /^\d{3}$/.test(rawStatus) ? Number(rawStatus) : undefined;
    const code = [e?.code, cause?.code, e?.errno].find((c): c is string => typeof c === 'string' && !/^\d+$/.test(c));
    return {
        error: err instanceof Error ? err.message : String(err),
        ...(status ? { errorStatus: status } : {}),
        ...(code ? { errorCode: code } : {}),
    };
}

/** Sort a failed send. Falls back to the message text for errors with no status or code. */
export function classifySendFailure(result: Pick<SendReplyResult, 'error' | 'errorStatus' | 'errorCode'>): SendFailureKind {
    const code = result.errorCode?.toUpperCase();
    if (code && OFFLINE_CODES.has(code)) return 'offline';
    if (code && AMBIGUOUS_CODES.has(code)) return 'ambiguous';
    const status = result.errorStatus;
    if (status === 408) return 'ambiguous';
    if (status === 429 || (status !== undefined && status >= 500)) return 'transient';
    if (status !== undefined && status >= 400) return 'permanent';
    const msg = (result.error ?? '').toLowerCase();
    if (/enotfound|eai_again|enetunreach|econnrefused|getaddrinfo|internet disconnected|network is unreachable|offline|fetch failed/.test(msg)) return 'offline';
    if (/timed? ?out|etimedout|econnreset|socket hang up|aborted/.test(msg)) return 'ambiguous';
    if (/rate limit|too many requests|backend error|service unavailable|bad gateway|internal (server )?error|try again/.test(msg)) return 'transient';
    return 'permanent';
}
