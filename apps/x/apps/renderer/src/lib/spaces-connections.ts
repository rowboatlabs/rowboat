// The Connections panel's words and form rules live in spaces-client
// (connection-display.ts, 2026-12-12, #1465), shared with the phone. What
// stays here is the desktop's own: Harbor's refusal with the IPC wrapper
// taken off.
export * from '@x/spaces-client/dist/connection-display.js'

/**
 * What Harbor said when it refused, as it said it ("Issue created needs
 * team_id"). The desktop's IPC wraps a handler's error in its own sentence;
 * the web app's does not, so the wrapper is taken off here.
 */
export function refusalText(error: unknown, fallback: string): string {
    if (!(error instanceof Error) || !error.message) return fallback
    return error.message.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '') || fallback
}
