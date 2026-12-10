# Harbor — how it is built

Harbor is the Spaces server: orgs, spaces, members, an append-only log, three faces. This file is the mechanics — where things live, the invariants, the slice a capability cuts through, how to run and ship. What Spaces *is* and why is [SPEC.md](./SPEC.md); what the wire *means* is [CONTRACT.md](./CONTRACT.md). One kind of fact per document; link, never restate.

## Layout

Three pnpm workspace packages under `packages/`:

- **`protocol/`** — `@rowboat/spaces-protocol`, the contract: zod schemas imported by the server *and* the app, so drift is structurally impossible. `core.ts` (the objects), `calendar.ts` (what a calendar entry's times mean: the zone arithmetic, `expandOccurrences`, the one computation of a repeat's occurrences, shared with the app, and the times in words; 2026-11-28), `task.ts` (what a member sends to write a task, what a reader is told of the tasks a task names, and `taskWaitsOn`, the one computation of whether a task still waits, shared with the app; 2026-12-01), `chart.ts` (what a member sends to change the org chart or propose a change, `reportsTo` and the other questions asked of a chart, shared with the app, and the chart templates, 2026-12-01; beside them autonomous spaces' `CHARTER_PATH` and `SetAutonomy`, 2026-12-02), `blob.ts` (blob metadata and the download filename policy shared with desktop, 2026-11-06), `ids.ts` (ids, the link grammar and its one parser), `changeset.ts`, `events.ts` (`SpaceEvent` and the live frames), `invocation.ts` (the agent contracts: `Invocation`, its states, `InvocationOption`, `InvocationUpdate`, `ConnectorCapabilities`), `approval.ts` (`Approval`, an agent's request for a person's OK, and its choices), `api.ts` (`routes`), `mcp.ts` (`mcpTools`), `mentions.ts`, `graph.ts` (the space graph a member reads, and `weighGraph`, the one computation of an edge's weight, shared with the app; 2026-11-12), `connection.ts` (a space connection, the apps and triggers it is chosen from, and the event the control plane delivers; 2026-11-28), `agent-prompt.ts` (what every connector writes into its agent's message: the request, the thread, files, and standing guidance when the connector opens a session or cannot confirm continuity (2026-12-03); 2026-10-28, amended 2026-11-11), `search.ts`, `invite.ts`, `errors.ts`, `fixtures/merge/` (the golden merge cases every engine must pass).
- **`agent-runtime/`** — `@rowboat/agent-runtime`, the agent loop the desktop app runs, moved here from `apps/x` so Harbor can run it too (2026-12-02). Two halves, imported by path. The turn's types and reducers (`turns.ts`, `message.ts`, `analytics.ts`, `origins.ts`, `reasoning.ts`) are zod only and reach the renderer and the phone through `@x/shared`. `runtime/` is the loop (`TurnRuntime`: one model step at a time, permissions, tools, suspension, budgets) behind interfaces a host fills in: the turn store, the model and tool registries, the agent resolver, the permission checker. It depends on nothing in Harbor or the desktop. `ai/` is what both hosts need around an AI SDK call and must agree on: the stored-to-wire message encoding and the reading of one streamed step. It imports nothing from the SDK, because the package is linked beside two copies of it and a second copy's types and tool objects don't mix; each host makes the call with its own.
- **`server/`** — `@rowboat/harbor`:

| `src/` | Owns |
|---|---|
| `core/kernel.ts` | store, hub, org, the read-only knob, the space lock with its publish-after-commit outbox, the chart lock (`lockedChart`, 2026-12-01) and `chartChanged`, `append` / `nextOffset` / `appendNext`, `requireSpace` / `requireReadableSpace` / `requireMember`, `guardWrite`, `attributionOf`, `publishProfile` (org member notifications after profile persistence, 2026-10-22) |
| `core/spaces.ts` | spaces, direct messages, invites and the bind ceremony, the roster, `me`, agent members (`createAgent`), push registration, the read-gated replay and membership-gated live relays |
| `core/agents.ts` | agent members' owners and keys: add an agent, list the ones a member manages, create and revoke keys; a platform agent's alert hook (set, clear, and the pre-auth delivery's secret check) |
| `core/agent-presence.ts` | whether an agent whose connector holds its own key is connected (local agents, 2026-10-28): live connections counted per agent from `ws.ts`, the roster's `online`, and `agent_presence` to every member after a grace; human connections share that count and grace through `onlinePeople` / `member_presence` (2026-11-04) |
| `core/hosting.ts` | managed agents (spec §8 Maritime, 2026-10-26): the hosting record per agent Rowboat's own platform account runs, creation (intent, then the platform, then the member with the platform's id and the deployment's key sealed as its credential), deletion, the worker that follows the platform to `ready` and through `deleted`, and managing the VM (2026-10-27: environment, power, commands, logs, files, skills, triggers) for the owner or an admin; the platform's calls are a `HostingProvider`'s and its `HostingOps` (`connectors/maritime/provisioning.ts`) |
| `core/invocations.ts` | invoking agent members (spec §8): the trigger `Feed.postMessage` runs in its transaction, the per-(agent, conversation) queue, the connector's operations, cancel and stop, and approvals (part 4: raised with their card in `Feed.postMessage`'s transaction, decided by a person, settled by the connector; `approval-card.ts` writes the card's text); its frames leave after the commit through its own outbox, which also accumulates per-turn activity in memory and clears it on terminal states (2026-11-01); snapshots attach history, live frames carry only the new entry. Since 2026-11-29 it also settles confirmed steering messages and returns unclaimed corrections to the conversation queue when their target ends; since 2026-12-10 a minute check fails a turn gone silent while a message waits behind it |
| `core/super-agents.ts` | super agents (spec §4 Agent members, 2026-11-02; the owner's switch since 2026-11-09): a super agent's `create_agent` and `delete_agent`, at once, as an approval card Harbor raises on its turn and applies once its owner allows it, or as a setup card its owner completes by adding the agent with the card as `request`, or, since 2026-12-02, the super agent completes from a key its owner handed it as a message secret (`completeFromChat`) |
| `core/graph.ts` | the space graph (spec §8 Space graph, 2026-11-12): an admin's switch per space, the membership-gated read, and the worker that keeps each graph space's judgments current. What it finds without a model is `graph/text.ts` (references, identifiers, candidate topics); what it asks Jev and how answers become edges is `graph/questions.ts`; `jev.ts` is the client, through OpenRouter on the deployment's key |
| `core/connections.ts` | space connections (spec §8 Space connections, 2026-11-28): connecting an app to a space with its own member, the catalogue, taking a signed delivery once, and the worker that decides each event and posts it. The control plane's client and the delivery signature are `connections/backend.ts`; reading a payload without knowing its app is `connections/payload.ts`; what Jev is asked is `connections/questions.ts`; the post's prompt, its fallback line and the cleaning that strips mentions are `connections/write.ts`; the gateway call is `connections/writer.ts`. Since 2026-12-01 it also lets the space's members use the connected app: listing its actions, running a read, raising the approval card for a write, running it once a person allows it (`applyApproval`, from `service.decideApproval`), and asking the agent to carry on (`Invocations.resume`) |
| `core/space-agent.ts` | the space agent's switch (spec §8 The space agent, 2026-12-02): an org admin turning a space's own agent on, which makes the member, mints its gateway key and joins it, or off, which deletes it; what runs it is `connectors/space-agent/` |
| `core/assets.ts` | assets by id, versions, the change log, blobs, history, diff |
| `core/imports.ts` | Slack previews and durable import jobs: bounded parsing, owner gates, resumable worker, per-channel transactional history and provenance (2026-11-16); parser in `imports/`, schemas in `protocol/slack-import.ts`, migrations 067 and 079–082; optional space-scoped profile links are read/write through the same aggregate (2026-11-17) |
| `imports/slack.ts`, `imports/preview-slack.ts` | bounded, read-only Slack JSON ZIP parsing and the local preview command (2026-11-12); normalized source records and warnings, no database or service writes; format and limits in `packages/server/src/imports/README.md` |
| `core/images.ts` | profile images: a member's avatar and the org's logo, the org-wide image registry (`org_images`) and its read gate |
| `core/feed.ts` | messages, threads, topics, reactions, polls, search, mention stamps and their backfill, and the secrets a message shares with the members it mentions (sealed apart from the log, read only by those readers, 2026-11-04) |
| `core/calendar.ts` | the space calendar (spec §7 The space calendar, 2026-11-28): entries, the range read with its occurrences, and what a write tells the members it tags, each post made in the write's own transaction through `Feed.postWithin`; `calendar-card.ts` writes the card's text and the lines its thread gets |
| `core/tasks.ts` | tasks (spec §7 Tasks, 2026-12-01): opening, changing and taking a task, the reads with what each reader may know of the tasks a task names, and what a write tells the members it concerns, each post made in the write's own transaction through `Feed.postWithin`; `task-card.ts` writes the card's text and the lines its thread gets. Tasks in other spaces are read and never written, so nothing here crosses a space lock |
| `core/chart.ts` | the org chart (spec §5 The org chart and teams, 2026-12-01; a tree of positions with named teams since 2026-12-02): the read, per reader; `plan`, which works a batch of changes out against the chart without writing; `apply`, which runs it under the chart lock, all or none, making each new team's own channel (open, autonomous, its agent head the DRI); proposals. `chart-card.ts` writes a proposal's card and the message a channel gets when positions in it are filled; `positions.ts` works out a position's channel (its nearest named team's space, else the default space; never stored), the positions a member holds in a space, and empties them when the member leaves it, called from every way out in `spaces.ts` |
| `core/autonomy.ts` | autonomous spaces (spec §5 Autonomous spaces, 2026-12-02): making a space autonomous or regular and naming its DRI, with its charter; `driLeft`, called from every way out in `spaces.ts`. What reaches the DRI is decided where it happens: `Invocations.unaddressed` for a message, `Tasks.concerned` and `create` for a task |
| `core/read-state.ts` | read marks, follows, unread, Activity, read-all |
| `service.ts` | `HarborService`, the facade: one delegate per public method, `org` / `readOnly` accessors |
| `policy.ts` | who may do what — pure decisions over facts the core loads; `enforce` throws |
| `store.ts`, `pg-store.ts` | the data boundary and its one driver; `PgStore.transaction(fn)` for an org-level all-or-nothing write the caller shares (`directory.ts`); `sql.ts` (node-postgres), `sql-pglite.ts` (Postgres in-process) |
| `migrations.ts` | the append-only schema ladder |
| `http.ts`, `ws.ts`, `mcp.ts` | the three faces; `origin.ts` (the public origin behind the proxy); `cors.ts` (the browser origins the render face and the apex answer); `session.ts` (the web app's session cookie: minting it, and when a request may use it) |
| `auth.ts`, `auth-oidc.ts` | the drivers, `bindAuth` / `OrgAuth` (which resolves agent keys ahead of any driver), `authenticateRequest`, the RFC 9728 helpers; `consent.ts` (the login page); `agent-keys.ts` (minting and hashing an agent key) |
| `runtime.ts` | `buildOrgRuntime` — the one assembly of an org |
| `billing.ts` | billing for managed agents (2026-11-04): the `BillingAccounts` Harbor reports to and asks, and its HTTP client for rowboatx-backend's internal routes; `core/hosting.ts` owns when it is called |
| `server.ts`, `main.ts` | `startHarbor` (one org) and the dev seed; the binary (dev, or `HARBOR_MODE=deployment`) |
| `deployment.ts`, `directory.ts`, `apex.ts` | many orgs from one process: host → org runtime; the org directory; the apex face (create org, my orgs) |
| `notify.ts`, `push.ts` | the one notification decision; Expo delivery |
| `hub.ts`, `blobs*.ts`, `mime.ts`, `merge.ts`, `search.ts`, `mentions-backfill.ts` | in-process fan-out, blob drivers, sniffing, the three-way merge, query parsing, the mentions backfill |
| `connectors/` | connectors Harbor runs for platform agents (spec §8 Connectors): `platforms.ts` (the registry), `host.ts` (one per platform agent, started with the org), `replicas/` (the Replicas connector: its API client and event stream, turn reading, the prompt), `agent37/` (the Agent37 connector: its API client and SSE parser, the turn loop, the prompt, and `setup.ts`, the Add flow's listing and creating of instances, 2026-11-02), `conductor/` (the Conductor connector: its API client, polling, transcript reading), `maritime/` (the Maritime connector: its API client, one shell template per runtime in `runtimes.ts`, the exec-driven turn loop with separate catalogue maintenance after settling a turn (2026-11-01), `provisioning.ts`, the managed-hosting provider, and `setup.ts`, the Add flow's listing of the agents a key reaches), `common/` (what the coding-agent connectors share: the thread context and files, reading a coding agent's events), `jev/` (Jev, the agent Harbor itself is: its TypeSafe client, the tag questions, the per-space pass over every message), `thread-prompt.ts` (what both write into a prompt: attachments, the request marker, the standing paragraph; since 2026-10-28 a re-export of the protocol's `agent-prompt.ts`, which the desktop's local agents use too, as `common/prompt.ts`'s `buildPrompt` is); `commands.ts` (bots: a service's agent answering commands from its API, 2026-10-03) with `posthog/` and `cal/`, each a client, its commands and what its alerts say; `attio/` validates Attio credentials and read access through the same bot host; `sealing.ts` seals their platform keys under `HARBOR_INTEGRATION_KEY` |
| `connectors/space-agent/` | the space agent's connector (2026-12-02): each invocation is one turn of `@rowboat/agent-runtime`'s loop, its turns in `space_agent_turns` (`turn-store.ts`), its tools the agent face's through `runMcpTool` plus the space's files as a file system and `wait_for_reply` (`tools.ts`), what it is told (`prompt.ts`), and the gateway call with Harbor's own AI SDK (`models.ts`). Since 2026-12-05 `wake-ups.ts` runs calendar entries that `wakesSpaceAgent`, rebuilt 2026-12-07 on the old web app's job rules (apps/rowboat PR #199): one worker per org, in two stages over migration 078's tables. A rule row per entry (`space_agent_wake_ups`, kept by `core/calendar.ts` in the entry's own write) holds the next start owed; a tick reads the due ones and moves each on in one compare-and-set statement that also records the run. A run row per start (`space_agent_wake_runs`) is locked by one worker, handed to the agent's connector (`HostedConnectors.wakeUp`, a turn with no invocation and no thread), and settled with how it ended; failures retry with a backoff, a lost worker's run is ended, and a run given up on is said in the space as the agent (`wakeUpFailedBody`). Rules and runs are never on the wire. Every claim is one statement, so none of it assumes a single instance. No agent has a timer of its own for this |
| `connectors/maritime/plugin.ts` | Host-side wake for plugin members with a managed VM (2026-11-27). The gateway takes invocations and publishes capabilities. The hosting worker binds its agent key and owner DM during provisioning. |
| `stats.ts`, `internal.ts` | the live-load counters (connections, subscriptions, frames per minute by kind, deliveries) and the operator face that reads them, `GET /internal/stats` behind `HARBOR_INTERNAL_KEY` |

`examples/echo-agent.mjs` is the smallest connector for the agent contract (spec §8): one agent's key, the live frame plus a list every minute, acknowledge, report, reply in the thread. Run it against a dev Harbor to watch invocations end to end, and start a real connector from its shape. The Hermes connector is that shape as a Hermes platform plugin, in its own repo ([rowboatlabs/hermes-rowboat](https://github.com/rowboatlabs/hermes-rowboat)); nothing in Harbor is specific to it. The Replicas, Agent37 and Conductor connectors are the same shape run inside Harbor (`connectors/replicas/`, `connectors/agent37/`, `connectors/conductor/`), because Harbor calls those platforms; `test/fake-replicas.ts`, `test/fake-agent37.ts` and `test/fake-conductor.ts` stand in for their APIs in the tests. Jev's connector (`connectors/jev/`, spec §8 Jev) is run the same way but is not invoked: it reads every message in its spaces from a per-space cursor and posts tags through `relayMentions`; `test/fake-typesafe.ts` stands in for TypeSafe's API as OpenRouter serves it.

`test/` has one file per feature, every one on in-process Postgres. `helpers.ts` gives `startTestHarbor` (a harbor over a fresh database, closed with it), `restClient`, `agentClient`, `liveClient`, `startFakeAs` (a fake authorization server: discovery, JWKS, minted JWTs). `day-in-the-life.test.ts` is spec §11 as code; `mcp-parity.test.ts` proves the agent face; `policy.test.ts` pins every rule without a store.

## Invariants

- **One core, three doors.** The faces hold `{ service, auth: OrgAuth }` and never the store. Rowboat's own agent uses the same MCP tools as any agent; there is no privileged path.
- **Rules live in `policy.ts`.** Every question of the form "may this actor do this to this space or message" is a pure decision there; the core loads the facts and asks; no face decides anything.
- **Reading and acting have separate gates (2026-09-23, spec §5).** `requireReadableSpace` loads the space, membership, and org member for `canReadSpace`; only shared open spaces admit nonmembers. `requireMember` and `lockedAs` retain the membership-only `canAccessSpace` rule. `requireOrgMember` guards browse/self-join. Durable events use the transaction outbox, never publish an uncommitted write.
- **Every write to the log runs inside the space lock (2026-09-25, PR #1121).** Membership-gated relays and personal state check the gate and act directly, without a transaction. A member's log write uses `k.lockedAs(ctx, spaceId, …)`, which re-verifies access inside the transaction, so a write that lost a race to a removal is refused, never landed; acts that create the membership themselves, and operator passes, use `k.locked`. On Postgres the lock is the transaction. Events go through `k.append` / `k.appendNext`, which hold frames until the commit returns, so a subscriber never sees an uncommitted fact or a rolled-back phantom.
- **A chart change is the one write that spans spaces (2026-12-01).** It runs in `k.lockedChart`: one transaction under the org's chart lock, so chart changes run one at a time. Inside it reads, then locks every space it will write to, then reads again, and only then writes; `lockedAs`'s checks (membership, an archived space) are made by hand for each space it changes. A space the batch makes is not locked: nothing else can write to it yet. Never write before `lockSpaces`: a writer inside one space's lock would then wait on a row this transaction holds while it waits on that space. Nothing else takes two space locks. The suite's in-process Postgres has one connection and cannot show a lock-ordering mistake: after changing this path, run `packages/server/scripts/chart-stress.mjs` against a dev Harbor on real Postgres.
- **The log is append-only, with two named exceptions.** Message deletion and message editing redact the stored event, because replay must never resurrect the text. Nothing else edits a stored event.
- **Migrations are append-only.** One concern per entry, never edit an applied one, arbitrary SQL is fine from 002. Generated columns belong to Postgres; code never writes them.
- **One store driver.** Tests and `pnpm dev` run the production SQL on PGlite. Do not add an in-memory store.
- **Parity.** Every member operation exists on both the render face and the agent face; `reason` is required on the agent face's file operations. `mcp-parity.test.ts` is where a new tool proves itself. The one exception is secrets (2026-09-29): a secret never passes through a tool, so agent keys are managed, and a message's secrets handed over and read (2026-11-04), on the render face only. A person's own decisions are not tools either: deciding an approval, and applying or dismissing a change to the org chart (2026-12-01), which an agent proposes instead. Nor is opening a space's browser (`openConnectionBrowser`, 2026-12-07): its live view drives the logged-in browser with no card.
- **Attribution is universal.** Every act is a member's, built by `k.attributionOf(ctx, input)`; `actingMode` records how, never who else. Author-only checks compare member ids, not modes: a member's agent counts as the member.
- **Org-scoped everything.** Member ids are org-scoped and every member-keyed table carries `org_id`; space ids are global ULIDs, so space-keyed tables need no org column and each runtime has its own hub.
- **Every space-keyed table cascades from its space (2026-10-13, migration 039, spec §6).** A new table with a `space_id` gets `foreign key (space_id) references spaces(id) on delete cascade` in the migration that creates it; `space-cascade.test.ts` fails otherwise, because deleting a space is one statement and a table without the cascade would keep rows for a space that no longer exists.
- **Bytes-derived facts are the org's.** Mime, image dimensions, hashes — computed from the bytes at upload; a client's claim is a fallback, never a fact.
- **Conflicts are outcomes, errors are failures.** A stale base returns `conflict` with everything needed to retry; `HarborError` carries a contract `ErrorCode`.

## Adding a capability — the slice

Every feature cuts the same places, in this order. The DM feature (PR #984) is a complete worked example in `git log`.

1. **Protocol.** Types in `core.ts`; the route in `api.ts` (`routes.<name>` with params, query, request, response); the event in `events.ts` if it is a space fact; the tool in `mcp.ts`; a fixture under `fixtures/merge/` if merge behavior changes.
2. **Migration.** Append to `migrations.ts` as `0NN-<concern>`.
3. **Store.** The method on `store.ts`, its SQL in `pg-store.ts`.
4. **Policy.** If there is a who-may rule, a decision in `policy.ts` and a case in `policy.test.ts`.
5. **Core.** The method in the right aggregate under `core/`, in the shape below.
6. **Facade.** One delegate in `service.ts`.
7. **Faces.** The route in `http.ts` (`parseWith` for params and query, `body` for JSON, `reply` validates the response against the contract before it leaves); the case in `mcp.ts`'s `dispatch`.
8. **Tests.** A file under `test/` over `startTestHarbor`, speaking the wire through both faces where the operation has both.
9. **CONTRACT.md.** A dated bullet in the settled-semantics section saying what the wire means. `docs.test.ts` fails if a route or tool goes unmentioned.
10. **SPEC.md.** Only if a product rule changed: amend the section, dated.

The write-path shape every core method follows:

```ts
async renameSpace(ctx: ActorCtx, spaceId: string, input: RenameSpaceInput): Promise<Space> {
  const space = await this.k.requireMember(ctx, spaceId);   // gate: load the facts, policy decides
  enforce(canRenameSpace(space));                            // the rule, from policy.ts
  this.k.guardWrite();                                       // the org may be read-only
  const by = this.k.attributionOf(ctx, input);               // who, and how
  return this.k.lockedAs(ctx, spaceId, async () => {        // the space lock — the transaction; access re-verified inside
    const current = (await this.k.store.getSpace(spaceId)) ?? space;   // re-read inside it
    if (current.name === input.name) return current;         // idempotent no-op: no write, no event
    const updated: Space = { ...current, name: input.name };
    await this.k.store.putSpace(updated);
    await this.k.appendNext(spaceId, this.k.now(), { type: 'space_renamed', space: updated, by });
    return updated;                                          // frames leave the hub after the commit
  });
}
```

Preconditions about the object's state — a tombstone, a closed poll, a stale base, an occupied path — stay in the method. Rules about the actor or the space's kind go to `policy.ts`.

## Style

- Comments say **why**, with the date and the decision they implement — `(spec §4, amended 2026-08-19)`, `(PR #944)`. The code says what.
- The domain's names: member, space, asset, change-set, topic, stream, thread, root, offset. `Topic` on the wire, "Discussion" in the UI.
- Wire-visible behavior gets a test that speaks the wire, not a test of internals. Idempotent no-ops are tested as no-ops: no write, no event.
- Nothing speculative: no seat reserved for a rule that has no route yet.

## Run and test

```sh
cd apps/harbor
pnpm install
pnpm -r typecheck && pnpm -r test          # every test on in-process Postgres, about ten seconds
cd packages/server && pnpm dev             # one seeded org on :4272 — PGlite in memory, restart = clean slate
DATABASE_URL=postgres://… pnpm dev         # the same on durable Postgres
```

Dev auth is `Authorization: Bearer dev-<memberId>` (first sight creates the member; never expose it). `AUTH_ISSUER` switches to real OIDC; `AUTH_PUBLISHABLE_KEY` mounts the login page. After changing protocol or server code, restart `pnpm dev`: tsx loads source at start, and a stale server silently rejects new frame fields.

## Auth, as built

Harbor is only ever a **resource server**. A driver turns a bearer into an identity (`dev`, or `oidc`: pinned issuer, RFC 8414 discovery, JWKS-verified JWTs) and the org's identity table turns `(iss, sub)` into a member — never auto-created; a valid token with no mapping is `not_a_member`, and the invite-bind ceremony (`bindInvite`) is the one route that accepts it. The org serves RFC 9728 resource metadata and its 401s point at it, so MCP clients find the OAuth dance mechanically. A browser (the Spaces web app) presents the same token as Harbor's session cookie, which `POST /v1/session` sets. The cookie counts only from a listed origin, and a header always wins over it (`session.ts`; CONTRACT.md). The login page (`consent.ts`) is static HTML that drives the authorization server's consent state machine in the browser; Harbor never sees a credential.

Verified against Supabase Auth (2026-08-18/19), the flagship AS: tokens on a shared realm are realm-generic (`aud: "authenticated"`), so **membership is the authorization boundary**, not the audience; the consent flow is claim-then-approve (`GET /oauth/authorizations/{id}` before the `POST`); with DCR off the `registration_endpoint` disappears from discovery, so clients detect the policy mechanically; refresh tokens rotate on use; the OAuth server ships in GoTrue itself, so self-hosting needs no Supabase fleet.

## Ship

- `HARBOR_MODE=deployment` with `DATABASE_URL`, `APEX_DOMAIN`, `AUTH_ISSUER`; optional `AUTH_PUBLISHABLE_KEY`, `HARBOR_WEB_ORIGINS` (the browser origins allowed cross-origin; dev defaults to the web app's `http://localhost:5174`), `HARBOR_WEB_APP_URL` (the web app an org link opened in a browser offers beside the desktop app; the same dev default), `BLOBS_S3_*` or `BLOBS_DIR`, `HARBOR_MAX_BLOB_BYTES`, `DATABASE_POOL_MAX`, `HARBOR_INTERNAL_KEY`, `HARBOR_INTEGRATION_KEY` (sealing platform agents' keys; without it Replicas, Agent37, Conductor, PostHog, Cal.com and Attio agents can't be added), `HARBOR_JEV_OPENROUTER_KEY` (OpenRouter access for the space graph classifier), `HARBOR_MARITIME_API_KEY` (Rowboat's Maritime key, deploy, secrets and manage scopes, which managed agents are created with; without it the app offers none) `HARBOR_MARITIME_LLM_CAP_CENTS` (the trial: the monthly AI spend a new managed agent may draw from Rowboat's Maritime credits until its owner adds a key, or thirty days pass) `HARBOR_MARITIME_IDLE_SECONDS` (how long a managed VM stays awake after its last activity; unset = Maritime's default), and `HARBOR_BILLING_URL` with `HARBOR_BILLING_KEY` (2026-11-04: rowboatx-backend's origin and its internal key; with both, managed agents bill to their owners' Rowboat accounts and there is no trial; optional `HARBOR_BILLING_ISSUER`, the issuer whose subjects are Rowboat accounts, and `HARBOR_BILLING_UPGRADE_URL`, else the backend's own app address); the same two variables give space connections their control plane, 2026-11-28, with `HARBOR_INTEGRATION_KEY` to seal each connection's gateway key; and each space's own agent its model, 2026-12-02, or without billing `HARBOR_SPACE_AGENT_MODEL_URL` and `HARBOR_SPACE_AGENT_MODEL_KEY`, an OpenAI-format endpoint the deployment pays for, with `HARBOR_SPACE_AGENT_MODEL` naming its model). The `Dockerfile` header lists them. Migrations self-apply at boot under an advisory lock; orgs are created on the apex face.
- **Server before app.** A breaking wire change deploys the server first and the app build the same day; an additive change needs no coupling. Say which in the PR.
- **One instance.** Autoscaling stays off until everything in [SPEC.md §4 *Running more than one instance*](SPEC.md#running-more-than-one-instance--deferred-added-2026-09-30) is addressed: the hub's shared bus, and the lease for connectors Harbor runs. `GET /internal/stats` with the operator key shows what the instance carries — connections, subscriptions, frames per minute by kind, deliveries — the numbers that say when one stops being enough; the same line lands in the log once a minute whether or not the key is set. When a second instance comes, the counters feed an OpenTelemetry push and the hub gets its bus in the same change.
- The S3 blob driver's conformance suite runs when `HARBOR_TEST_S3_BUCKET` is set; the disk driver's always.

### Restoring hosted orgs after migration 067

Migration 067 runs after 066 and puts flat data in `org-default`. A self-hosted deployment can keep that org. Rowboat restores its November 9 org boundaries with `packages/server/scripts/split-orgs.ts`. The blob store stays flat.

Use PostgreSQL 18 tools. Restore the November 9 directory-format dump into a new scratch database, rename its schema, then copy just that schema into the rehearsal database. Use an empty rehearsal database for each run. Keep Harbor stopped during the split and keep the source dumps for a rollback.

```sh
pg_restore --exit-on-error --no-owner --no-acl -d "$SCRATCH_URL" "$NOV9_DUMP"
psql -X -v ON_ERROR_STOP=1 "$SCRATCH_URL" -c 'alter schema public rename to nov9'
pg_dump --no-owner --no-acl --schema=nov9 --format=custom "$SCRATCH_URL" > nov9-schema.dump
pg_restore --exit-on-error --no-owner --no-acl -d "$REHEARSAL_URL" "$FRESH_DUMP"
pg_restore --exit-on-error --no-owner --no-acl -d "$REHEARSAL_URL" nov9-schema.dump
cd packages/server
DATABASE_URL="$REHEARSAL_URL" pnpm exec tsx -e 'import { postgresDb } from "./src/sql"; import { migrate } from "./src/migrations"; const db = postgresDb(process.env.DATABASE_URL!); migrate(db).finally(() => db.close())'
DATABASE_URL="$REHEARSAL_URL" pnpm exec tsx scripts/split-orgs.ts
```

Set `APEX_DOMAIN` and `AUTH_ISSUER` before running 067. The split restores org domains from the snapshot, repairs member references and prints a report after commit. A completed database returns `alreadyComplete` on retry. Check the report and open the Rowboat org before repeating with a fresh restore. For release, verify wildcard DNS and the Render certificate, stop writers, take a fresh backup, then run the same migration and split against the release database. Deploy Harbor before clients.

## Before you open a PR

1. Did a **product rule** change? → amend the SPEC.md section, dated.
2. Did the **wire** change? → the protocol package and a dated CONTRACT.md bullet.
3. Did the **structure** change — a module, an invariant, the slice? → this file.

Availability (2026-11-05): `core/human-presence.ts` owns per-socket human activity leases and `member_presence`; `core/agent-presence.ts` owns agent connection presence only. `protocol/availability.ts` validates preferences and evaluates schedule/status expiry identically in the notification decision and renderer. `Spaces.updateProfile` patches the member's JSON preferences atomically via `Store.patchAvailability`; ordinary profile/avatar writes leave them alone. `notify.ts` excludes paused recipients before either delivery channel, and skips push for a member `HumanPresence.active` reports active on any connection (2026-12-07).
