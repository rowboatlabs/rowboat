import { describe, expect, it } from 'vitest';
import type { Member, Space } from '@rowboat/spaces-protocol';
import { homeLine, reportingHere, reportsToFooter, reportsToName, visitingFrom, visitorCaption, visitorHome } from './reporting';

// Spaces that report to spaces on the phone (2026-12-22, #1774; desktop #1764): where a visitor is from, and a space's Reports to.

const space = (id: string, extra: Partial<Space> = {}): Space => ({
  id, name: id, createdAt: '2026-12-18T00:00:00.000Z', kind: 'shared', visibility: 'private', archived: false, graph: false, isDefault: false, ...extra,
});
const agent = (id: string, extra: Partial<Member> = {}): Member => ({ id, displayName: id, role: 'member', kind: 'agent', ...extra });
const own = { agentKind: 'rowboat', agentConnection: 'builtin' } as const;

const eng = space('eng', { agentId: 'eng-agent' });
const socials = space('socials', { agentId: 'socials-agent', reportsTo: { spaceId: 'eng' } });
const all = [eng, socials, space('ops')];

describe('where a visitor is from', () => {
  it('names the home of another space’s own agent, and nothing for anyone else', () => {
    expect(visitingFrom(agent('socials-agent', own), eng, all)).toBe(socials);
    expect(visitingFrom(agent('eng-agent', own), eng, all)).toBeUndefined();
    expect(visitingFrom(agent('ada'), eng, all)).toBeUndefined();
    expect(visitingFrom(agent('other-agent', own), eng, all)).toBeNull();
  });

  it('falls back to Harbor’s reporting view for a space the reader is not in', () => {
    const reporting = { reports: [{ spaceId: 'design', name: 'design', agent: 'design-agent' }] };
    expect(visitorHome(agent('design-agent', own), eng, all, reporting)).toBe('design');
    expect(visitorHome(agent('design-agent', own), eng, all)).toBeNull();
    expect(visitorHome(agent('socials-agent', own), eng, all, reporting)).toBe('socials');
    expect(visitorHome(agent('ada'), eng, all, reporting)).toBeUndefined();
  });

  it('captions a member row and a mention', () => {
    expect(visitorCaption('socials')).toBe('From #socials');
    expect(visitorCaption(null)).toBe('From another space');
    expect(visitorCaption(undefined)).toBeUndefined();
  });

  it('says on the agent’s page whose agent it is and where that space reports', () => {
    expect(homeLine('socials-agent', all)).toBe('The agent of #socials, which reports to #eng');
    expect(homeLine('eng-agent', all)).toBe('The agent of #eng');
    expect(homeLine('socials-agent', [socials])).toBe('The agent of #socials, which reports to another space');
    expect(homeLine('ada', all)).toBeUndefined();
  });
});

describe('a space’s Reports to, read-only', () => {
  it('names the space reported to, from the reader’s spaces or the reporting view', () => {
    expect(reportsToName(socials, all)).toBe('#eng');
    expect(reportsToName(eng, all)).toBe('No space');
    const hidden = space('x', { reportsTo: { spaceId: 'secret' } });
    expect(reportsToName(hidden, all)).toBe('A space you can’t see');
    expect(reportsToName(hidden, all, { reportsTo: { spaceId: 'secret', name: 'Leadership', picked: false } })).toBe('#Leadership');
  });

  it('says what the visitor does there, and that an admin changes it elsewhere', () => {
    expect(reportsToFooter(socials, { agentName: 'Socials', toName: 'Eng' })).toBe(
      'Socials is a visitor there: it posts what this space finished, and mentions Eng when it needs something. It does its own work here. An org admin in both spaces changes this on the desktop or web.',
    );
    expect(reportsToFooter(socials, {})).toContain('Its agent is a visitor there');
    expect(reportsToFooter(socials, {})).toContain('mentions no agent');
    expect(reportsToFooter(space('d', { reportsTo: { spaceId: 'eng' } }), {})).toMatch(/^This space has no agent of its own/);
    expect(reportsToFooter(eng, {})).toMatch(/^Reports to no space\./);
  });

  it('lists the spaces reporting here', () => {
    expect(reportingHere(eng, all)).toEqual(['socials']);
    expect(reportingHere(eng, all, { reports: [{ spaceId: 'z', name: 'zeta' }, { spaceId: 'a', name: 'alpha' }, { spaceId: 'h' }] })).toEqual(['A space you can’t see', 'alpha', 'zeta']);
    expect(reportingHere(socials, all)).toEqual([]);
  });
});
