import { describeChartOps, mentionToken, mentionsAsText, type ChartOp } from '@rowboat/spaces-protocol';

// What Harbor writes about the org chart (2026-12-01, "pods, org charts and
// tasks" in rowboat): a proposal's card, and the one message a pod's space
// gets when positions in it are filled. A member Harbor is telling is written
// as a mention token, which notifies a person and invokes an agent, so a new
// holder's first turn in the pod is the one that tells it the job. The member
// who made the change is never told of their own act.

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
  title: string;
  /** The manual's path, when the position has one. */
  manual?: string;
  /** The open tasks that came with the position. */
  tasks: number;
}

function tasksCame(n: number): string {
  return n === 0 ? '' : ` ${n} open ${n === 1 ? 'task' : 'tasks'} came with the position.`;
}

/** One message for everyone a change put in a position in this pod. */
export function positionsFilledBody(holders: readonly NewHolder[]): string {
  const token = (h: NewHolder) => mentionToken({ kind: 'member', id: h.memberId, label: h.name });
  const title = (h: NewHolder) => `**${plain(h.title).replace(/\s+/g, ' ').trim()}**`;
  if (holders.length === 1) {
    const h = holders[0]!;
    return `📌 ${token(h)} now holds ${title(h)} in this pod.` + (h.manual ? ` Its manual is \`${h.manual}\`: read it before you start.` : '') + tasksCame(h.tasks);
  }
  const lines = holders.map((h) => `- ${token(h)} holds ${title(h)}.` + (h.manual ? ` Manual: \`${h.manual}\`.` : '') + tasksCame(h.tasks));
  return ['📌 New in this pod:', ...lines, '', 'Read your position\'s manual before you start.'].join('\n');
}
