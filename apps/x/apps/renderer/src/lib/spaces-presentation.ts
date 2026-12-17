import type { spaces } from '@x/shared'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'

// Pure presentation helpers for the Spaces surfaces (design: "App shell scope
// planning" artboard). Everything here is data → display data; no IPC, no React.

// ---------------------------------------------------------------------------
// Identity visuals — initials + a stable colour per member / org
// ---------------------------------------------------------------------------

/** "Ramnique Sharma" → "RS"; "arjun" → "AR"; "" → "?" */
export function initials(name: string): string {
    const words = name.trim().split(/[\s._-]+/).filter(Boolean)
    if (words.length === 0) return '?'
    if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase()
    return (words[0]![0]! + words[1]![0]!).toUpperCase()
}

/** Org monogram: "rowboat.team" → "RT", "Rowboat Labs (dev)" → "RL". */
export function orgMonogram(org: { name: string; address: string }): string {
    const fromAddress = org.address.replace(/^https?:\/\//, '').split(/[.:/]/).filter(Boolean)
    if (fromAddress.length >= 2 && !/^\d+$/.test(fromAddress[1]!)) {
        return (fromAddress[0]![0]! + fromAddress[1]![0]!).toUpperCase()
    }
    return initials(org.name.replace(/\(.*?\)/g, ''))
}

/** Tailwind classes for the avatar palette: the theme's identity hues, in order (styles/theme.css). */
const AVATAR_PALETTE = [
    'bg-identity-1 text-on-color',
    'bg-identity-2 text-on-color',
    'bg-identity-3 text-on-color',
    'bg-identity-4 text-on-color',
    'bg-identity-5 text-on-color',
    'bg-identity-6 text-on-color',
    'bg-identity-7 text-on-color',
    'bg-identity-8 text-on-color',
] as const

/** Which of the palette's colours is this member's; the huddle's orb shares it (lib/huddle-orb.ts). */
export function avatarIndex(id: string): number {
    let hash = 0
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0
    return Math.abs(hash) % AVATAR_PALETTE.length
}

export function avatarColorClass(id: string): string {
    return AVATAR_PALETTE[avatarIndex(id)]!
}

// ---------------------------------------------------------------------------
// Attribution — person first, acting mode as a suffix (brief principle 2)
// ---------------------------------------------------------------------------

export type Attribution = spaces.ChangeSet['attribution']

export function attributionLabel(a: Attribution, members: Map<string, string>): string {
    const name = members.get(a.memberId) ?? a.memberId
    if (a.actingMode === 'direct') return name
    const agent = a.agentName ?? 'agent'
    return a.actingMode === 'scheduled' ? `${name} (via ${agent}, scheduled)` : `${name} (via ${agent})`
}

// ---------------------------------------------------------------------------
// Time — the feed shows clock time for today, "Yesterday 17:20", else "Aug 12"
// ---------------------------------------------------------------------------

// toLocale*String builds a fresh Intl.DateTimeFormat on every call — the
// single hottest thing in a feed render (every row, every commit). Build the
// two formats once; cache results per (timestamp, current day) since the
// label only changes when the calendar day rolls over.
const CLOCK_FORMAT = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
const DAY_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const feedTimeCache = new Map<string, string>()

/** The clock alone, for rows whose day is drawn above them (inline cards, 2026-12-05). */
export function formatClock(iso: string): string {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? '' : CLOCK_FORMAT.format(date)
}

export function formatFeedTime(iso: string, now: Date = new Date()): string {
    const nowDay = now.toDateString()
    const cacheKey = `${iso}|${nowDay}`
    const hit = feedTimeCache.get(cacheKey)
    if (hit !== undefined) return hit
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    const clock = CLOCK_FORMAT.format(date)
    let label: string
    if (date.toDateString() === nowDay) {
        label = clock
    } else {
        const yesterday = new Date(now)
        yesterday.setDate(now.getDate() - 1)
        if (date.toDateString() === yesterday.toDateString()) {
            label = `Yesterday ${clock}`
        } else {
            const day = DAY_FORMAT.format(date)
            label = date.getFullYear() === now.getFullYear() ? day : `${day}, ${date.getFullYear()}`
        }
    }
    if (feedTimeCache.size > 4096) feedTimeCache.clear()
    feedTimeCache.set(cacheKey, label)
    return label
}

/** The hover tooltip behind a compact feed time: the full date and clock. */
const FULL_TIME_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' })
const fullTimeCache = new Map<string, string>()

export function formatFullTimestamp(iso: string): string {
    const hit = fullTimeCache.get(iso)
    if (hit !== undefined) return hit
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    const label = FULL_TIME_FORMAT.format(date)
    if (fullTimeCache.size > 4096) fullTimeCache.clear()
    fullTimeCache.set(iso, label)
    return label
}

// ---------------------------------------------------------------------------
// File tree — flat asset paths → nested folders, files first-level sorted
// ---------------------------------------------------------------------------

export interface FileTreeNode {
    name: string
    path: string
    kind: 'file' | 'dir'
    children: FileTreeNode[]
    entry?: spaces.SpacesAssetEntry
}

/** A path's folders, outermost first: "a/b/c.md" → ["a", "a/b"]. */
export function ancestorsOf(path: string | undefined): string[] {
    if (!path) return []
    const parts = path.split('/').slice(0, -1)
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** Every folder in the tree folded, except the ones that lead to `path`. */
export function collapsedExcept(tree: readonly FileTreeNode[], path: string | undefined): Set<string> {
    const keep = new Set(ancestorsOf(path))
    const out = new Set<string>()
    const walk = (nodes: readonly FileTreeNode[]) => {
        for (const node of nodes) {
            if (node.kind !== 'dir') continue
            if (!keep.has(node.path)) out.add(node.path)
            walk(node.children)
        }
    }
    walk(tree)
    return out
}

export function buildFileTree(entries: spaces.SpacesAssetEntry[], draftFolders: readonly string[] = []): FileTreeNode[] {
    const root: FileTreeNode = { name: '', path: '', kind: 'dir', children: [] }
    const addPath = (fullPath: string, entry?: spaces.SpacesAssetEntry) => {
        const parts = fullPath.split('/').filter(Boolean)
        let cursor = root
        parts.forEach((part, i) => {
            const isLeaf = entry !== undefined && i === parts.length - 1
            const path = parts.slice(0, i + 1).join('/')
            let node = cursor.children.find((c) => c.name === part && c.kind === (isLeaf ? 'file' : 'dir'))
            if (!node) {
                node = { name: part, path, kind: isLeaf ? 'file' : 'dir', children: [] }
                if (isLeaf) node.entry = entry
                cursor.children.push(node)
            }
            cursor = node
        })
    }
    for (const entry of entries) addPath(entry.path, entry)
    // Draft folders: local-only empty folders (folders are key prefixes, so a
    // folder with no files exists only in the creator's view until one lands).
    for (const folder of draftFolders) addPath(folder)
    const sort = (nodes: FileTreeNode[]): FileTreeNode[] => {
        nodes.sort((a, b) => {
            // README first, then files, then folders — each alphabetical.
            const aReadme = a.kind === 'file' && /^readme\.md$/i.test(a.name)
            const bReadme = b.kind === 'file' && /^readme\.md$/i.test(b.name)
            if (aReadme !== bReadme) return aReadme ? -1 : 1
            if (a.kind !== b.kind) return a.kind === 'file' ? -1 : 1
            return a.name.localeCompare(b.name)
        })
        nodes.forEach((n) => sort(n.children))
        return nodes
    }
    return sort(root.children)
}

// ---------------------------------------------------------------------------
// Unread — the org-owned stream mark, an offset (spaces-read-state). A change
// is unread when it landed after the member's mark and the member didn't make
// it themselves (chat unread lives in spaces-read-state too).
// ---------------------------------------------------------------------------

export function isUnreadChange(cs: spaces.ChangeSet, readOffset: number, selfMemberId: string): boolean {
    if (cs.offset <= readOffset) return false
    return cs.attribution.memberId !== selfMemberId || cs.attribution.actingMode !== 'direct'
}

/** Short id for chips like "anchored to c4f9a1 · roadmap.md". */
export function shortId(id: string): string {
    return id.slice(-6).toLowerCase()
}

/**
 * Whether a history row can offer "restore this version": op change-sets
 * (move/delete/restore) carry no content of their own — they reuse the version
 * the file already had — and the head is already what the file says.
 */
export function isRestorableChangeSet(cs: spaces.ChangeSet, currentVersion: number): boolean {
    return !cs.op && cs.resultVersion < currentVersion
}

// ---------------------------------------------------------------------------
// Blobs — uploads referenced from markdown (contract decision 1, amended).
// The wire form is the link grammar's canonical https URL on the org address
// (stable for other clients and agents); display resolves it to the app://
// protocol main serves through the content-addressed cache.
// ---------------------------------------------------------------------------

export interface SpaceRefs {
    orgId: string
    /** host[:port] — the org address links are minted on. */
    orgAddress: string
    spaceId: string
    /** In a DM, the other member: a DM with an agent invokes it without a mention (Harbor spec §8, 2026-09-30). */
    directWith?: string
}

/**
 * The canonical wire link for a blob — what goes INTO a message body.
 * `name` and `w`/`h` are display-only hints (the filename, and the pixel
 * dimensions from BlobInfo so renderers reserve the exact box before the
 * image loads) — storage is content-addressed and ignores them.
 */
export function blobWireUrl(refs: SpaceRefs, hash: string, name?: string, dims?: { width: number; height: number }): string {
    // Hand-built query: names keep the established %20 form (URLSearchParams
    // would switch to '+', silently changing the wire bytes of blob links).
    const parts: string[] = []
    if (name) parts.push(`name=${encodeURIComponent(name)}`)
    if (dims) parts.push(`w=${dims.width}`, `h=${dims.height}`)
    const qs = parts.length > 0 ? `?${parts.join('&')}` : ''
    return `https://${refs.orgAddress}/s/${refs.spaceId}/b/${hash}${qs}`
}

/**
 * Where a blob's bytes load from. On the desktop that's main's protocol handler
 * over its blob cache (app://space-blob/…). In the web app (2026-10-12) it's
 * the org's own Harbor blob URL, authorized by the session cookie: a plain
 * <img> loads it and the browser caches it forever. fetch() reads go through
 * fetchBlob, which sends the cookie.
 */
const APP_BLOB_BASE = 'app://space-blob/'

/** The web app's org origins by org id, registered as orgs load (src/web/orgs.ts). */
const orgOrigins = new Map<string, string>()

export function registerOrgOrigin(orgId: string, origin: string): void {
    orgOrigins.set(orgId, origin.replace(/\/$/, ''))
}

/** The renderable form: app://space-blob/… on the desktop, the org's blob route on the web. */
export function blobAppUrl(refs: { orgId: string; spaceId: string }, hash: string, opts?: { thumb?: number; width?: number; height?: number }): string {
    const parts: string[] = []
    if (opts?.thumb) parts.push(`thumb=${opts.thumb}`)
    if (opts?.width && opts?.height) parts.push(`w=${opts.width}`, `h=${opts.height}`)
    const qs = parts.length > 0 ? `?${parts.join('&')}` : ''
    if (LOCAL_RUNTIME) return `${APP_BLOB_BASE}${encodeURIComponent(refs.orgId)}/${encodeURIComponent(refs.spaceId)}/${hash}${qs}`
    return `${orgOrigins.get(refs.orgId) ?? ''}/v1/spaces/${encodeURIComponent(refs.spaceId)}/blobs/${hash}${qs}`
}

/** Read a blob's bytes in the page; on the web, with the session cookie. */
export function fetchBlob(url: string, init?: RequestInit): Promise<Response> {
    return fetch(url, LOCAL_RUNTIME ? init : { ...init, credentials: 'include' })
}

/** The w/h display hints off a blob URL (wire or app form) — null unless both parse positive. */
export function imageDimsFromUrl(url: string): { width: number; height: number } | null {
    try {
        const u = new URL(url)
        const width = Number(u.searchParams.get('w'))
        const height = Number(u.searchParams.get('h'))
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null
        return { width, height }
    } catch {
        return null
    }
}

const APP_BLOB_URL_RE = /^app:\/\/space-blob\/([^/]+)\/([^/]+)\/([0-9a-f]{64})/
const WEB_BLOB_URL_RE = /^(https?:\/\/[^/]+)\/v1\/spaces\/([^/?#]+)\/blobs\/([0-9a-f]{64})/

/** Parse a blob URL (blobAppUrl's form) back into its parts (anchor-click interception). */
export function parseBlobAppUrl(url: string): { orgId: string; spaceId: string; hash: string } | null {
    if (LOCAL_RUNTIME) {
        const m = APP_BLOB_URL_RE.exec(url)
        return m ? { orgId: decodeURIComponent(m[1]!), spaceId: decodeURIComponent(m[2]!), hash: m[3]! } : null
    }
    const m = WEB_BLOB_URL_RE.exec(url)
    if (!m) return null
    for (const [orgId, origin] of orgOrigins) {
        if (origin === m[1]) return { orgId, spaceId: decodeURIComponent(m[2]!), hash: m[3]! }
    }
    return null
}

/** The desktop matches its scheme as it always has; the web, a blob route on a registered org. */
export const isBlobAppUrl = (url: string): boolean => (LOCAL_RUNTIME ? url.startsWith(APP_BLOB_BASE) : parseBlobAppUrl(url) !== null)

/**
 * Rewrite the server's blob links inside a markdown body to their app:// form so
 * plain <img>/<a> rendering just works. Any space on the server is matched — the
 * serving path re-checks membership; a link the viewer can't fetch 404s into
 * a broken image, never into leaked bytes. Code regions stay literal. Which
 * hosts are the server's — the org address, an old org host under it (before
 * 2026-11-09) and the deployment's apex (2026-11-09 to 2026-11-24, when the
 * one server lived there) — is the protocol's `onServer`; the org is this
 * space's, since the body is read inside it.
 */
export function rewriteBlobLinks(body: string, refs: SpaceRefs): string {
    const re = /https:\/\/([a-z0-9.-]+(?::\d+)?)\/s\/([0-9A-HJKMNP-TV-Z]{26})\/b\/([0-9a-f]{64})/gi
    const parts = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    return parts
        .map((part, i) => {
            if (i % 2 === 1) return part // a code region — cite, not render
            return part.replace(re, (m, host: string, spaceId: string, hash: string) =>
                onServer(host, refs.orgAddress) ? blobAppUrl({ orgId: refs.orgId, spaceId }, hash) : m,
            )
        })
        .join('')
}

export function isImageMime(mime: string | undefined): boolean {
    return !!mime && mime.startsWith('image/')
}

/** "1234567" → "1.2 MB" — file cards and upload chips. */
export function formatBytes(size: number): string {
    if (!Number.isFinite(size) || size < 0) return ''
    if (size < 1024) return `${size} B`
    const units = ['KB', 'MB', 'GB']
    let value = size
    let unit = 'B'
    for (const u of units) {
        if (value < 1024) break
        value /= 1024
        unit = u
    }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`
}

// The token → person faces live in @x/shared (the phone renders through the
// same code); re-exported to keep the renderer's import path.
export { decorateMentions, resolveMentions } from '@x/shared/dist/spaces.js'
import { mapMentionTokens, onServer, parseOrgUrl } from '@x/shared/dist/spaces.js'

/**
 * Mention tokens → app:// links the space anchor renders as chips (Streamdown's
 * URL hardening would strip a bare `#member:` fragment href). A space token
 * keeps its `#` sigil in the label. Code regions stay literal — the grammar's
 * walker skips them.
 */
export function rewriteMentionLinks(body: string): string {
    return mapMentionTokens(body, (ref) => {
        if (ref.kind === 'member') return `[@${ref.label}](${spaceMemberAppUrl(ref.id)})`
        if (ref.kind === 'space') return `[#${ref.label}](${spaceRefAppUrl(ref.id)})`
        return `[@${ref.kind}](${ref.kind === 'here' ? HERE_APP_URL : ROWBOAT_APP_URL})`
    })
}

export const HERE_APP_URL = 'app://space-mention/here'
export const ROWBOAT_APP_URL = 'app://space-mention/rowboat'

export function spaceMemberAppUrl(memberId: string): string {
    return `app://space-member/${encodeURIComponent(memberId)}`
}

/** The member id behind a rewritten mention link, or null for any other URL. */
export function parseSpaceMemberAppUrl(url: string): string | null {
    const m = /^app:\/\/space-member\/([^/?#]+)$/.exec(url)
    return m ? decodeURIComponent(m[1]!) : null
}

/** The render form of a space token: a chip that opens the space (on the org the body is read in). */
export function spaceRefAppUrl(spaceId: string): string {
    return `app://space-ref/${encodeURIComponent(spaceId)}`
}

/** The space id behind a rewritten space token, or null for any other URL. */
export function parseSpaceRefAppUrl(url: string): string | null {
    const m = /^app:\/\/space-ref\/([^/?#]+)$/.exec(url)
    return m ? decodeURIComponent(m[1]!) : null
}


/**
 * The contract's canonical link to a SPACE (https://<org>/s/<spaceId>, nothing
 * after) — what an agent or another client writes to point at a space; it
 * renders as the same chip a space token does. A file, message or blob link
 * under the space is not one.
 */
export function parseSpaceWireUrl(url: string): { orgAddress: string; spaceId: string } | null {
    const link = parseOrgUrl(url)
    return link?.kind === 'space' ? { orgAddress: link.orgAddress, spaceId: link.spaceId } : null
}

/** The contract's link to a PERSON (https://<org>/u/<memberId>) — renders as an @Name chip that opens the DM with them. */
export function parseMemberWireUrl(url: string): { orgAddress: string; memberId: string } | null {
    const link = parseOrgUrl(url)
    return link?.kind === 'member' ? { orgAddress: link.orgAddress, memberId: link.memberId } : null
}

/** The contract's link to a MESSAGE (https://<org>/s/<spaceId>/m/<messageId>) — "Copy link" writes it; a chip jumps to it. */
export function parseMessageWireUrl(url: string): { orgAddress: string; spaceId: string; messageId: string } | null {
    const link = parseOrgUrl(url)
    return link?.kind === 'message' ? { orgAddress: link.orgAddress, spaceId: link.spaceId, messageId: link.messageId } : null
}

// ---------------------------------------------------------------------------
// File links — plain relative markdown links resolve against the space's file
// tree (GitHub README semantics): in a file, against the file's own folder; in
// a message, against the space root. Leading "/" always means the root. The
// wire form is just standard markdown — nothing special for agents to learn.
// ---------------------------------------------------------------------------

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/**
 * A markdown href → the asset path it points at, or null when the link is not
 * ours (absolute URL, mailto:, in-page #anchor, or a ".." walk past the root).
 */
export function resolveSpaceLink(raw: string, baseDir: string): string | null {
    if (!raw || raw.startsWith('#') || raw.startsWith('//') || SCHEME_RE.test(raw)) return null
    let target = raw.split('#')[0]!.split('?')[0]!
    try {
        target = decodeURIComponent(target)
    } catch {
        // malformed escapes — treat the text literally
    }
    if (!target.replace(/\//g, '')) return null
    const segments = target.startsWith('/') ? [] : baseDir.split('/').filter(Boolean)
    for (const seg of target.split('/')) {
        if (!seg || seg === '.') continue
        if (seg === '..') {
            if (segments.length === 0) return null
            segments.pop()
            continue
        }
        segments.push(seg)
    }
    return segments.length > 0 ? segments.join('/') : null
}

/** An asset path → a markdown link target that survives spaces and parens. */
export function encodeSpaceLinkTarget(path: string): string {
    return path
        .split('/')
        .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (ch) => (ch === '(' ? '%28' : '%29')))
        .join('/')
}

// ---------------------------------------------------------------------------
// Asset links — the contract's canonical form names a file by its ID
// (https://<org>/s/<spaceId>/a/<assetId>, protocol ids.ts `assetUrl`): stable
// across renames, and the form the composer's @ file pick writes. Any space
// on any org parses; whether the reader can open it is decided at click time.
// ---------------------------------------------------------------------------

/** The canonical wire link for a space file — what goes INTO a message body. Mirrors protocol `assetUrl`. */
export function assetWireUrl(refs: { orgAddress: string; spaceId: string }, assetId: string): string {
    return `https://${refs.orgAddress}/s/${refs.spaceId}/a/${encodeURIComponent(assetId)}`
}

/** A canonical asset link → its org address, space and asset id (any space, any org); null for anything else. */
export function parseAssetWireUrl(url: string): { orgAddress: string; spaceId: string; assetId: string } | null {
    const link = parseOrgUrl(url)
    return link?.kind === 'asset' ? { orgAddress: link.orgAddress, spaceId: link.spaceId, assetId: link.assetId } : null
}

/**
 * The renderable form of a file link — a render-time-only internal URL (never
 * persisted), naming the file by id. Chat markdown goes through Streamdown,
 * whose harden pass strips relative hrefs (a bare `a/b.md` isn't parseable as
 * a URL) but passes custom protocols untouched — so links rewrite to this
 * before parsing, and the anchor component opens the id.
 */
export function spaceFileAppUrl(refs: { orgId: string; spaceId: string }, assetId: string): string {
    return `app://space-file/${encodeURIComponent(refs.orgId)}/${encodeURIComponent(refs.spaceId)}/${encodeURIComponent(assetId)}`
}

const SPACE_FILE_APP_URL_RE = /^app:\/\/space-file\/([^/]+)\/([^/]+)\/([^/?#]+)$/

export function parseSpaceFileAppUrl(url: string): { orgId: string; spaceId: string; assetId: string } | null {
    const m = SPACE_FILE_APP_URL_RE.exec(url)
    if (!m) return null
    try {
        return { orgId: decodeURIComponent(m[1]!), spaceId: decodeURIComponent(m[2]!), assetId: decodeURIComponent(m[3]!) }
    } catch {
        return null
    }
}

/**
 * A relative link that names no live file at rewrite time keeps its PATH in
 * this internal form: the anchor tries the listing once more when it renders
 * (the listing may have landed since) and otherwise shows a muted link —
 * still readable text, never a broken external link.
 */
export function spacePathAppUrl(refs: { orgId: string; spaceId: string }, path: string): string {
    return `app://space-path/${encodeURIComponent(refs.orgId)}/${encodeURIComponent(refs.spaceId)}/${encodeSpaceLinkTarget(path)}`
}

const SPACE_PATH_APP_URL_RE = /^app:\/\/space-path\/([^/]+)\/([^/]+)\/(.+)$/

export function parseSpacePathAppUrl(url: string): { orgId: string; spaceId: string; path: string } | null {
    const m = SPACE_PATH_APP_URL_RE.exec(url)
    if (!m) return null
    const path = resolveSpaceLink(`/${m[3]!}`, '')
    if (!path) return null
    return { orgId: decodeURIComponent(m[1]!), spaceId: decodeURIComponent(m[2]!), path }
}

/**
 * Rewrite relative markdown LINKS (not images) in a message body so they
 * survive Streamdown's URL hardening: a path the current listing knows
 * becomes app://space-file/…/<assetId>; one it does not keeps its path in
 * app://space-path form. Code regions are cites; absolute URLs (the canonical
 * https asset links among them) and in-page anchors stay literal.
 */
export function rewriteFileLinks(body: string, refs: { orgId: string; spaceId: string }, assetIdFor: (path: string) => string | null): string {
    const parts = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    return parts
        .map((part, i) => {
            if (i % 2 === 1) return part
            return part.replace(/(!?)\[([^\]]*)\]\(([^()\s]+)(\s+"[^"]*")?\)/g, (m, bang: string, text: string, target: string, title?: string) => {
                if (bang) return m
                const path = resolveSpaceLink(target, '')
                if (!path) return m
                const assetId = assetIdFor(path)
                return `[${text}](${assetId ? spaceFileAppUrl(refs, assetId) : spacePathAppUrl(refs, path)}${title ?? ''})`
            })
        })
        .join('')
}

/** A line that is nothing but image references (one or more, optional titles). */
const IMAGE_LINE_RE = /^\s*(?:!\[[^\]]*\]\([^()\s]+(?:\s+"[^"]*")?\)\s*)+$/

/**
 * Give image-only lines their own markdown paragraph. Messages written before
 * the composer separated attachments (and agent-written ones) join text and
 * images with plain newlines — one paragraph, so image tiles flow INLINE
 * beside the text. Inserting the blank lines at render time gives every
 * message the same layout: text above, a clean tile row below. Fenced code is
 * a cite and stays untouched; an image referenced mid-sentence is not an
 * image-only line and keeps its place.
 */
export function separateImageParagraphs(body: string): string {
    const lines = body.split('\n')
    const out: string[] = []
    let fence: string | null = null
    for (const line of lines) {
        const fenceMark = line.match(/^\s*(```+|~~~+)/)?.[1]
        if (fenceMark) {
            if (fence === null) fence = fenceMark[0]!
            else if (fenceMark[0] === fence) fence = null
            out.push(line)
            continue
        }
        const prev = out[out.length - 1]
        if (fence === null && prev !== undefined && prev.trim() !== '') {
            // A boundary between text and an image run (either direction) gets
            // a blank line; consecutive image lines stay one paragraph (the row).
            if (IMAGE_LINE_RE.test(line) !== IMAGE_LINE_RE.test(prev)) out.push('')
        }
        out.push(line)
    }
    return out.join('\n')
}

/** One `![alt](url)` embed lifted out of a body by splitImageEmbeds. */
export interface ImageEmbed {
    alt: string
    url: string
    /** The optional markdown title suffix (` "…"`), kept verbatim for reassembly. */
    title?: string
}

/**
 * Pull the image embeds out of a body for the inline editor: the text edits
 * bare in the textarea, the images ride below it as thumbnails (the Slack
 * model). Code regions are cites — an embed inside one stays literal text.
 * joinImageEmbeds reassembles the shape the composer sends: text, blank
 * line, one image per line.
 */
export function splitImageEmbeds(body: string): { text: string; images: ImageEmbed[] } {
    const images: ImageEmbed[] = []
    const out: string[] = []
    let fence: string | null = null
    for (const line of body.split('\n')) {
        const fenceMark = line.match(/^\s*(```+|~~~+)/)?.[1]
        if (fenceMark) {
            if (fence === null) fence = fenceMark[0]!
            else if (fenceMark[0] === fence) fence = null
            out.push(line)
            continue
        }
        if (fence !== null) {
            out.push(line)
            continue
        }
        // Inline code spans are cites too — split them out, lift embeds only
        // from the literal segments.
        const stripped = line
            .split(/(`[^`\n]*`)/g)
            .map((seg, i) => {
                if (i % 2 === 1) return seg
                return seg.replace(/!\[([^\]]*)\]\(([^()\s]+)(\s+"[^"]*")?\)/g, (_m, alt: string, url: string, title?: string) => {
                    images.push({ alt, url, ...(title ? { title } : {}) })
                    return ''
                })
            })
            .join('')
        // A line that was only embeds disappears with its newline — no phantom
        // paragraph break where the image sat. Anything else keeps its place.
        if (stripped.trim() === '' && line.trim() !== '') continue
        out.push(stripped.replace(/[^\S\n]+$/, ''))
    }
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), images }
}

export function joinImageEmbeds(text: string, images: ImageEmbed[]): string {
    const lines = images.map((i) => `![${i.alt}](${i.url}${i.title ?? ''})`)
    return [text.trim(), lines.join('\n')].filter(Boolean).join('\n\n')
}

/**
 * Rewrite relative image references in a markdown body to renderable URLs
 * (app://space-blob through srcFor). Only references that resolve to a real
 * image asset change; everything else — external URLs, text files, broken
 * paths — stays literal. Code regions are cites, never rewritten.
 */
export function rewriteRelativeImages(body: string, baseDir: string, srcFor: (path: string) => string | null): string {
    const parts = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    return parts
        .map((part, i) => {
            if (i % 2 === 1) return part
            return part.replace(/!\[([^\]]*)\]\(([^()\s]+)(\s+"[^"]*")?\)/g, (m, alt: string, target: string, title?: string) => {
                const path = resolveSpaceLink(target, baseDir)
                const src = path ? srcFor(path) : null
                return src ? `![${alt}](${src}${title ?? ''})` : m
            })
        })
        .join('')
}

// ---------------------------------------------------------------------------
// Tasks — the file view renders checkboxes live; a tap flips the Nth task
// line and proposes the edit. The index counts rendered task items in
// document order, so the scan must skip fenced code (not a task, not a node).
// ---------------------------------------------------------------------------

const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s)/

/** Flip the checkbox on the index-th task line (document order); null when out of range. */
export function toggleTaskAt(content: string, index: number): string | null {
    const lines = content.split('\n')
    let fence: string | null = null
    let seen = 0
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!
        const fenceMark = line.match(/^\s*(```+|~~~+)/)?.[1]
        if (fenceMark) {
            if (fence === null) fence = fenceMark[0]!
            else if (fenceMark[0] === fence) fence = null
            continue
        }
        if (fence !== null) continue
        const m = line.match(TASK_LINE_RE)
        if (!m) continue
        if (seen === index) {
            lines[i] = line.replace(TASK_LINE_RE, (_all, pre: string, state: string, post: string) =>
                `${pre}${state === ' ' ? 'x' : ' '}${post}`)
            return lines.join('\n')
        }
        seen += 1
    }
    return null
}
