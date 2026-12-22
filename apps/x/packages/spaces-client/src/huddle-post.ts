import type { HuddleSummary } from '@x/shared/dist/huddle.js';
import { HUDDLE_CARRY_ON, HUDDLE_MORE_MARKER, HUDDLE_RECAP_HEADINGS, HUDDLE_TITLE_PREFIX } from '@x/shared/dist/huddle-tasks.js';
import { mentionToken } from '@x/shared/dist/spaces.js';
import type { Message } from '@rowboat/spaces-protocol';
import type { HuddleSpaces } from './huddle-spaces.js';

// What a huddle leaves in the Space when it ends (docs/huddles.md): its recap,
// as the root of a Session thread. Moved here from the renderer on 2026-12-12
// so the phone posts exactly what the desktop does. Until 2026-12-19 the thread
// also got the tasks approved after the call, as a reply mentioning the agent;
// work is now started during the call, in threads of its own (Arjun: "I don't
// have to approve, disapprove"). The two bodies below are for those older
// threads, whose task card can still add a task or pick the list up again.

export type HuddleAgent = { id: string; name: string };

export function huddleSessionTitle(agentName: string, at: Date = new Date()): string {
    const day = at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `${HUDDLE_TITLE_PREFIX}${agentName} · ${day}`.slice(0, 200);
}

export function huddleRootBody(agentName: string, summary: HuddleSummary): string {
    const parts = [`**Huddle with ${agentName}**`];
    const section = (heading: string, lines: string[]) => {
        if (lines.length > 0) parts.push(`**${heading}**\n${lines.map((l) => `- ${l}`).join('\n')}`);
    };
    for (const { key, heading } of HUDDLE_RECAP_HEADINGS) section(heading, summary[key]);
    return parts.join('\n\n');
}

/** Hands the agent what is left, in the same thread (2026-12-01): after it failed, was stopped, or ended early. */
export function huddleCarryOnBody(agent: HuddleAgent, left: ReadonlyArray<{ n: number; title: string }>): string {
    return [
        `${mentionToken({ kind: 'member', id: agent.id, label: agent.name })} ${HUDDLE_CARRY_ON}:`,
        left.map((t) => `- ${t.n}. ${t.title}`).join('\n'),
    ].join('\n\n');
}

/** Adds a task to the list in its thread (2026-12-01). Adding it is approving it. */
export function huddleMoreBody(agent: HuddleAgent, task: { n: number; kind: 'pr' | 'issue'; title: string }): string {
    return [
        `${mentionToken({ kind: 'member', id: agent.id, label: agent.name })} ${HUDDLE_MORE_MARKER}. Take it after the ones you already have:`,
        `${task.n}. **${task.kind === 'pr' ? 'PR' : 'Issue'}:** ${task.title.replace(/\s+/g, ' ').trim()}`,
        'First check there is no open PR or issue for it already (link that one instead of making another), then do it, and say "Done: <number>. <title>" with the link on its own line.',
    ].join('\n\n');
}

/** Posts the recap as the root of the huddle's Session thread. */
export async function postHuddle(client: Pick<HuddleSpaces, 'postMessage'>, input: {
    spaceId: string;
    agent: HuddleAgent;
    summary: HuddleSummary;
    at?: Date;
}): Promise<Message> {
    const { message } = await client.postMessage(input.spaceId, {
        body: huddleRootBody(input.agent.name, input.summary),
        session: { title: huddleSessionTitle(input.agent.name, input.at) },
    });
    return message;
}
