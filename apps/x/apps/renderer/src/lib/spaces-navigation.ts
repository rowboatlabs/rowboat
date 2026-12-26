import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { readRailSelection, type RailSelection } from '@/lib/spaces-selection'
import { lastVisitedSpaceId } from '@/lib/spaces-visits'

export const LAST_SPACE_STORAGE_KEY = 'x:last-space'

/**
 * Where Spaces was left. The space is only half of it: an open discussion, a
 * file, a board — or the org's Activity surface instead of a space — is part
 * of the location too, so re-entering the section restores the whole thing
 * rather than dropping the reader back on the stream.
 */
/**
 * The org-level surfaces that replace a space in the pane: Activity, Browse
 * spaces, Agents (2026-10-21, every agent in the org), Threads
 * (2026-11-05, every thread you are in, sessions among them), My tasks
 * (2026-12-01, "pods, org charts and tasks": the tasks that are yours to do
 * or to review, in every space), and the org chart (2026-12-01: the pods,
 * and the positions people and agents hold in them). `calendar`
 * (2026-12-19, "common cal and tasks": one calendar of every space you are
 * in) and `tasks` are tabs of the Activity page since then. `apps`
 * (2026-12-26, harbor spec §8 Server apps) is the server's own apps: the
 * list, and whichever one is open.
 */
export type OrgView = 'activity' | 'browse' | 'agents' | 'threads' | 'tasks' | 'calendar' | 'chart' | 'apps'

export function isOrgView(value: unknown): value is OrgView {
    return value === 'activity' || value === 'browse' || value === 'agents' || value === 'threads' || value === 'tasks' || value === 'calendar' || value === 'chart' || value === 'apps'
}

/**
 * The Activity page's tabs (2026-12-19, Arjun in rowboat, "common cal and
 * tasks": "to the common Activity in the side bar can you add a common
 * calendar and tasks view as well… tabs inside activity"): Messages, the
 * conversations you are in, then one calendar and one task list across every
 * space. Each is an org view of its own, so Back, a link and a restored
 * location land on the tab that was open.
 */
export type ActivitySection = 'activity' | 'calendar' | 'tasks'

/** The tab of the Activity page an org view shows, or null when it is another page. `threads` was the Threads page, now rows of Messages. */
export function activitySectionOf(view: OrgView | undefined): ActivitySection | null {
    if (view === 'activity' || view === 'threads') return 'activity'
    return view === 'calendar' || view === 'tasks' ? view : null
}

export type SpaceLocation = {
    orgId: string
    spaceId: string
    /** What was open inside the space (a discussion, a file, a board). */
    rail?: RailSelection
    /** An org-level surface instead of a space (spaceId is '' then). */
    view?: OrgView
}

/**
 * Where "open this server" lands: the channel or DM this install was last in
 * there, else its first shared space, its first DM when it has no channels, or
 * nothing at all on an empty server. One answer, so the switcher, the sidebar
 * and a restored location all enter a server the same way — and leaving a
 * server and coming back returns to the room, not to the default channel
 * (2026-09-23).
 */
export function serverLandingSpaceId(org: Pick<OrgWithSpaces, 'id' | 'spaces' | 'directs'>): string {
    const rooms = [...org.spaces, ...org.directs]
    return lastVisitedSpaceId(org.id, rooms.map((room) => room.id)) ?? rooms[0]?.id ?? ''
}

/** Restore the destination; the view resolves membership or open-space access asynchronously (spec §5, 2026-09-28). */
export function resolveSpacesLocation(orgs: OrgWithSpaces[], previous: unknown): SpaceLocation | null {
    const saved = readLocation(previous)
    const previousOrg = saved ? orgs.find((org) => org.id === saved.orgId) : undefined
    // An org-level surface has no space to validate against — the server being
    // there is the whole of it.
    if (previousOrg && saved?.view) return { orgId: previousOrg.id, spaceId: '', view: saved.view }
    if (previousOrg && saved && saved.spaceId) {
        // A missing membership may mean an open preview, so preserve its content target.
        return { orgId: previousOrg.id, spaceId: saved.spaceId, ...(saved.rail ? { rail: saved.rail } : {}) }
    }
    // Landing on a different space than the saved one: its rail selection named
    // a discussion or a file in the space that is gone, so it stays behind.
    const org = previousOrg ?? orgs.find((org) => org.spaces.length > 0 || org.directs.length > 0) ?? orgs[0]
    return org ? { orgId: org.id, spaceId: serverLandingSpaceId(org) } : null
}

/**
 * Shape-check a remembered location. It arrives either as live app state or as
 * whatever JSON.parse handed back from storage, so every field is checked —
 * the rail included: a stored selection from before files were named by id
 * (a path-shaped file or board rail) comes back as the stream, not a crash.
 */
function readLocation(previous: unknown): SpaceLocation | null {
    if (!previous || typeof previous !== 'object') return null
    const { orgId, spaceId, rail, view } = previous as Partial<SpaceLocation>
    if (typeof orgId !== 'string' || typeof spaceId !== 'string') return null
    const checked = rail ? readRailSelection(rail) : undefined
    return { orgId, spaceId, ...(checked && checked.kind !== 'general' ? { rail: checked } : {}), ...(isOrgView(view) ? { view } : {}) }
}

/**
 * The last space opened, persisted by App. Carries the space (and Activity),
 * not the rail: a relaunch lands on the conversation, clean — the same call
 * the per-space column memory makes.
 */
export function readLastSpace(): unknown {
    try { return JSON.parse(localStorage.getItem(LAST_SPACE_STORAGE_KEY) ?? 'null') }
    catch { return null }
}

/**
 * The last space opened, shape-checked but not yet checked against the
 * servers: what the app opens on its first frame (2026-11-09), before the
 * org list has loaded. resolveSpacesLocation confirms it once it has.
 */
export function lastSpaceLocation(): SpaceLocation | null {
    return readLocation(readLastSpace())
}

/**
 * The org link landings (Harbor http.ts) hand a browser-opened link into the
 * app as rowboat://open?type=spaces&org=<address>&…, and into the web app as
 * its /open with the same query (2026-10-13): a space, a file in it, a
 * message in it (root or reply), a person, or an invite. What they name is
 * resolved before navigating (spaces-link-open.ts).
 */
export interface SpacesLinkTarget {
  orgAddress: string
  spaceId?: string
  assetId?: string
  messageId?: string
  memberId?: string
  /** An invite (the /join landing): the token, to be joined — not something to navigate to. */
  inviteToken?: string
}

export function parseSpacesLink(input: string): SpacesLinkTarget | null {
  // Some OS handlers normalise the authority form to rowboat://open/?… — the
  // same tolerance every other rowboat:// parser has.
  const m = /^rowboat:\/\/open\/?\?(.*)$/.exec(input)
  if (!m) return null
  const params = new URLSearchParams(m[1]!)
  const orgAddress = params.get('org') ?? params.get('server')
  if (params.get('type') !== 'spaces' || !orgAddress) return null
  const pick = (k: string) => params.get(k) || undefined
  const target: SpacesLinkTarget = { orgAddress }
  const spaceId = pick('spaceId'), assetId = pick('assetId'), messageId = pick('messageId'), memberId = pick('memberId')
  const inviteToken = pick('invite')
  if (spaceId) target.spaceId = spaceId
  if (assetId) target.assetId = assetId
  if (messageId) target.messageId = messageId
  if (memberId) target.memberId = memberId
  if (inviteToken) target.inviteToken = inviteToken
  return target
}
