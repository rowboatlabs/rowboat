import { beforeEach, describe, expect, it } from 'vitest';

import { faceOf, forgetFaces, isAgentFace, rememberFaces, subscribeFaces } from './member-faces';

describe('member faces', () => {
  beforeEach(() => forgetFaces());

  it('draws agents as agents, but not people or a connection’s app', () => {
    expect(isAgentFace({ kind: 'agent', agentKind: 'hermes' })).toBe(true);
    expect(isAgentFace({ kind: 'human' })).toBe(false);
    expect(isAgentFace({ kind: 'agent', agentKind: 'connection' })).toBe(false);
    expect(isAgentFace(undefined)).toBeUndefined();
  });

  it('remembers a roster and tells the avatars only when a face changed', () => {
    let calls = 0;
    const stop = subscribeFaces(() => calls++);
    const roster = [
      { id: 'a1', kind: 'agent' as const, agentKind: 'codex' },
      { id: 'p1', kind: 'human' as const, avatarUrl: 'https://org/v1/images/abc' },
    ];
    rememberFaces(roster);
    expect(faceOf('a1')).toEqual({ agent: true, avatarUrl: undefined });
    expect(faceOf('p1')).toEqual({ agent: false, avatarUrl: 'https://org/v1/images/abc' });
    expect(calls).toBe(1);
    const before = faceOf('a1');
    rememberFaces(roster);
    expect(calls).toBe(1);
    // Unchanged faces keep their object, so an avatar's snapshot is stable and it doesn't re-render.
    expect(faceOf('a1')).toBe(before);
    rememberFaces([{ id: 'a1', kind: 'agent', agentKind: 'codex', avatarUrl: 'https://org/v1/images/def' }]);
    expect(faceOf('a1')?.avatarUrl).toBe('https://org/v1/images/def');
    expect(calls).toBe(2);
    stop();
  });
});
