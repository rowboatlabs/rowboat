import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_INSTRUCTIONS_MAX, AGENT_ROLES, AGENT_ROLE_IDS, AgentRole, ROLE_COLORS, presetRole, routes, type Member } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { liveClient, restClient, startTestHarbor } from './helpers.js';

// Agent roles (2026-12-25, plans/agent-roles-onboarding.md): an agent's owner
// gives it a colored role label, beside its name wherever it posts; every
// member reads it on the roster.

let harbor: RunningHarbor;
let agent: Member;
const as = (token: string) => restClient(harbor, token);
const setProfile = (token: string, profile: Record<string, unknown>) => as(token).put(`/v1/agents/${agent.id}/profile`, profile);

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
  });
  agent = (await as('dev-gagan').post('/v1/agents', { displayName: 'Desk' })).body.agent;
});

afterAll(async () => {
  await harbor.close();
});

describe('the presets', () => {
  it('are ten, each with its own color, a label that fits, and instructions that fit', () => {
    expect(AGENT_ROLES.map((r) => r.id)).toEqual([...AGENT_ROLE_IDS]);
    expect(new Set(AGENT_ROLES.map((r) => r.color)).size).toBe(10);
    for (const r of AGENT_ROLES) {
      expect(ROLE_COLORS).toContain(r.color);
      expect(() => AgentRole.parse(presetRole(r.id))).not.toThrow();
      expect(r.title.length).toBeLessThanOrEqual(128);
      expect(r.instructions.length).toBeLessThanOrEqual(AGENT_INSTRUCTIONS_MAX);
    }
  });
});

describe('setting it', () => {
  it('is the owner’s alone', async () => {
    expect((await setProfile('dev-harsh', { agentRole: presetRole('support') })).status).toBe(403);
  });

  it('sets a preset or a custom label, tells every member, and shows on the roster', async () => {
    const harsh = await liveClient(harbor, 'dev-harsh');
    const r = await setProfile('dev-gagan', { agentRole: presetRole('support', 'teal') });
    expect(r.status).toBe(200);
    expect(routes.setAgentProfile.response.parse(r.body).agent.agentRole).toEqual({ preset: 'support', label: 'Customer Support', color: 'teal' });
    await harsh.until((frames) => frames.some((f) => f.kind === 'profile_updated' && f.member.id === agent.id && f.member.agentRole?.color === 'teal'), 'profile_updated');
    harsh.close();

    await setProfile('dev-gagan', { agentRole: { label: '  Meme   Lord ', color: 'red' } });
    const roster = routes.listOrgMembers.response.parse((await as('dev-harsh').get('/v1/members')).body);
    expect(roster.members.find((m) => m.id === agent.id)!.agentRole).toEqual({ label: 'Meme Lord', color: 'red' });
  });

  it('leaves it alone when left out, clears it on null, and refuses a bad one', async () => {
    expect((await setProfile('dev-gagan', { title: 'Answers users' })).body.agent.agentRole).toEqual({ label: 'Meme Lord', color: 'red' });
    expect((await setProfile('dev-gagan', { agentRole: { label: 'x'.repeat(25), color: 'red' } })).status).toBe(400);
    expect((await setProfile('dev-gagan', { agentRole: { label: 'Ops', color: '#ff0000' } })).status).toBe(400);
    expect((await setProfile('dev-gagan', { agentRole: { label: 'Ops', color: 'red', preset: 'wizard' } })).status).toBe(400);
    const cleared = (await setProfile('dev-gagan', { agentRole: null })).body.agent;
    expect(cleared.agentRole).toBeUndefined();
    expect(cleared.title).toBe('Answers users');
  });

  it('persists specialization-only edits and validates the limit and uniqueness', async () => {
    const role = presetRole('engineering');
    const save = (specializations: string[]) => setProfile('dev-gagan', { agentRole: { ...role, specializations } });
    await setProfile('dev-gagan', { agentRole: role });
    expect((await save([' Backend ', 'AI/ML', 'Full Stack'])).body.agent.agentRole.specializations).toEqual(['Backend', 'AI/ML', 'Full Stack']);
    for (const invalid of [['Backend', 'backend'], ['A', 'B', 'C', 'D'], [' '], ['a'.repeat(25)]]) {
      expect((await save(invalid)).status).toBe(400);
    }
    expect((await setProfile('dev-gagan', { agentRole: role })).body.agent.agentRole).toEqual(role);
  });

  it('publishes and withdraws a template without changing the label', async () => {
    const role = { label: 'QA Lead', color: 'teal' };
    await setProfile('dev-gagan', { agentRole: role });
    await setProfile('dev-gagan', { agentRole: { ...role, template: true } });
    const roster = routes.listOrgMembers.response.parse((await as('dev-harsh').get('/v1/members')).body);
    expect(roster.members.find(m => m.id === agent.id)?.agentRole?.template).toBe(true);
    expect((await setProfile('dev-gagan', { agentRole: role })).body.agent.agentRole).toEqual(role);
  });

  it('is for agents only', async () => {
    expect((await as('dev-gagan').put('/v1/agents/harsh/profile', { agentRole: presetRole('sales') })).status).toBe(404);
  });
});
