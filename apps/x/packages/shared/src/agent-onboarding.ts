import type { AgentHosting, LlmProvider } from '@rowboat/spaces-protocol';

// New agent's rules, for every client (2026-12-12, #1477: the phone's New
// agent matches the desktop's). They were the renderer's lib/agent-onboarding.ts
// (2026-12-05, #1497) and agentChoices in its lib/agent-kinds.ts (2026-12-07,
// #1535); they moved here so the phone shares them instead of a copy. Each
// client keeps its own setups (the renderer's carry web logos) and passes them in.

/**
 * The agent-first picker (2026-12-07, Arjun): New agent lists the agents, and
 * under each the places it can run, instead of asking first whether Rowboat
 * runs it or you bring it. `rowboat` is Rowboat's own Maritime (the managed
 * kinds the org's Harbor offers); every other place is a setup that lists the kind.
 */
export const ROWBOAT_RUNS_IT = 'rowboat';
const PICKER_KINDS = ['hermes', 'claude-code', 'codex', 'openclaw', 'cursor', 'opencode', 'pi', 'muse-code', 'grok', 'muse', 'custom'] as const;
const PICKER_BLURBS: Record<string, string> = {
  hermes: 'A general agent with tools, memory and skills',
  'claude-code': 'Anthropic’s coding agent',
  codex: 'OpenAI’s coding agent',
  openclaw: 'An open-source personal agent',
  cursor: 'Cursor’s coding agent',
  opencode: 'An open-source coding agent',
  pi: 'A minimal coding agent',
  'muse-code': 'Meta’s coding agent',
  // Grok Bot (2026-12-15, Harshvardhan): said without Grok's own jargon; routines are explained in its setup.
  grok: 'xAI’s agent, with live search on X. Delegate work and it answers in the thread',
  // Muse (2026-12-16): Meta's personal agent, as distinct from Muse Code.
  muse: 'Meta’s personal agent. Delegate work and it answers in the thread',
  custom: 'Anything that speaks the agent contract',
};
/** A place's name on the picker, where the setup's own reads wrong under an agent's name. */
const PLACE_LABELS: Record<string, string> = { [ROWBOAT_RUNS_IT]: 'Rowboat cloud', local: 'This computer', hermes: 'Your own server', grok: 'Your Grok Bot', muse: 'Your Muse', custom: 'Set up by hand' };

/** Agents that run on the person's own plan with their provider (2026-12-07, Arjun): the picker says so beside the name. */
const BRING_YOUR_OWN = new Set(['claude-code', 'codex']);

/** What the picker needs of a client's setup (renderer AGENT_SETUPS, the phone's CONNECT_SETUPS). */
export interface PickerSetup {
  id: string;
  label: string;
  kinds: readonly string[];
  bot?: boolean;
  local?: boolean;
}

export type AgentChoice = { kind: string; label: string; blurb: string; tag?: string; places: Array<{ id: string; label: string }> };

/** The picker's agents, in order, each with the places it runs; an agent with none here is left out. */
export function agentChoices({ managedKinds, setups, local, kindLabel }: {
  managedKinds: readonly string[];
  setups: readonly PickerSetup[];
  /** This client runs agents on this computer (the desktop app). */
  local: boolean;
  kindLabel: (kind: string) => string;
}): AgentChoice[] {
  return PICKER_KINDS.map((kind) => {
    const places = [
      ...(managedKinds.includes(kind) ? [{ id: ROWBOAT_RUNS_IT, label: PLACE_LABELS[ROWBOAT_RUNS_IT]! }] : []),
      ...setups
        .filter((setup) => !setup.bot && (local || !setup.local) && setup.kinds.includes(kind))
        .map((setup) => ({ id: setup.id, label: PLACE_LABELS[setup.id] ?? setup.label })),
    ];
    return {
      kind,
      label: kind === 'custom' ? 'Custom agent' : kindLabel(kind),
      blurb: PICKER_BLURBS[kind] ?? '',
      ...(BRING_YOUR_OWN.has(kind) ? { tag: 'Bring your own subscription' } : {}),
      places,
    };
  }).filter((choice) => choice.places.length > 0);
}

/** What a new Rowboat-run agent runs on: Rowboat's credits or trial, the owner's ChatGPT plan, or the owner's key. */
export type Funding = 'default' | 'chatgpt' | 'key';
/** A key for a kind that takes it only once its machine is up (Hermes, Codex): held by the client until then, never stored. */
export type PendingKey = { provider: LlmProvider; apiKey: string };

export type Readiness = 'setting-up' | 'failed' | 'adding-key' | 'sign-in' | 'ready';

/** Where a just-created agent stands on the way to answering: its machine, then what it was asked to run on. */
export function readiness(hosting: AgentHosting | undefined, funding: Funding, pendingKey: PendingKey | null): Readiness {
  if (hosting?.status === 'failed') return 'failed';
  if (hosting?.status !== 'ready') return 'setting-up';
  if (funding === 'key' && pendingKey) return 'adding-key';
  if (funding === 'chatgpt' && hosting.llm?.provider !== 'chatgpt') return 'sign-in';
  return 'ready';
}
