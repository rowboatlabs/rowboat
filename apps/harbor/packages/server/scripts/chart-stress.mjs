// The chart lock under load (2026-12-01, "pods, org charts and tasks"). A chart
// change is the one write that takes more than one space's lock (kernel.ts
// `lockedChart`), and the test suite runs on in-process Postgres with a single
// connection, where a lock-ordering mistake cannot show. This hammers a dev
// Harbor on real Postgres with chart changes, task writes, posts and members
// leaving and rejoining, all at once in the same pods. It passes when every
// request answers (no deadlock, no 5xx) and the chart still holds its rules.
//
//   DATABASE_URL=postgres://… PORT=4399 pnpm dev      # in packages/server
//   BASE=http://localhost:4399 ROUNDS=160 node scripts/chart-stress.mjs
//
// 4xx answers are expected: a member who just left posts, two fills collide.
// Since 2026-12-02 a pod points at its space, its channel: pods are named by
// their own ids, their spaces read from the chart, and one pod keeps moving
// between the two channels while everything else runs.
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
  { op: 'create_pod', ref: 'new:top', name: 'stress-top', lead: { holder: 'ramnique' } },
  { op: 'create_pod', ref: 'new:a', name: 'stress-a', parent: 'new:top', lead: { holder: 'arjun' } },
  { op: 'create_pod', ref: 'new:b', name: 'stress-b', parent: 'new:top', lead: { holder: 'harsh' } },
  { op: 'create_position', ref: 'new:a1', pod: 'new:a', title: 'Engineer', holder: 'gagan' },
  { op: 'create_position', ref: 'new:b1', pod: 'new:b', title: 'Engineer', holder: 'prakhar' },
  { op: 'create_pod', ref: 'new:c', name: 'stress-c', parent: 'new:top', space: 'new:a', lead: { holder: 'gagan' } },
]);
if (made.status !== 200) throw new Error(`setup failed: ${JSON.stringify(made.body)}`);
const { pods, positions } = made.body.created;
const [top, a, b, c] = [pods['new:top'], pods['new:a'], pods['new:b'], pods['new:c']];
const spaceOf = Object.fromEntries(made.body.chart.pods.map((p) => [p.id, p.spaceId]));
const [sa, sb] = [spaceOf[a], spaceOf[b]];
for (const space of [sa, sb]) await admin('POST', `/v1/spaces/${space}/members`, { memberIds: ['ramnique', ...people], actingMode: 'direct' });

