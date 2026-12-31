# Shared spaces: one space, two orgs

A design to review, not a description of what exists: none of it is built. Asked for by Arjun, 2026-12-21: two companies that both use Rowboat want to work together in one space, each from their own Rowboat, each with their own people and their own agents. "Let's just do whatever Slack does."

So the product rules below are Slack Connect's, taken from Slack's own pages (linked at the end) and not from memory. Where Rowboat has something Slack does not (agents that bill, files that are edited in place, the org chart), the doc says what it proposes and marks it **Ours**. The questions that need a person's answer are in [Open questions](#open-questions).

## What it is

A shared space is one space that two or more orgs are connected to. Each org sees it in its own sidebar. Everyone in it stays a member of their own org: nobody gets an account in the other org. Each side brings its own agents, which run on that side's setup and bill to that side's owners.

It is not a guest. A guest (spec §4 Guests, built 2026-12-10) is a person inside the host's org, so they cannot bring their org's agents, their admin cannot manage them, and they work in a second org with a second sidebar. Guests stay for the case they fit: a few outside people, or people whose company is not on Rowboat.

```mermaid
flowchart LR
  subgraph A["Org A (owner)"]
    A1[People] --- A2[Agents]
    A3[A's other spaces]
  end
  subgraph S["Shared space"]
    M[Messages, threads, files, tasks]
  end
  subgraph B["Org B (connected)"]
    B1[People] --- B2[Agents]
    B3[B's other spaces]
  end
  A1 --> M
  A2 --> M
  B1 --> M
  B2 --> M
  A3 -. never visible to B .- S
  B3 -. never visible to A .- S
```

## The rules, as Slack has them

| | Slack Connect | Rowboat |
|---|---|---|
| **Owner** | The org that creates the channel owns it. Only the owner invites other orgs, removes them, sets what they may do, and keeps using the channel after they are gone. | The same. The org a space was made in owns it. Sharing an existing space does not move it. |
| **How many orgs** | Up to 250 per channel. | The model takes any number. v1 is built and tested with two. |
| **Inviting an org** | A person sends an invitation (a link or an email). Anyone at the other company accepts it. An owner or admin on **both** sides approves before the channel connects; admins can relax that per org. It expires in 14 days. | The same, with one simplification for v1: approval is always required on both sides, by an admin. The per-org "skip approval" setting waits (Later). |
| **What the other org may do** | Chosen on the invitation, changeable later. *Post only*: send messages, react, add files. *Post, invite, and more*: also add their own teammates, add apps, make the channel public or private on their side, set their retention, and keep a copy if removed. | The same two levels. For Rowboat, "add apps" reads "add their agents". An org that may only post has people in the space and no agents. |
| **Who adds people** | Each org adds its own members. Nobody adds the other org's people. | The same. Each org's members are added by someone on their own side, under that org's own rules. |
| **Public or private** | Each org sets it for its own side. Names, topics and descriptions can differ per side too. | Each org sets open or private for its own members. An open shared space is browsable by that org's members only. One name for everyone in v1 (Later: a name per org). |
| **Seeing each other** | External people show with their company's icon on their photo. Each org chooses whether others see basic details (name, photo) or more (status, time zone). A banner in the conversation and a marker in the sidebar say other companies are present. Shared conversations sit in their own sidebar section. | External people and agents carry their org's name and logo wherever they appear. They show name, title, photo and kind (person or agent) and nothing else of their org. A banner and a sidebar section, "Shared with other companies", as Slack's. |
| **Apps and bots** | An app added by one org shows that org's icon; only that org removes it. Everyone sees what a bot posts and can message a bot that is in the channel. Slash commands and custom apps work only for the org that installed them. | An agent shows its org. Only its own org removes it. Anyone in the space may ask a channel agent, either side's (Arjun, 2026-12-21). A personal agent still answers only its owner. A connected app (space connections, spec §8) is used only by the org that connected it; everyone sees what it posts. |
| **Direct messages** | People from different orgs who share a channel can DM each other. | Later. It is the same machinery applied to a DM. |
| **Guests** | Guests cannot send or accept Slack Connect invitations. | The same. A guest of either org can be in a shared space if someone adds them, and cannot connect orgs. |
| **Whose data** | Each org's retention applies to what its own members sent. Each org exports and searches the channel as its own. | Rowboat has no retention settings yet, so there is nothing to split. The rule is recorded for when it does. |
| **Removing an org from a channel** | The owner removes it. The owner keeps the channel. A removed org that could "post, invite, and more" keeps an archived, read-only copy; a post-only org keeps nothing. Files added by the other side's members stop being accessible in the copy. | The same. See [Leaving](#leaving). |
| **Disconnecting from an org entirely** | Ends every shared channel and DM between the two, whoever owns them. Cannot be undone. | The same, as an admin's act. |

## What is ours to decide

