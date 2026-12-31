import { describe, expect, it } from 'vitest';
import { agentOnboarding } from '@x/shared';
import type { AgentHosting } from '@rowboat/spaces-protocol';

import { fundingChoices, fundingReady, keyProviders, pickedFunding } from './agent-funding';
import { newAgentChoices, pickedTitle } from './agent-setups';

const ways = (kind: string, billed: boolean) => fundingChoices(kind, billed).map((c) => c.funding);

describe('what a Rowboat cloud agent runs on', () => {
  it('offers Codex the ChatGPT plan first, a key, and the trial only where nothing bills', () => {
    expect(ways('codex', false)).toEqual(['chatgpt', 'key', 'default']);
    expect(ways('codex', true)).toEqual(['chatgpt', 'key']);
  });

  it('offers Hermes its owner’s ChatGPT plan (2026-12-22), Rowboat credits or the trial, then its own key', () => {
    expect(fundingChoices('hermes', true)[0]!.title).toBe('My ChatGPT subscription');
    expect(fundingChoices('hermes', true)[1]!.title).toBe('Rowboat credits');
    expect(fundingChoices('hermes', false)[1]!.title).toBe('Free trial credit');
    expect(ways('hermes', true)).toEqual(['chatgpt', 'default', 'key']);
  });

  it('runs Claude Code only on an Anthropic key, picked for you', () => {
    expect(ways('claude-code', true)).toEqual(['key']);
    expect(pickedFunding('claude-code', null)).toBe('key');
    expect(pickedFunding('hermes', null)).toBeNull();
  });

  it('takes the providers Harbor allows, never ChatGPT as a key', () => {
    expect(keyProviders('hermes')).toEqual(['openai', 'anthropic', 'openrouter']);
    expect(keyProviders('codex')).toEqual(['openai']);
    expect(keyProviders('claude-code')).toEqual(['anthropic']);
  });

  it('goes on once a way is picked, and its key looks like one', () => {
    expect(fundingReady('hermes', null, '')).toBe(false);
    expect(fundingReady('hermes', 'default', '')).toBe(true);
    expect(fundingReady('codex', 'key', 'sk-1')).toBe(false);
    expect(fundingReady('codex', 'key', '  sk-12345678 ')).toBe(true);
    expect(fundingReady('claude-code', null, 'sk-ant-12345')).toBe(true);
  });
});

describe('where a new agent stands', () => {
  const hosting = (patch: Partial<AgentHosting>) => ({ status: 'ready', funding: 'trial', ...patch }) as AgentHosting;
  it('waits for the machine, then the key, then the sign-in', () => {
    expect(agentOnboarding.readiness(hosting({ status: 'deploying' }), 'key', { provider: 'openai', apiKey: 'k' })).toBe('setting-up');
    expect(agentOnboarding.readiness(hosting({}), 'key', { provider: 'openai', apiKey: 'k' })).toBe('adding-key');
    expect(agentOnboarding.readiness(hosting({}), 'key', null)).toBe('ready');
    expect(agentOnboarding.readiness(hosting({}), 'chatgpt', null)).toBe('sign-in');
    expect(agentOnboarding.readiness(hosting({ llm: { provider: 'chatgpt', keyHint: '' } as AgentHosting['llm'] }), 'chatgpt', null)).toBe('ready');
    expect(agentOnboarding.readiness(hosting({ status: 'failed' }), 'default', null)).toBe('failed');
  });
});

describe('New agent’s list', () => {
  it('lists each agent with the places it runs, Rowboat cloud first where the server creates agents', () => {
    const list = newAgentChoices(['hermes', 'claude-code', 'codex']);
    const places = Object.fromEntries(list.map((c) => [c.kind, c.places.map((p) => p.label)]));
    // Agent37, Maritime and Conductor left the pickers (desktop #1845), and OpenClaw ran only on Agent37.
    expect(list.map((c) => c.kind)).toEqual(['hermes', 'claude-code', 'codex', 'muse', 'cursor', 'opencode', 'pi', 'muse-code', 'custom']);
    expect(places.hermes).toEqual(['Rowboat cloud', 'Your own server']);
    expect(places['claude-code']).toEqual(['Rowboat cloud', 'Replicas']);
    expect(places.codex).toEqual(['Rowboat cloud', 'Replicas']);
    expect(places.openclaw).toBeUndefined();
    expect(places.custom).toEqual(['Set up by hand']);
    expect(list.find((c) => c.kind === 'codex')!.tag).toBe('Bring your own subscription');
  });

  it('has no Rowboat cloud on a server that creates none, and never This computer', () => {
    const list = newAgentChoices([]);
    expect(list.flatMap((c) => c.places.map((p) => p.id))).not.toContain(agentOnboarding.ROWBOAT_RUNS_IT);
    expect(list.flatMap((c) => c.places.map((p) => p.id))).not.toContain('local');
  });

  it('names a picked pair', () => {
    expect(pickedTitle('claude-code', 'replicas')).toBe('Claude Code on Replicas');
    expect(pickedTitle('hermes', 'hermes')).toBe('Hermes on your own server');
    expect(pickedTitle('codex', 'rowboat')).toBe('Codex on Rowboat cloud');
    expect(pickedTitle('custom', 'custom')).toBe('Custom agent');
  });
});
