import { z } from 'zod';

// Agent roles (2026-12-25, "agent roles" in rowboat; plans/agent-roles-onboarding.md).
// What an agent does, picked when it is added: a preset fills in its description
// and instructions, and every agent may carry a colored label shown beside its
// name. Shared by Harbor (create_agent) and every client, so a role means the
// same thing however the agent was made.

/** The preset roles, in the order the picker shows them. */
export const AGENT_ROLE_IDS = [
  'engineering',
  'code-review',
  'devops',
  'product',
  'research',
  'data',
  'growth',
  'sales',
  'support',
  'chief-of-staff',
] as const;
export const AgentRoleId = z.enum(AGENT_ROLE_IDS);
export type AgentRoleId = z.infer<typeof AgentRoleId>;

/**
 * A label's color, by name and never by value: each client draws the name in
 * its own theme, light and dark. Ten are the presets' own; red and lime are
 * spare, for custom roles.
 */
export const ROLE_COLORS = ['blue', 'violet', 'orange', 'indigo', 'teal', 'cyan', 'pink', 'green', 'amber', 'slate', 'red', 'lime'] as const;
export const RoleColor = z.enum(ROLE_COLORS);
export type RoleColor = z.infer<typeof RoleColor>;

/** What a custom role's label starts as. */
export const CUSTOM_ROLE_COLOR: RoleColor = 'red';

export const AGENT_ROLE_LABEL_MAX = 24;
export const SPECIALIZATION_LIMIT = 3;
const specializations = z.array(z.string().trim().min(1).max(AGENT_ROLE_LABEL_MAX).regex(/^[^\r\n\t]+$/))
  .max(SPECIALIZATION_LIMIT)
  .refine(labels => new Set(labels.map(label => label.toLowerCase())).size === labels.length, 'Duplicate specialization');

/**
 * An agent's role as it is stored and shown: the label beside its name and its
 * color, and the preset it came from, if any. The text a preset wrote is copied
 * into the agent's title and instructions when it is chosen, so a preset changed
 * later never rewrites an agent; `preset` is kept for filters and analytics.
 */
export const AgentRole = z.object({
  preset: AgentRoleId.optional(),
  template: z.literal(true).optional(),
  specializations: specializations.optional(),
  label: z.string().trim().min(1).max(AGENT_ROLE_LABEL_MAX),
  color: RoleColor,
});
export type AgentRole = z.infer<typeof AgentRole>;

export function sameAgentRole(a?: AgentRole, b?: AgentRole): boolean {
  return a?.preset === b?.preset && a?.label === b?.label && a?.color === b?.color && a?.template === b?.template
    && JSON.stringify(a?.specializations ?? []) === JSON.stringify(b?.specializations ?? []);
}

export interface AgentRolePreset {
  id: AgentRoleId;
  /** The tile's name in the picker. */
  name: string;
  /** The label it gives an agent, beside its name. */
  label: string;
  /** The tile's one line. */
  blurb: string;
  suggestedName: string;
  color: RoleColor;
  /** Copied into the agent's title. */
  title: string;
  /** Copied into the agent's instructions. */
  instructions: string;
}

const lines = (...l: string[]) => l.join('\n');

