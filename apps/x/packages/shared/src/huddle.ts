import { z } from 'zod';

// Huddles (docs/huddles.md): what is read out of a call's transcript when it
// ends: a recap in three parts, posted in the Space as the huddle's record.
// Until 2026-12-19 it also returned tasks for the person to approve (Arjun:
// "It should just be a huddle"); the call now does what is asked as it is asked.

/**
 * An agent the manager can ask and hand work to (exp/huddle-manager, 2026-12-10):
 * a cloud agent in the space that the person may invoke. `about` is what it is
 * for, from its description, title or kind; `mine`: the person's own, which the
 * call warms up.
 */
export const HuddleTeamMember = z.object({ id: z.string(), name: z.string(), about: z.string(), mine: z.boolean().optional() });
export type HuddleTeamMember = z.infer<typeof HuddleTeamMember>;

export const HuddleSummary = z.object({
    done: z.array(z.string()),
    broken: z.array(z.string()),
    asked: z.array(z.string()),
});
export type HuddleSummary = z.infer<typeof HuddleSummary>;

// Huddles phase 2 (2026-11-24): the call. A line of the transcript, and one
// turn of the talker: everything said so far in, its reply out (empty when it
// stays quiet). The model keeps nothing between turns; the app sends it all.

// Phase 3 (2026-11-24): 'answer' is what came back from a question the talker
// sent the agent in the background, waiting to be told at the next pause.
export const HuddleLine = z.object({
    who: z.enum(['you', 'agent', 'answer']),
    text: z.string(),
    /** Which agent said it, in a group huddle (2026-12-20); absent, the call's agent. */
    speaker: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type HuddleLine = z.infer<typeof HuddleLine>;

// Huddle tools (2026-11-30, docs/huddles.md): what the talker can do during a
// call: look things up, ask the agent, and since 2026-12-19 post, start threads
// and make tasks in the Space when the person asks.

/**
 * A task made or a thread started in the Space during the call, as the call lists it (2026-12-20,
 * Gagan: "i still want whatever task was added to show within the call just like we had before").
 * `to`: who it went to, by name. `rootMessageId`: its thread, to open; a task for no one has none.
 */
export const HuddleItem = z.object({ kind: z.enum(['task', 'thread']), title: z.string(), to: z.string().optional(), spaceId: z.string(), rootMessageId: z.string().optional() });
export type HuddleItem = z.infer<typeof HuddleItem>;

/**
 * The whiteboard in a GPT-Live huddle (2026-12-24, Arjun: "whiteboard something while I'm on the call,
 * and the agent can see it … and the agent can draw back as well"). The call sends the open board with
 * each handover: its shapes as text, and a picture of it for the backend's model to look at.
 */
export const HuddleBoard = z.object({
    name: z.string(),
    /** Every shape on it, one per line, with its id and where it is (lib/huddle-board.ts's boardSummary). */
    summary: z.string(),
    /** A PNG of the board as a data URL; absent when the board is empty or the picture couldn't be made. */
    image: z.string().optional(),
});
export type HuddleBoard = z.infer<typeof HuddleBoard>;

/**
 * One thing the backend draws on the board. Flat rather than a union per kind, since a tool's schema
 * with oneOf isn't taken by every model the backend runs on; the window checks each kind's fields.
 * Coordinates are the board's own; absent, the window places it in free space beside what is there.
 */
export const HuddleBoardShape = z.object({
    kind: z.enum(['box', 'ellipse', 'diamond', 'text', 'arrow']),
    /** A name for this shape, for an arrow later in the same drawing to point at. */
    ref: z.string().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    /** The words in a shape, the text itself, or an arrow's label. */
    text: z.string().optional(),
    /** An arrow's ends: a `ref` from this drawing, or the id of a shape already on the board. */
    from: z.string().optional(),
    to: z.string().optional(),
    color: z.enum(['black', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple']).optional(),
});
export type HuddleBoardShape = z.infer<typeof HuddleBoardShape>;

/** What the talker did in a turn, for the call to show and keep. `id` is once per event, so one that arrives twice counts once. */
export const HuddleToolEvent = z.discriminatedUnion('type', [
    // `agentName` (2026-12-20): an agent in the Space a call with one agent named, which is on no team list.
    z.object({ id: z.string(), type: z.literal('asked'), question: z.string(), agentId: z.string().optional(), agentName: z.string().optional() }),
    z.object({ id: z.string(), type: z.literal('cancelled'), questionId: z.string() }),
    z.object({ id: z.string(), type: z.literal('lookup'), label: z.string() }),
    // Something changed in the Space because the person asked (2026-12-19): `quote` is their words for it.
    z.object({ id: z.string(), type: z.literal('did'), tool: z.string(), label: z.string(), quote: z.string(), item: HuddleItem.optional() }),
    // The person said yes to ending the call (2026-12-10): the call says goodbye and hangs up.
    z.object({ id: z.string(), type: z.literal('end_call') }),
    // Drawn on the call's whiteboard (2026-12-24): the window adds the shapes to the open board.
    z.object({ id: z.string(), type: z.literal('draw'), label: z.string(), shapes: z.array(HuddleBoardShape) }),
]);
export type HuddleToolEvent = z.infer<typeof HuddleToolEvent>;

export const HuddleTurnRequest = z.object({
    agentName: z.string(),
    /** Built once when the call starts: who the agent is and what it has been doing. */
    briefing: z.string(),
    lines: z.array(HuddleLine),
    /** Set to hear each sentence and tool as it happens ('huddle:sentence', 'huddle:tool'), and to stop the turn (2026-11-30). */
    turnId: z.string().optional(),
    /** 'reply': they asked, or are answering the agent. 'waiting': they stopped, it said nothing, and it has gone quiet (2026-11-30). */
    expect: z.enum(['reply', 'waiting']).optional(),
    /** Where the huddle is, for looking things up; without it the talker has no lookups. */
    where: z.object({
        orgId: z.string(), spaceId: z.string(), agentId: z.string(),
        /** The huddle's card (2026-12-23, Gagan: everything "under a single huddle card"): what the call posts in its Space replies under it. */
        threadRoot: z.string().optional(),
    }).optional(),
    /** Questions still out with the agent. */
    checks: z.array(z.object({ id: z.string(), question: z.string(), seconds: z.number(), doing: z.string().optional(), agent: z.string().optional() })).optional(),
    /**
     * What the call has changed in the Space so far (2026-12-19). GPT-Live can hand the same request
     * over twice, and the second turn must not post the thread again.
     */
    done: z.array(z.object({ tool: z.string(), label: z.string(), quote: z.string() })).optional(),
    /** Questions the person stopped. */
    stopped: z.array(z.string()).optional(),
    /**
     * The turn is the backend of a GPT-Live call (2026-12-02, exp/huddles-gpt-live):
     * the live voice talks and handed this over; the reply is a short result for it
     * to say, never SILENT.
     */
    backend: z.boolean().optional(),
    /** Set in a call with the manager (exp/huddle-manager): the agents it asks and hands work to. */
    team: z.array(HuddleTeamMember).optional(),
    /**
     * A group huddle (2026-12-17, Arjun: "huddle with multiple agents at once"): the team is the agents the
     * person picked, with no manager, and this is the one they last talked to, or tapped. The talker
     * speaks for all of them (2026-12-20, spaces-client's huddle-room.ts); what is plainly nobody's in
     * particular goes to this one.
     */
    focus: z.string().optional(),
    /** The whiteboard open in a GPT-Live call (2026-12-24): the backend sees it and may draw on it. */
    board: HuddleBoard.optional(),
});
export type HuddleTurnRequest = z.infer<typeof HuddleTurnRequest>;

/** The transcript as plain text, for the recap at hang-up. */
export function transcriptText(agentName: string, lines: readonly HuddleLine[]): string {
    const who = (l: HuddleLine) => (l.who === 'you' ? 'You' : l.who === 'agent' ? l.speaker?.name ?? agentName : `${agentName} (checked the code)`);
    return lines.map((l) => `${who(l)}: ${l.text}`).join('\n');
}

/** One talker turn's result: what it says, and what it did. */
export const HuddleTurnResult = z.object({
    reply: z.string(),
    events: z.array(HuddleToolEvent).optional(),
});
export type HuddleTurnResult = z.infer<typeof HuddleTurnResult>;

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window"): the main window builds this when the person clicks the huddle
// button, and the huddle window reads it back. Each agent carries its own
// briefing, built from the space the main window has loaded.
/**
 * The voice model of a group huddle (2026-12-20, Gagan picked it by ear over Flash v2.5): ElevenLabs'
 * expressive one for live calls, at the same price. Everything else keeps the faster one.
 */
export const HUDDLE_ROOM_VOICE_MODEL = 'eleven_v4_turbo';

export const HuddleWindowPayload = z.object({
    orgId: z.string(),
    selfMemberId: z.string(),
    /** The person's name and photo, for their tile in a group (2026-12-20). */
    self: z.object({ name: z.string(), avatarUrl: z.string().optional() }).optional(),
    spaceId: z.string(),
    spaceName: z.string(),
    /** `owner`: whose it is, for a channel agent someone else owns (exp/huddle-manager, 2026-12-10); absent, yours. */
    agents: z.array(z.object({ id: z.string(), name: z.string(), briefing: z.string(), owner: z.string().optional() })).min(1),
    /** The manager, offered before the agents when there is a team (exp/huddle-manager, 2026-12-10). */
    manager: z.object({ name: z.string(), briefing: z.string(), team: z.array(HuddleTeamMember).min(1) }).optional(),
    /** Names the speech-to-text should know how to spell (2026-11-30): people, agents, repos. */
    keyterms: z.array(z.string()).optional(),
});
export type HuddleWindowPayload = z.infer<typeof HuddleWindowPayload>;

const bagOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);

/** How much of `quote` a line holds, 0 to 1. */
function holds(line: string, quote: readonly string[]): number {
    const have = new Set(bagOf(line));
    return quote.filter((w) => have.has(w)).length / quote.length;
}

/**
 * True when a quote is the person's words rather than the agent's (2026-11-30):
 * what the call changes in the Space needs the person to have asked for it.
 * Null when the quote is empty.
 */
export function quoteIsTheirs(quote: string, yours: readonly string[], agents: readonly string[]): boolean | null {
    const words = bagOf(quote);
    if (words.length === 0) return null;
    const best = (from: readonly string[]) => Math.max(0, ...from.map((l) => holds(l, words)));
    // A quote can run over two of the person's turns.
    const said = Math.max(best(yours), holds(yours.join(' '), words) >= 0.9 ? 0.9 : 0);
    return said >= 0.6 && said >= best(agents);
}
