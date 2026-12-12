import type { HuddleSummary, HuddleTask, HuddleTeamMember } from '@x/shared/dist/huddle.js';
import { HUDDLE_CARRY_ON, HUDDLE_MORE_MARKER, HUDDLE_RECAP_HEADINGS, HUDDLE_TASKS_MARKER, HUDDLE_TITLE_PREFIX } from '@x/shared/dist/huddle-tasks.js';
import { mentionToken } from '@x/shared/dist/spaces.js';
import type { Invocation, Message } from '@rowboat/spaces-protocol';
import type { HuddleSpaces } from './huddle-spaces.js';

// Huddles phase 1 (2026-11-24, docs/huddles.md): the hand-off. The summary is
// the root of a Session thread; the approved tasks are one reply in it that
// mentions the agent, so the agent picks them up the way it picks up any
// mention (Harbor spec §8) and works them in that thread. Moved here from the
// renderer on 2026-12-12 so the phone posts exactly what the desktop does.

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

export function huddleTasksBody(agent: HuddleAgent, tasks: HuddleTask[]): string {
    const items = tasks.map((t, i) => {
        const lines = [`${i + 1}. **${t.kind === 'pr' ? 'PR' : 'Issue'}:** ${t.title}`];
        if (t.detail) lines.push(`   ${t.detail}`);
        if (t.quote) lines.push(`   > ${t.quote}`);
        return lines.join('\n');
    });
    return [
        `${mentionToken({ kind: 'member', id: agent.id, label: agent.name })} ${HUDDLE_TASKS_MARKER}, approved. Work through them one at a time, in order:`,
        items.join('\n'),
        'For each one: first check there is no open PR or issue for it already (link that one instead of making another), then do it, and say "Done: <number>. <title>" with the link on its own line before you start the next.',
    ].join('\n\n');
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

/** The tasks for each agent, in list order; without a team, all of them for the call's agent. */
export function byAgent(agent: HuddleAgent, tasks: readonly HuddleTask[], team?: readonly HuddleTeamMember[]): Array<[HuddleAgent, HuddleTask[]]> {
    if (!team || team.length === 0) return [[agent, [...tasks]]];
    const groups = new Map<string, [HuddleAgent, HuddleTask[]]>();
    for (const task of tasks) {
        const member = team.find((m) => m.id === task.agentId) ?? team[0]!;
        const group = groups.get(member.id) ?? [{ id: member.id, name: member.name }, []];
        group[1].push(task);
        groups.set(member.id, group);
    }
    return [...groups.values()];
}

export type HuddlePosted = { root: Message; replies: Array<{ message: Message; invocations?: Invocation[] }> };

/**
 * Posts the Session root and, when there are tasks, the reply that hands them
 * to each agent. Each app then notes what came back in its own stores.
 */
export async function postHuddle(client: Pick<HuddleSpaces, 'postMessage'>, input: {
    spaceId: string;
    agent: HuddleAgent;
    summary: HuddleSummary;
    tasks: HuddleTask[];
    /** With the manager (exp/huddle-manager): each agent gets its own tasks, in its own reply. */
    team?: readonly HuddleTeamMember[];
    at?: Date;
}): Promise<HuddlePosted> {
    const { spaceId, agent } = input;
    const { message: root } = await client.postMessage(spaceId, {
        body: huddleRootBody(agent.name, input.summary),
        session: { title: huddleSessionTitle(agent.name, input.at) },
    });
    const replies: HuddlePosted['replies'] = [];
    if (input.tasks.length === 0) return { root, replies };
    for (const [doer, tasks] of byAgent(agent, input.tasks, input.team)) {
        replies.push(await client.postMessage(spaceId, { threadRoot: root.id, body: huddleTasksBody(doer, tasks) }));
    }
    return { root, replies };
}
