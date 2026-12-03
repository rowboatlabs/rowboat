import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SlackPeoplePreview } from '@rowboat/spaces-protocol';
import { startTestHarbor } from './helpers.js';
import { zip } from './slack-zip-fixture.js';
import type { RunningHarbor } from '../src/server.js';

let harbor: RunningHarbor;
let shared: string;
const selection = {
  channelIds: ['C'], workspace: 'design.slack.com',
  bytes: zip({
    'channels.json': [{ id: 'C', name: 'design', members: ['email','name','partial','collision','conflict','bot'] }, { id: 'other', name: 'other', members: ['unused'] }],
    'users.json': [
      { id: 'email', profile: { real_name: 'Different Person', email: ' AVERY@example.org ' } },
      { id: 'name', profile: { real_name: ' Harshvardhan   VATSA ', display_name: 'Harsh' } },
      { id: 'partial', profile: { real_name: 'Harsh' } },
      { id: 'collision', profile: { real_name: 'Robin Jones' } },
      { id: 'conflict', profile: { real_name: 'Avery Chen', email: 'wrong@example.org' } },
      { id: 'bot', is_bot: true, profile: { email: 'avery@example.org' } },
      { id: 'unused', profile: { real_name: 'Avery Chen' } },
    ],
    'design/2026-01-01.json': [{ ts: '1767225600.000001', type: 'message', user: 'email', bot_id: 'B1', bot_profile: { name: 'Design app' }, text: 'Design review' }],
  }).toString('base64'),
};
const people = async (memberId: string) => {
  const response = await fetch(harbor.url + '/v1/imports/slack/people', {
    method: 'POST', headers: { authorization: 'Bearer dev-' + memberId, 'content-type': 'application/json' },
    body: JSON.stringify(selection),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return SlackPeoplePreview.parse(await response.json()).people;
};
beforeAll(async () => {
  harbor = await startTestHarbor({
    seedMembers: [{id:'admin',displayName:'Importer'},{id:'avery',displayName:'Avery Chen'},{id:'harsh',displayName:'Harshvardhan Vatsa'},
      {id:'robin1',displayName:'Robin Jones'},{id:'robin2',displayName:'Robin Jones'}],
    seedSpaces:[{name:'Design team',creator:'admin'}],
  });
  shared = (await harbor.service.listSpaces({memberId:'admin'})).find(s => s.name==='Design team')!.id;
  await harbor.store.recordVerifiedEmail('avery','avery@example.org',10);
  await harbor.store.recordVerifiedEmail('avery',null,9);
});
afterAll(async () => { await harbor?.close(); });
it('scopes addresses to human organization admins, deduplicates selected humans, and prioritizes email then exact full name', async () => {
  const rows = await people('admin');
  expect(rows).toHaveLength(5);
  expect(rows.find(p => p.id==='email')).toMatchObject({name:'Different Person',reason:'email',email:'avery@example.org',candidates:[{id:'avery',email:'avery@example.org'}]});
  expect(rows.find(p => p.id==='name')).toMatchObject({name:'Harsh',reason:'name',candidates:[{id:'harsh'}]});
  expect(rows.find(p => p.id==='partial')).toMatchObject({reason:'none',candidates:[]});
  expect(rows.find(p => p.id==='collision')?.candidates).toHaveLength(2);
  expect(rows.find(p => p.id==='conflict')).toMatchObject({reason:'conflict',email:'wrong@example.org'});
  expect(JSON.stringify(await people('harsh'))).not.toContain('@');
  const admin = (await harbor.store.getMember('admin'))!;
  await harbor.store.putMember({ ...admin, role: 'member' });
  expect(JSON.stringify(await people('admin'))).not.toContain('@');
  await harbor.store.putMember(admin);
  await harbor.service.createSpace({memberId:'harsh'},'Unrelated space');
  expect(JSON.stringify(await people('harsh'))).not.toContain('@');
});
it('keeps confirmed links through a retry, with no email in jobs, profiles, events or channel previews and no new membership', async () => {
  const actor = {memberId:'admin'};
  const links = [{userId:'email',memberId:'avery'}];
  await expect(harbor.service.startSlackImport(actor,{...selection,links:[{userId:'unused',memberId:'avery'}]})).rejects.toThrow();
  expect(JSON.stringify(await harbor.service.previewSlackImport(actor,Buffer.from(selection.bytes,'base64')))).not.toContain('@');
  await harbor.service.stopImports();
  const job = await harbor.service.startSlackImport(actor,{...selection,links});
  expect(JSON.stringify(await harbor.store.getSlackJob(job.id))).not.toContain('@');
  const failure = vi.spyOn(harbor.store,'appendMessage').mockRejectedValueOnce(new Error('interrupted'));
  harbor.service.startImports();
  await vi.waitFor(async () => expect((await harbor.service.getSlackImport(actor,job.id)).status).toBe('failed'),{ timeout:15000 });
  failure.mockRestore();
  await harbor.service.retrySlackImport(actor,job.id);
  await vi.waitFor(async () => expect((await harbor.service.getSlackImport(actor,job.id)).status).toBe('completed'),{ timeout:15000 });
  const spaceId=job.channels[0]!.spaceId;
  expect(spaceId).not.toBe(shared);
  expect((await harbor.store.listMemberships(spaceId)).map(m=>m.memberId)).toEqual(['admin']);
  const [message]=await harbor.store.listMessagesBySpace(spaceId);
  const profile=await harbor.service.getSlackProfile(actor,spaceId,message!.id);
  expect(profile.memberId).toBe('avery');
  expect(JSON.stringify(profile)).not.toContain('@');
  expect(JSON.stringify(await harbor.store.listEventsAfter(spaceId,0))).not.toContain('@');
  expect(JSON.stringify(await harbor.service.listSlackImports(actor))).not.toContain('@');
});

it('adds confirmed participants per channel and announces each new membership only after commit', async () => {
  const actor = { memberId: 'admin' };
  const input = {
    ...selection,
    workspace: 'confirmed.slack.com',
    channelIds: ['C', 'other'],
    addLinkedMembers: true,
    links: [{ userId: 'name', memberId: 'harsh' }, { userId: 'unused', memberId: 'avery' }],
  };
  const frames: string[] = [];
  const unsubscribe = harbor.hub.subscribeMember('harsh', frame => {
    if (frame.kind === 'space_added') frames.push(frame.spaceId);
  });
  try {
    await harbor.service.stopImports();
    const job = await harbor.service.startSlackImport(actor, input);
    const design = job.channels.find(c => c.id === 'C')!.spaceId;
    const other = job.channels.find(c => c.id === 'other')!.spaceId;
    const failure = vi.spyOn(harbor.store, 'appendMessage').mockRejectedValueOnce(new Error('interrupted'));
    harbor.service.startImports();
    await vi.waitFor(async () => expect((await harbor.service.getSlackImport(actor, job.id)).status).toBe('failed'));
    failure.mockRestore();
    expect(await harbor.store.listMemberships(design)).toEqual([]);
    expect(frames).toEqual([]);

    await harbor.service.retrySlackImport(actor, job.id);
    await vi.waitFor(async () => expect((await harbor.service.getSlackImport(actor, job.id)).status).toBe('completed'));
    const roster = async (spaceId: string) => (await harbor.store.listMemberships(spaceId)).map(m => m.memberId).sort();
    expect(await roster(design)).toEqual(['admin', 'harsh']);
    expect(await roster(other)).toEqual(['admin', 'avery']);
    expect(frames).toEqual([design]);

    const append = await harbor.service.startSlackImport(actor, {
      ...input, existingChannels: 'append', links: [...input.links, { userId: 'email', memberId: 'avery' }],
    });
    await vi.waitFor(async () => expect((await harbor.service.getSlackImport(actor, append.id)).status).toBe('completed'));
    expect(await roster(design)).toEqual(['admin', 'avery', 'harsh']);
    expect(await roster(other)).toEqual(['admin', 'avery']);
    expect(frames).toEqual([design]);
  } finally {
    unsubscribe();
  }
});