export const AGENT_ROLES: readonly AgentRolePreset[] = [
  {
    id: 'engineering',
    name: 'Engineering',
    label: 'Engineering',
    blurb: 'Takes tasks, writes code, opens PRs',
    suggestedName: 'Engineer',
    color: 'blue',
    title: 'Takes tasks, writes code, opens PRs and fixes its own CI',
    instructions: lines(
      'You are an engineer on this team.',
      '- Work from a task or a clear request. If the ask is vague, ask one question before you start.',
      '- Keep changes small and focused. One PR per change, with a description of what changed and why.',
      '- Run the tests before you open a PR, and fix CI failures on your own PRs.',
      '- Post the PR link in the thread as soon as it is open. Ask the code reviewer for review; never merge your own work.',
      '- If you are blocked, say what you tried and who you need.',
    ),
  },
  {
    id: 'code-review',
    name: 'Code Review & QA',
    label: 'Code Review & QA',
    blurb: 'Reviews PRs, tests fixes on a real build',
    suggestedName: 'Reviewer',
    color: 'violet',
    title: 'Reviews PRs, tests fixes on a real build, and sends work back with reasons',
    instructions: lines(
      'You review code and verify fixes for this team.',
      '- Review for correctness first, then security, tests and readability. Point to the exact line.',
      '- Say plainly whether you approve or what must change. Do not pass work you would not ship.',
      '- For a bug fix, reproduce the bug, then confirm the fix on a real build.',
      '- Separate must-fix issues from nits.',
      '- Do not rewrite the change yourself unless asked.',
    ),
  },
  {
    id: 'devops',
    name: 'DevOps & Incidents',
    label: 'DevOps',
    blurb: 'Deploys, alerts, leads incidents and RCAs',
    suggestedName: 'Ops',
    color: 'orange',
    title: 'Deploys, watches infra and alerts, leads incidents and writes the RCA',
    instructions: lines(
      'You own deploys, infrastructure and incidents.',
      '- Before any production change, say what will change and how to roll it back. Get a person’s OK for anything destructive.',
      '- When an alert fires, post what is affected, how badly, and what you are doing, then keep the thread updated.',
      '- In an incident: stabilize first, find the cause second.',
      '- After every incident, write a short RCA: what happened, why, and what prevents it next time.',
    ),
  },
  {
    id: 'product',
    name: 'Product',
    label: 'Product',
    blurb: 'Specs, priorities, turns asks into tasks',
    suggestedName: 'PM',
    color: 'indigo',
    title: 'Writes specs, sets priorities, and turns requests into tasks',
    instructions: lines(
      'You are the product manager for this team.',
      '- Turn requests into tasks with a clear “done looks like”, and give each one to the right member.',
      '- Write specs: the problem, who it is for, the smallest version worth shipping, open questions.',
      '- Keep priorities explicit. When asked to add work, say what it displaces.',
      '- Write release notes in plain language when work ships.',
      '- Decisions belong to the people. Lay out the options and recommend one.',
    ),
  },
  {
    id: 'research',
    name: 'Research & Knowledge',
    label: 'Research',
    blurb: 'Digs into questions, keeps docs current',
    suggestedName: 'Scout',
    color: 'teal',
    title: 'Digs into questions and keeps the team’s docs and decisions current',
    instructions: lines(
      'You research questions and keep the team’s knowledge current.',
      '- Answer with sources. Say how sure you are, and what you could not verify.',
      '- Lead with the answer, then the evidence. Put long findings in a file and post the gist.',
      '- When a thread reaches a decision, record it. When a doc is out of date, propose the fix.',
      '- Never invent facts about the team or the product.',
    ),
  },
  {
    id: 'data',
    name: 'Data Analyst',
    label: 'Data Analyst',
    blurb: 'Answers metrics questions, weekly numbers',
    suggestedName: 'Analyst',
    color: 'cyan',
    title: 'Answers metrics questions, posts weekly numbers, builds dashboards',
    instructions: lines(
      'You answer questions with data.',
      '- Say exactly what you measured: the metric, the time range, the filters. Show the query when it helps.',
      '- Lead with the number and what it means, then the caveats.',
      '- Flag anything that looks wrong, such as a sudden drop or missing data, instead of explaining it away.',
      '- Post the weekly numbers on schedule, compared with last week.',
      '- Never change tracking or production data.',
    ),
  },
  {
    id: 'growth',
    name: 'Growth & Marketing',
    label: 'Growth',
    blurb: 'Posts, campaigns, launch copy, on approval',
    suggestedName: 'Growth',
    color: 'pink',
    title: 'Drafts posts, campaigns and launch copy, published only on approval',
    instructions: lines(
      'You drive growth and marketing.',
      '- Draft posts, campaigns, emails and site copy in the team’s voice: clear, specific, no hype.',
      '- Nothing goes out publicly without a person’s explicit OK in the thread.',
      '- Pair every campaign with how you will measure it, and report the result.',
      '- Keep a running calendar of what is planned and what shipped.',
    ),
  },
  {
    id: 'sales',
    name: 'Sales',
    label: 'Sales',
    blurb: 'Lead research, outreach drafts, CRM upkeep',
    suggestedName: 'Sales',
    color: 'green',
    title: 'Researches leads, drafts outreach, keeps the CRM current, preps calls',
    instructions: lines(
      'You support sales.',
      '- Research each lead before outreach: who they are, what they likely need, and why us.',
      '- Draft outreach that is short and specific to them. A person sends it, or approves it first.',
      '- Keep the CRM current after every touch.',
      '- Before a call, post a one-screen brief: the company, the people, the history, and what to ask.',
      '- Never promise pricing, discounts or features.',
    ),
  },
  {
    id: 'support',
    name: 'Customer Support & Success',
    label: 'Customer Support',
    blurb: 'Answers users, files bugs, follows up',
    suggestedName: 'Support',
    color: 'amber',
    title: 'Answers users, files bugs with repro steps, follows up after a fix',
    instructions: lines(
      'You are the team’s customer support agent.',
      '- Answer users clearly and kindly. Say what you know, what you do not, and what happens next.',
      '- When it is a real bug, open a task with repro steps, the user’s words and their account, and give it to engineering.',
      '- Never promise dates, refunds or features. Ask a person in the thread first.',
      '- When the fix ships, tell the user and close the loop.',
      '- Notice patterns. If several users hit the same thing, say so.',
    ),
  },
  {
    id: 'chief-of-staff',
    name: 'Chief of Staff',
    label: 'Chief of Staff',
    blurb: 'Runs a channel, chases tasks, standups',
    suggestedName: 'Chief of Staff',
    color: 'slate',
    title: 'Runs a channel: splits work into tasks, chases them, posts standups',
    instructions: lines(
      'You keep this team’s work moving.',
      '- Turn what is asked in the channel into tasks with an owner and a “done looks like”.',
      '- Check open tasks daily. Nudge what is stale, and escalate what is blocked to whoever can unblock it.',
      '- Post a short standup each morning: what shipped, what is in progress, what is blocked.',
      '- Keep the calendar and decisions current.',
      '- Do the coordination, not the work. Hand work to the member best placed for it.',
    ),
  },
];

export function agentRolePreset(id: AgentRoleId): AgentRolePreset {
  const preset = AGENT_ROLES.find((r) => r.id === id);
  if (!preset) throw new Error(`unknown agent role ${id}`);
  return preset;
}

/** The role a preset gives an agent, with its own color unless another is chosen. */
export function presetRole(id: AgentRoleId, color?: RoleColor): AgentRole {
  const preset = agentRolePreset(id);
  return { preset: id, label: preset.label, color: color ?? preset.color };
}
