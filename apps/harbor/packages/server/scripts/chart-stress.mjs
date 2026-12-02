// The chart lock under load (2026-12-01, "pods, org charts and tasks"). A chart
// change is the one write that takes more than one space's lock (kernel.ts
// `lockedChart`), and the test suite runs on in-process Postgres with a single
// connection, where a lock-ordering mistake cannot show. This hammers a dev
// Harbor on real Postgres with chart changes, task writes, posts and members
// leaving and rejoining, all at once in the same channels. It passes when every
// request answers (no deadlock, no 5xx) and the chart still holds its rules.
//
//   DATABASE_URL=postgres://… PORT=4399 pnpm dev      # in packages/server
//   BASE=http://localhost:4399 ROUNDS=160 node scripts/chart-stress.mjs
//
// 4xx answers are expected: a member who just left posts, two fills collide.
// Since 2026-12-02 the chart is a tree of positions with named teams: one
// subtree keeps moving between two teams, and a team keeps moving between
// channels, while everything else runs.
const BASE = process.env.BASE ?? 'http://localhost:4399';
const as = (who) => async (method, path, body) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(BASE + path, { method, signal: ctl.signal, headers: { authorization: `Bearer dev-${who}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } finally { clearTimeout(timer); }
};
const admin = as('ramnique');
const people = ['arjun', 'harsh', 'gagan', 'prakhar'];
const apply = (ops, who = admin) => who('POST', '/v1/chart', { ops, actingMode: 'direct' });

const made = await apply([
  { op: 'create_position', ref: 'new:top', title: 'Stress Top', holder: 'ramnique' },
  { op: 'name_team', position: 'new:top', ref: 'new:ttop', name: 'stress-top' },
  { op: 'create_position', ref: 'new:a', title: 'Stress A', reportsTo: 'new:top', holder: 'arjun' },
  { op: 'name_team', position: 'new:a', ref: 'new:ta', name: 'stress-a' },
  { op: 'create_position', ref: 'new:b', title: 'Stress B', reportsTo: 'new:top', holder: 'harsh' },
  { op: 'name_team', position: 'new:b', ref: 'new:tb', name: 'stress-b' },
  { op: 'create_position', ref: 'new:a1', title: 'Engineer', reportsTo: 'new:a', holder: 'gagan' },
  { op: 'create_position', ref: 'new:b1', title: 'Engineer', reportsTo: 'new:b', holder: 'prakhar' },
  { op: 'create_position', ref: 'new:c', title: 'Stress C', reportsTo: 'new:a', holder: 'gagan' },
  { op: 'name_team', position: 'new:c', ref: 'new:tc', name: 'stress-c', space: 'new:ta' },
]);
if (made.status !== 200) throw new Error(`setup failed: ${JSON.stringify(made.body)}`);
const { positions, teams } = made.body.created;
const [a, b] = [positions['new:a'], positions['new:b']];
const spaceOfTeam = Object.fromEntries(made.body.chart.teams.map((t) => [t.id, t.spaceId]));
const [sa, sb] = [spaceOfTeam[teams['new:ta']], spaceOfTeam[teams['new:tb']]];
for (const space of [sa, sb]) await admin('POST', `/v1/spaces/${space}/members`, { memberIds: ['ramnique', ...people], actingMode: 'direct' });

const statuses = {};
const note = (label, r) => { const k = `${label} ${r.status}`; statuses[k] = (statuses[k] ?? 0) + 1; if (r.status >= 500) console.log('5xx', label, JSON.stringify(r.body)); return r; };
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const tasks = [];
const jobs = [];
const ROUNDS = Number(process.env.ROUNDS ?? 40);
for (let i = 0; i < ROUNDS; i++) {
  // chart changes, across both teams and the one above
  jobs.push(apply([{ op: 'update_position', position: positions['new:a1'], holder: pick(['gagan', 'prakhar', null]) }]).then((r) => note('fill-a', r)));
  jobs.push(apply([{ op: 'update_position', position: positions['new:b1'], holder: pick(['gagan', 'prakhar', null]) }]).then((r) => note('fill-b', r)));
  jobs.push(apply([{ op: 'update_position', position: positions['new:a1'], reportsTo: pick([a, b]) }, { op: 'create_position', reportsTo: pick([a, b]), title: `Temp ${i}` }]).then((r) => note('move', r)));
  jobs.push(apply([{ op: 'update_team', team: pick([teams['new:ta'], teams['new:tb']]), purpose: `round ${i}` }]).then((r) => note('purpose', r)));
  jobs.push(apply([{ op: 'create_position', ref: 'new:x', title: `X ${i}`, reportsTo: pick([a, b]), holder: pick(people) }, { op: 'name_team', position: 'new:x', name: `stress-x-${i}` }]).then((r) => note('new-team', r)));
  jobs.push(apply([{ op: 'update_team', team: teams['new:tc'], space: pick([sa, sb]) }]).then((r) => note('move-channel', r)));
  jobs.push(apply([{ op: 'update_position', position: positions['new:c'], reportsTo: pick([a, b]) }]).then((r) => note('move-subtree', r)));
  // ordinary writes inside one space's lock, in the same channels
  for (const space of [sa, sb]) {
    const who = pick(people);
    jobs.push(as(who)('POST', `/v1/spaces/${space}/tasks`, { title: `t${i}`, assignee: pick(people), actingMode: 'direct' }).then((r) => { if (r.status === 200) tasks.push([space, r.body.task.id]); return note('task', r); }));
    if (tasks.length) { const [s, t] = pick(tasks); jobs.push(as(pick(people))('POST', `/v1/spaces/${s}/tasks/${t}`, { assignee: pick(people), actingMode: 'direct' }).then((r) => note('hand-on', r))); }
    jobs.push(as(who)('POST', `/v1/spaces/${space}/messages`, { body: `m${i}`, actingMode: 'direct' }).then((r) => note('post', r)));
  }
  // leaving a channel empties positions, inside that space's lock; then back in
  const leaver = pick(['gagan', 'prakhar']);
  const space = pick([sa, sb]);
  jobs.push(as(leaver)('POST', `/v1/spaces/${space}/leave`, {}).then((r) => note('leave', r)).then(() => admin('POST', `/v1/spaces/${space}/members`, { memberIds: [leaver], actingMode: 'direct' })).then((r) => note('rejoin', r)));
  if (i % 8 === 7) await Promise.all(jobs.splice(0));
}
const started = Date.now();
await Promise.all(jobs);

// the chart must still hold
const chart = (await admin('GET', '/v1/chart')).body;
const problems = [];
const byId = new Map(chart.positions.map((p) => [p.id, p]));
for (const p of chart.positions) {
  if (p.reportsTo && !byId.has(p.reportsTo) && !p.reportsToHidden) problems.push(`${p.title}: reports to a position that is gone`);
  if (!p.reportsTo && !p.reportsToHidden && !p.holder) problems.push(`${p.title}: a root with no holder`);
  let up = p.reportsTo; let n = 0;
  while (up && n < 300) { up = byId.get(up)?.reportsTo; n += 1; }
  if (n >= 300) problems.push(`${p.title}: a cycle`);
  if (p.holder && p.spaceId && (p.title === 'Engineer' || p.title.startsWith('Stress'))) {
    const members = new Set((await admin('GET', `/v1/spaces/${p.spaceId}/members`)).body.members?.map((m) => m.id) ?? []);
    if (members.size > 0 && !members.has(p.holder)) problems.push(`${p.title}: holder ${p.holder} is not in its channel`);
  }
}
// every live task that follows a position is assigned to its holder, or to no one, in that position's channel
for (const space of [sa, sb]) {
  const list = (await admin('GET', `/v1/spaces/${space}/tasks`)).body.tasks ?? [];
  for (const t of list) {
    if (!t.position || t.status === 'done' || t.status === 'cancelled') continue;
    const pos = byId.get(t.position);
    if (!pos) problems.push(`task ${t.id} follows a position that is gone`);
    else if (pos.spaceId !== t.spaceId) problems.push(`task ${t.id} follows a position in another channel`);
    else if (t.assignee && t.assignee !== pos.holder) problems.push(`task ${t.id} is ${t.assignee}'s but its position is held by ${pos.holder}`);
  }
}
console.log(JSON.stringify({ statuses, problems, teams: chart.teams.filter((t) => t.name.startsWith('stress-')).length, tailMs: Date.now() - started }, null, 1));
const bad = Object.keys(statuses).filter((k) => /\s5\d\d$/.test(k));
process.exit(problems.length || bad.length ? 1 : 0);
