import { LLM_PROVIDERS, type LlmProvider } from '@rowboat/spaces-protocol';
import type { agentOnboarding } from '@x/shared';

// What a new agent on Rowboat cloud runs on (2026-12-12, #1477; desktop
// agents-dialog.tsx "What should it run on?", #1497 and #1535). Codex and,
// since 2026-12-22, Hermes can use their owner's ChatGPT plan; Hermes Rowboat's credits (or the trial where
// nothing bills); both an owner's key, which Harbor takes once the machine is
// up. Claude Code runs only on its owner's Anthropic key, given at creation.
// Nothing is preselected, as on the desktop, except Claude Code's one way.

type Funding = agentOnboarding.Funding;

export interface FundingChoice {
  funding: Funding;
  title: string;
  note: string;
  tag?: string;
}

/** The ways a kind can run, in the desktop's order. */
export function fundingChoices(kind: string, billed: boolean): FundingChoice[] {
  if (kind === 'claude-code') return [{ funding: 'key', title: 'An Anthropic API key', note: 'You pay Anthropic for what it uses.' }];
  const out: FundingChoice[] = [];
  // A Hermes signs in to ChatGPT too (2026-12-22, #1837).
  if (kind === 'codex' || kind === 'hermes') out.push({ funding: 'chatgpt', title: 'My ChatGPT subscription', tag: 'No API key', note: 'Sign in with ChatGPT once it’s set up. Your plan covers the model.' });
  if (kind === 'hermes') {
    out.push(
      billed
        ? { funding: 'default', title: 'Rowboat credits', note: 'Nothing to set up. Uses the credits on your Rowboat plan, the same ones as the desktop app.' }
        : { funding: 'default', title: 'Free trial credit', note: 'Nothing to set up. Rowboat covers it while you try it out; add your own key later.' },
    );
  }
  out.push(
    kind === 'codex'
      ? { funding: 'key', title: 'An OpenAI API key', note: 'You pay OpenAI for what it uses.' }
      : { funding: 'key', title: 'My own API key', note: 'OpenAI, Anthropic or OpenRouter. You pay the provider directly.' },
  );
  if (kind === 'codex' && !billed) out.push({ funding: 'default', title: 'Free trial credit', note: 'Nothing to set up. Rowboat covers it while you try it out; sign in or add a key later.' });
  return out;
}

/** What the agent was picked to run on, or Claude Code's one way. */
export function pickedFunding(kind: string, picked: Funding | null): Funding | null {
  return kind === 'claude-code' ? 'key' : picked;
}

/** The providers whose key a kind takes (Harbor's LLM_PROVIDERS; a ChatGPT plan is signed in to, never typed). */
export function keyProviders(kind: string): Exclude<LlmProvider, 'chatgpt'>[] {
  return (LLM_PROVIDERS[kind] ?? []).filter((p): p is Exclude<LlmProvider, 'chatgpt'> => p !== 'chatgpt');
}

export const PROVIDER_INFO: Record<Exclude<LlmProvider, 'chatgpt'>, { label: string; placeholder: string }> = {
  openai: { label: 'OpenAI', placeholder: 'sk-…' },
  anthropic: { label: 'Anthropic', placeholder: 'sk-ant-…' },
  openrouter: { label: 'OpenRouter', placeholder: 'sk-or-…' },
};

/** The desktop's bar for a pasted key: long enough to be one. */
const KEY_MIN = 8;

/** Whether the form can go on: a way picked, and its key when it takes one. */
export function fundingReady(kind: string, picked: Funding | null, key: string): boolean {
  const funding = pickedFunding(kind, picked);
  if (funding === null) return false;
  return funding === 'key' ? key.trim().length >= KEY_MIN : true;
}