const statuses = {};
const note = (label, r) => { const k = `${label} ${r.status}`; statuses[k] = (statuses[k] ?? 0) + 1; if (r.status >= 500) console.log('5xx', label, JSON.stringify(r.body)); return r; };
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const tasks = [];
const jobs = [];
const ROUNDS = Number(process.env.ROUNDS ?? 40);
for (let i = 0; i < ROUNDS; i++) {
  // chart changes, across both pods and the one above
  jobs.push(apply([{ op: 'update_position', position: positions['new:a1'], holder: pick(['gagan', 'prakhar', null]) }]).then((r) => note('fill-a', r)));
  jobs.push(apply([{ op: 'update_position', position: positions['new:b1'], holder: pick(['gagan', 'prakhar', null]) }]).then((r) => note('fill-b', r)));
  jobs.push(apply([{ op: 'update_position', position: positions['new:a1'], pod: pick([a, b]) }, { op: 'create_position', pod: pick([a, b]), title: `Temp ${i}` }]).then((r) => note('move', r)));
  jobs.push(apply([{ op: 'update_pod', pod: pick([a, b]), purpose: `round ${i}` }]).then((r) => note('purpose', r)));
  jobs.push(apply([{ op: 'create_pod', ref: 'new:x', name: `stress-x-${i}`, parent: pick([a, b]), lead: { holder: pick(people) } }]).then((r) => note('new-pod', r)));
  jobs.push(apply([{ op: 'update_pod', pod: c, space: pick([sa, sb]) }]).then((r) => note('move-channel', r)));
  jobs.push(apply([{ op: 'create_pod', ref: 'new:y', name: `stress-y-${i}`, parent: pick([a, b]), space: pick([sa, sb]), lead: { holder: pick(people) } }]).then((r) => note('shared-pod', r)));
  // ordinary writes inside one space's lock, in the same pods
  for (const pod of [sa, sb]) {
    const who = pick(people);
    jobs.push(as(who)('POST', `/v1/spaces/${pod}/tasks`, { title: `t${i}`, assignee: pick(people), actingMode: 'direct' }).then((r) => { if (r.status === 200) tasks.push([pod, r.body.task.id]); return note('task', r); }));
    if (tasks.length) { const [p, t] = pick(tasks); jobs.push(as(pick(people))('POST', `/v1/spaces/${p}/tasks/${t}`, { assignee: pick(people), actingMode: 'direct' }).then((r) => note('hand-on', r))); }
    jobs.push(as(who)('POST', `/v1/spaces/${pod}/messages`, { body: `m${i}`, actingMode: 'direct' }).then((r) => note('post', r)));
  }
  // leaving a pod's space empties positions, inside that space's lock; then back in
  const leaver = pick(['gagan', 'prakhar']);
  const pod = pick([sa, sb]);
  jobs.push(as(leaver)('POST', `/v1/spaces/${pod}/leave`, {}).then((r) => note('leave', r)).then(() => admin('POST', `/v1/spaces/${pod}/members`, { memberIds: [leaver], actingMode: 'direct' })).then((r) => note('rejoin', r)));
  if (i % 8 === 7) await Promise.all(jobs.splice(0));
}
const started = Date.now();
await Promise.all(jobs);

// the chart must still hold
const chart = (await admin('GET', '/v1/chart')).body;
const problems = [];
for (const pod of chart.pods.filter((p) => p.name.startsWith('stress-'))) {
  const inPod = chart.positions.filter((p) => p.podId === pod.id);
  if (inPod.filter((p) => p.lead).length !== 1) problems.push(`${pod.name}: ${inPod.filter((p) => p.lead).length} leads`);
  const holders = inPod.filter((p) => p.holder).map((p) => p.holder);
  if (new Set(holders).size !== holders.length) problems.push(`${pod.name}: a member holds two positions`);
  const members = new Set((await admin('GET', `/v1/spaces/${pod.spaceId}/members`)).body.members?.map((m) => m.id) ?? []);
  if (members.size > 0) for (const h of holders) if (!members.has(h)) problems.push(`${pod.name}: holder ${h} is not in the space`);
}
// every live task that follows a position is assigned to its holder, or to no one
const podSpace = Object.fromEntries(chart.pods.map((p) => [p.id, p.spaceId]));
for (const pod of [sa, sb]) {
  const list = (await admin('GET', `/v1/spaces/${pod}/tasks`)).body.tasks ?? [];
  for (const t of list) {
    if (!t.position || t.status === 'done' || t.status === 'cancelled') continue;
    const pos = chart.positions.find((p) => p.id === t.position);
    if (!pos) problems.push(`task ${t.id} follows a position that is gone`);
    else if (podSpace[pos.podId] !== t.spaceId) problems.push(`task ${t.id} follows a position in a pod in another channel`);
    else if (t.assignee && t.assignee !== pos.holder) problems.push(`task ${t.id} is ${t.assignee}'s but its position is held by ${pos.holder}`);
  }
}
console.log(JSON.stringify({ statuses, problems, pods: chart.pods.filter((p) => p.name.startsWith('stress-')).length, tailMs: Date.now() - started }, null, 1));
const bad = Object.keys(statuses).filter((k) => /\s5\d\d$/.test(k));
process.exit(problems.length || bad.length ? 1 : 0);
