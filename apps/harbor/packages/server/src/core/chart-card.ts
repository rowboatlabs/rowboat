import { describeChartOps, mentionToken, mentionsAsText, type ChartOp } from '@rowboat/spaces-protocol';

// What Harbor writes about the org chart (2026-12-01, "pods, org charts and
// tasks" in rowboat): a proposal's card, and the one message a pod's space
// gets when positions in it are filled. A person it names is written as a
// mention token, which notifies them. An agent is written as a plain name:
// a mention would invoke it, and a change to the chart starts no agent's
// turn (Arjun, 2026-12-01: "nothing should start its turn. It should be upto
// the DRI to assign and wake up the agents"; the message mentioned agents
// too at first). An agent learns its position and manual on the first turn
// someone does start for it in the pod (protocol agent-prompt.ts). The
// member who made the change is never told of their own act.

const plain = (text: string): string => mentionsAsText(text, new Map());

/** A proposal's card: what it adds up to, the proposer's words, and that nothing has changed yet. It mentions no one. */
export function chartProposalBody(ops: readonly ChartOp[], note: string | undefined): string {
  const parts = [`🗂 **Proposed chart change:** ${describeChartOps(ops)}.`];
  if (note) parts.push(plain(note));
  parts.push('_Nothing on the chart changes until a person who manages these pods applies it._');
  return parts.join('\n\n');
}

/** A member who now holds a position in the pod, as the message about it names them. */
export interface NewHolder {
  memberId: string;
  name: string;
  /** An agent is named and not mentioned: being given a position does not start its turn. */
  agent: boolean;
  title: string;
  /** The manual's path, when the position has one. */
  manual?: string;
  /** The open tasks that came with the position. */
  tasks: number;
  /** The pod's name, when its channel has more than one pod (2026-12-02): "this pod" would not say which. */
  pod?: string;
}

function tasksCame(n: number): string {
  return n === 0 ? '' : ` ${n} open ${n === 1 ? 'task' : 'tasks'} came with the position.`;
}

/** One message for everyone a change put in a position in this pod. */
export function positionsFilledBody(holders: readonly NewHolder[]): string {
  const token = (h: NewHolder) => (h.agent ? `@${plain(h.name)}` : mentionToken({ kind: 'member', id: h.memberId, label: h.name }));
  const title = (h: NewHolder) => `**${plain(h.title).replace(/\s+/g, ' ').trim()}**` + (h.pod ? ` in ${plain(h.pod)}` : '');
  if (holders.length === 1) {
    const h = holders[0]!;
    return `📌 ${token(h)} now holds ${title(h)}${h.pod ? '' : ' in this pod'}.` + (h.manual ? ` Its manual is \`${h.manual}\`: read it before you start.` : '') + tasksCame(h.tasks);
  }
  const lines = holders.map((h) => `- ${token(h)} holds ${title(h)}.` + (h.manual ? ` Manual: \`${h.manual}\`.` : '') + tasksCame(h.tasks));
  return [holders.some((h) => h.pod) ? '📌 New in the pods here:' : '📌 New in this pod:', ...lines, '', 'Read your position\'s manual before you start.'].join('\n');
}
