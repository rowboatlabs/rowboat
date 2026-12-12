import { describe, expect, it } from 'vitest';
import type { Invocation, InvocationOption } from '@rowboat/spaces-protocol';

import { agentOptionsFor, lastUsed, mentionedIds, usualSettings, withPick } from './agent-options';

const style: InvocationOption = { type: 'select', key: 'style', label: 'Style', choices: [{ id: 'plain', label: 'Plain' }, { id: 'shout', label: 'Shout' }] };
const fast: InvocationOption = { type: 'toggle', key: 'fast', label: 'Fast' };
const offer = { options: [style, fast], defaults: { style: 'plain', fast: false, gone: 'x' } };

describe('agent options', () => {
  it('shows the thread’s last settings over the owner’s defaults, and only what still fits', () => {
    const run = { agentId: 'echo', conversation: { spaceId: 'S', threadRootId: 'r' }, options: { style: 'shout', model: 'old' }, createdAt: '2026-12-10T00:00:00Z' } as unknown as Invocation;
    expect(usualSettings(offer, lastUsed([run], 'echo', 'r'))).toEqual({ style: 'shout', fast: false });
    expect(usualSettings(offer, lastUsed([run], 'echo', 'other'))).toEqual({ style: 'plain', fast: false });
  });

  it('keeps a pick only while it differs from the usual setting', () => {
    const usual = { style: 'plain' };
    const picked = withPick({}, usual, 'style', 'shout');
    expect(picked).toEqual({ style: 'shout' });
    expect(withPick(picked, usual, 'style', 'plain')).toEqual({});
  });

  it('sends picks only for the agents the message reaches', () => {
    expect(mentionedIds('[@Echo](#member:echo) and [@Harsh](#member:harsh)')).toEqual(['echo', 'harsh']);
    expect(agentOptionsFor({ echo: { style: 'shout' }, other: { fast: true }, idle: {} }, ['echo', 'idle'])).toEqual({ echo: { style: 'shout' } });
    expect(agentOptionsFor({ echo: {} }, ['echo'])).toBeUndefined();
  });
});
