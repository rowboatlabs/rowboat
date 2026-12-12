import { describe, expect, it } from 'vitest';

import { readersLabel, secretReaders, secretsPayload, setupSecretName, validSecretName, valueInBody, withSecret } from './message-secrets';

describe('message secrets', () => {
  it('takes an environment variable’s name', () => {
    expect(validSecretName('ANTHROPIC_API_KEY')).toBe(true);
    expect(validSecretName('_key2')).toBe(true);
    expect(validSecretName('2KEY')).toBe(false);
    expect(validSecretName('MY-KEY')).toBe(false);
    expect(validSecretName('')).toBe(false);
  });

  it('goes to the members a message mentions, and the other member of a DM', () => {
    const body = 'here [@Boss](#member:boss) and [@Harsh](#member:harsh), [@Boss](#member:boss)';
    expect(secretReaders(body)).toEqual(['boss', 'harsh']);
    expect(secretReaders('no one', 'boss')).toEqual(['boss']);
    expect(secretReaders('nobody')).toEqual([]);
  });

  it('names its readers', () => {
    const names = new Map([['boss', 'Boss'], ['harsh', 'Harsh']]);
    expect(readersLabel(['boss'], names)).toBe('Boss');
    expect(readersLabel(['harsh', 'boss', 'me'], names, 'me')).toBe('Harsh, Boss and you');
  });

  it('keeps one secret per name, and sends none when there are none', () => {
    const one = withSecret([], { name: 'A', value: '1' });
    expect(withSecret(one, { name: 'A', value: '2' })).toEqual([{ name: 'A', value: '2' }]);
    expect(secretsPayload([])).toEqual({});
    expect(secretsPayload(one)).toEqual({ secrets: [{ name: 'A', value: '1' }] });
  });

  it('notices a value pasted into the text', () => {
    expect(valueInBody('here sk-ant-123', [{ name: 'K', value: 'sk-ant-123' }])).toBe(true);
    expect(valueInBody('here', [{ name: 'K', value: 'sk-ant-123' }])).toBe(false);
  });

  it('suggests the key a setup card waits for', () => {
    expect(setupSecretName({ kind: 'create_agent', displayName: 'C', agentKind: 'claude-code' })).toBe('ANTHROPIC_API_KEY');
    expect(setupSecretName({ kind: 'create_agent', displayName: 'R', agentKind: 'codex', connection: 'replicas' })).toBe('REPLICAS_API_KEY');
    expect(setupSecretName({ kind: 'create_agent', displayName: 'A', agentKind: 'hermes', connection: 'agent37' })).toBe('AGENT37_API_KEY');
  });
});