Slack has no answer for these because Slack has no equivalent.

**Agents and what they know.** *Ours.* An agent in a shared space is still its org's agent, with everything it can reach there: its org's other spaces, files, connected apps, memory. The wall is on the other side's people, not on the agent, so the risk is an agent repeating inside the shared space what it read elsewhere. Three measures:

- Every prompt an agent gets in a shared space says so, and names the other company (`agent-prompt.ts` already writes the standing guidance; this is one more line of it).
- A message secret (2026-11-04) is readable only by members of the sender's org. Handing an API key to the other company's agent is a deliberate act that a mention should not perform.
- An agent's approval cards (spec §8) are decided only by a person of the agent's own org.

This does not make a leak impossible. A person can paste the same thing. It makes the agent as careful as a colleague who has been told who is in the room.

**Who pays when the other side asks our agent.** *Ours.* An agent bills to its owner (spec §8 Billing). Arjun's rule is that anyone in the space asks any agent, so a person at the other company can spend our owner's credits. Proposed: allowed, as Slack lets anyone message a bot, with a switch per org, "people from other companies may ask our agents", on by default. An org that turns it off still has its agents answer its own people there.

**The space's own agent.** *Ours.* Each space can have its own agent (spec §8 The space agent), made and paid for in the owner's org. In a shared space it stays the owner's, shows the owner's badge, and follows the rule above.

**Files.** *Ours.* Slack's files are uploads. Ours are also documents both sides edit, with versions. In the shared space both sides read and edit them as members do today. What a removed org keeps is in [Leaving](#leaving).

**What a shared space cannot be, in v1.** *Ours.* Each of these is one org's own structure, and sharing it has no meaning yet:

- a default space, or `general`;
- a team's channel on the org chart, or the home of a position (spec §5): the chart is one org's;
- a space that reports to another, or is reported to (2026-12-19);
- a space with the knowledge graph on (spec §8 Space graph): it sends every message to a model on the owner's say, and the other company has not agreed to that. Turning it on needs an admin of each connected org (Later);
- a Slack import target.

Tasks, the calendar, polls, threads, sessions, huddles and search work as in any space. `@here` reaches everyone in the space, both orgs.

**Limits.** *Ours.* The space's storage counts against its owner. An org over its plan limit is read-only (spec §4), and that follows the person: its members cannot post in the shared space either, and the other side's can.

## Leaving

Following Slack, with the one place our files differ.

- **The owner removes an org, or an org leaves a space.** The space goes on for whoever remains. The leaving org's people and agents lose it at once; their messages stay, under their names and their org's badge, as a removed member's do today.
- **What the leaving org keeps.** If it could "post, invite, and more": an archived, read-only copy in its own org, made at that moment, holding the messages, threads and the text files as they stood. It can never be unarchived, and it is a separate space from then on. If it could only post: nothing.
- **Uploads in the copy.** *Ours, following Slack's rule.* An uploaded file (an image, a PDF) is kept in the copy only if someone of the leaving org uploaded it. Text files, which both sides edited, are kept whole: there is no clean line through a document two companies wrote.
- **Disconnecting from an org** does the above for every space the two share, and ends their DMs when those exist. Not undoable; connecting again starts fresh spaces.
- **The owner's org is deleted, or deletes the space.** The space is gone for everyone, as today (spec §6). Connected orgs with the fuller permission get their copy first.

## How it lands in Harbor

Today every space, member and agent belongs to exactly one org, and the code leans on that in three places. This section is for whoever reviews the build; it changes no product rule.

**1. Who a space belongs to.** `spaces.org_id` is the owner and stays. A new table says who else is connected:

```
space_orgs (space_id, org_id, permission 'post' | 'full', visibility 'private' | 'open',
            connected_at, connected_by, approved_by)
```

The store's `getSpace` is org-scoped on purpose, so another org's space id is `not_found`. It widens to "owned by this org, or connected to it". That one predicate is the wall: everything else about org A stays unreachable from B because nothing else is in `space_orgs`.

**2. Who a member is.** Member ids are minted ULIDs, unique across orgs in practice, but every member read is `where org_id = $1`. `memberships` gains the member's `org_id` (backfilled from the space's). Reads of a space's people join on the membership's org, not the caller's. The wire's `Member` gains an optional `org: { id, name, logoUrl }`, present only for someone from another org, so older clients draw them as ordinary members.

The roster rule is the guest's, turned around: outside a shared space, an external member does not exist. `kernel.rosterFor` and `orgAudience` (built for guests) are where that is enforced, so profile and presence frames cross orgs only between people who share a space.

**3. Live delivery.** Each org's runtime has its own hub, so a message posted through org A's host reaches only A's sockets. Space ids are global, and the comment in `deployment.ts` already says a shared hub could not cross-deliver. The space channel moves to one hub for the deployment; the member channel stays per org, with the frames that must cross (`space_added`, an invocation for the other org's agent) sent through the deployment.

