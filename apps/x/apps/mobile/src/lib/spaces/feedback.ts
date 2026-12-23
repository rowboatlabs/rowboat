// `/feedback <message>` (2026-12-22): sent to the Rowboat team through Harbor
// (sendFeedback), never posted in the space. Like `/session` (session.ts),
// the composer's text is checked before it is sent.

/** The words after `/feedback` ('' when none), or null when the body is not the command. */
export function feedbackOf(body: string): string | null {
  const match = /^\/feedback(?:\s+([\s\S]*))?$/i.exec(body.trim());
  return match ? (match[1] ?? '').trim() : null;
}
