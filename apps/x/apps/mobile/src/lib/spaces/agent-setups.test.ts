import { describe, expect, it } from 'vitest';

import { CONNECT_SETUPS, newAgentChoices, pickedTitle } from './agent-setups';
import { agentLabel } from './agents';

// Muse on the phone (2026-12-21, #1808; desktop #1748): New agent offers it,
// its setup is the desktop's one message and then the key, and the message
// never holds the key.
describe('Muse on the phone', () => {
  const muse = CONNECT_SETUPS.find((s) => s.id === 'muse')!;

  it('is on New agent’s list as Your Muse', () => {
    const choice = newAgentChoices([]).find((c) => c.kind === 'muse');
    expect(choice?.places).toEqual([{ id: 'muse', label: 'Your Muse' }]);
    expect(choice?.label).toBe('Muse');
    expect(pickedTitle('muse', 'muse')).toBe('Your Muse');
  });

  it('is added on the watch connection with no platform key', () => {
    expect(muse).toMatchObject({ connection: 'watch', kinds: ['muse'], defaultName: 'Muse' });
    expect(muse.credential).toBeUndefined();
    expect(agentLabel({ agentKind: 'muse', agentConnection: 'watch' })).toBe('Muse');
  });

  it('sends one message naming the server and its signal, and the key apart', () => {
    const steps = muse.setup({ orgUrl: 'https://acme.example', agentKey: 'rbk_secret', signalUrl: 'https://acme.example/v1/signals/rbs_x' })[0]!.steps;
    const message = steps[0]!.code!.text;
    expect(message).toContain('https://acme.example/mcp');
    expect(message).toContain('https://acme.example/v1/signals/rbs_x?since=<cursor>');
    expect(message).toContain('5-second interval');
    expect(message).not.toContain('rbk_secret');
    expect(steps[1]!.values).toEqual([{ label: 'Key', text: 'rbk_secret', secret: true }]);
  });

  it('names where the address goes when it couldn’t be read', () => {
    const message = muse.setup({ orgUrl: 'https://acme.example', agentKey: 'rbk_secret' })[0]!.steps[0]!.code!.text;
    expect(message).toContain('<the address on this agent’s page');
  });
});