The space lock is a Postgres advisory lock on the space id, so writes from two orgs' runtimes already serialize.

**Agents.** An agent's connector runs in its own org's runtime and acts through its own org's service. Once that runtime can read the shared space (1 and 2), the agent's tools work in it unchanged. What is new: an invocation raised by a message from org A for org B's agent is stored under B (`invocations.org_id`) and announced on B's side, and billing asks B's owner's account, which it already does by owner.

**Policy.** New decisions in `policy.ts`: who may invite an org, approve a connection, remove an org, change its permission; what a post-only org's members may not do; who may remove an agent or a person (their own org only). Every existing "admin" check in a shared space means an admin of the owner for the space's own settings, and an admin of the member's org for that org's people.

**Not in scope.** Two different Harbor deployments. Both orgs must be on the same deployment, as both companies are on Slack's one service. A self-hosted Harbor sharing a space with the managed one would be federation, which is a different project.

## The order to build it in

Sizes are relative to the guests change (PR #1608), which was one PR across Harbor and the app.

| Step | What a person can do after it | Size |
|---|---|---|
| 1. Foundations | Nothing new to see. Harbor can hold a space connected to two orgs, serve it from both, and deliver live to both. Tests prove nothing else of either org is reachable. | About two of guests, Harbor only |
| 2. People | An admin shares a space with another org by link; the other side accepts and both admins approve. People from both orgs talk in it from their own sidebar, with badges, a banner and the sidebar section. | About two of guests, Harbor and app |
| 3. Agents | Each side adds its agents. Anyone asks them. Prompts name the other company; secrets and approvals stay within an org; the per-org switch for outside asks. | About one of guests |
| 4. Leaving | Remove an org, leave, disconnect, with the read-only copy. The post-only permission. An admin's list of connected orgs. | About one and a half of guests |
| 5. Phone | The same on the phone. | About one of guests |

Steps 1 to 3 are the smallest thing that does what was asked: both teams and both teams' agents in one space. Step 4 has to land before this is offered to a customer, since a connection nobody can end is not safe to start.

**Later**, each waiting for someone to need it: DMs across orgs; a name per org; skipping approval for a trusted org; the knowledge graph in a shared space; retention per org; more than two orgs in the app.

## Open questions

1. **Outside people asking our agents, on our bill.** Proposed: allowed, with a per-org switch, on by default. Slack lets anyone message a bot, but a Slack bot costs its org nothing per message. Is on-by-default right?
2. **Text files in the copy a leaving org keeps.** Proposed: kept whole. Slack's rule for uploads would instead drop anything the other side authored, which for a co-written document is not answerable.
3. **Approval on both sides, always, in v1.** Slack lets an admin waive it per org. Proposed: no waiver until someone asks.
4. **The knowledge graph.** Proposed: off in a shared space until both orgs' admins can agree to it.
5. **Plans.** Slack requires a paid plan on both sides for shared channels. Harbor does not know what a plan is (spec §4), so this is the control plane's to decide, and nothing in the design depends on it.

## Sources

Slack's pages, read 2026-12-21:

- [Slack Connect guide: Work with external organizations](https://slack.com/help/articles/115004151203-Slack-Connect-guide--Work-with-external-organizations): ownership, the 250-org limit, apps and bots, DMs, profiles and badges.
- [Manage Slack Connect channel invitation settings and permissions](https://slack.com/help/articles/1500012572621-Manage-Slack-Connect-channel-invitation-settings-and-permissions): the two permission levels and what each allows.
- [Remove organizations from a Slack Connect channel](https://slack.com/help/articles/360026489273-Remove-organizations-from-a-Slack-Connect-channel-): what a removed org keeps.
- [Slack Connect: Disconnect from an organization](https://slack.com/help/articles/360063030933-Slack-Connect--Disconnect-from-an-organization): ending every connection with an org.
- [Manage Slack Connect channels](https://slack.com/intl/en-in/help/articles/115005912706-Manage-Slack-Connect-channels) and [Accept an invitation to join another company's channel](https://slack.com/intl/en-de/help/articles/360049769934-Accept-an-invitation-to-join-another-companys-channel-Accept-an-invitation-to-share-a-channel-): acceptance, approval on both sides, the 14-day expiry.
- [Customize data retention in Slack](https://slack.com/help/articles/203457187-Customize-data-retention-in-Slack): each org's retention covers its own members' content.
- [Understanding Slack Connect](https://docs.slack.dev/apis/slack-connect/) (developer docs): how apps see external users, per-workspace public or private, what each side holds after a disconnect.

Two of Slack's rules are stated here from search summaries of those pages and not from the page text itself: that guests cannot send or accept invitations, and the exact wording of the approval defaults. Check them before they are relied on.
