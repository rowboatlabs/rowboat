import { isOrgView, type OrgView } from '@/lib/spaces-navigation'
import type { RailSelection } from '@/lib/spaces-selection'

// The web app's addresses: the desktop's Spaces navigation (an org, a space,
// what is open inside it, or an org-level surface) as a path, so a reload, a
// shared link and the browser's back button all land where they should. The
// shapes follow Harbor's own org links where one exists (/s/<space>,
// /s/<space>/a/<asset>), under the org's slug.
//
//   /<org>                      the org (its first space opens)
//   /<org>/activity | /threads | /tasks | /chart | /browse | /agents | /settings   an org-level surface (the org chart, 2026-12-01; the org's settings, 2026-12-21)
//   /<org>/s/<space>            the stream
//   …/discussions | …/files     the space's lists
//   …/files/<folder>            the Files tab inside a folder, one segment per level (2026-12-17)
//   …/discussions/t/<root>      a thread beside the Threads list (2026-11-03)
//   …/t/<root>                  a thread
//   …/t/<root>/focus            a thread alone in the main pane, from the rail's tree (2026-12-07)
//   …/a/<asset> | …/w/<asset>   a file | a whiteboard
//   …/a/<asset>/files           a file opened from the Files tab, with the tree beside it (2026-12-17)
//   …/tasks | …/tasks/<task>    the space's tasks | one task open in the tab (2026-12-01)
//
// A previewed attachment has no address of its own: it rides history.state
// and a reload lands on its space.

export interface WebRoute {
    orgKey?: string
    spaceId?: string
    view?: OrgView
    rail: RailSelection
}

const GENERAL: RailSelection = { kind: 'general' }

export function parseRoute(pathname: string): WebRoute {
    const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const [orgKey, section, spaceId, kind, id] = parts
    if (!orgKey) return { rail: GENERAL }
    if (isOrgView(section)) return { orgKey, view: section, rail: GENERAL }
    if (section !== 's' || !spaceId) return { orgKey, rail: GENERAL }
    const rail: RailSelection =
        kind === 'discussions' ? { kind: 'discussions', ...(id === 't' && parts[5] ? { rootMessageId: parts[5] } : {}) }
        : kind === 'settings' ? { kind: 'settings' }
        : kind === 'files' ? { kind: 'files', ...(parts.length > 4 ? { folder: parts.slice(4).join('/') } : {}) }
        : kind === 'graph' ? { kind: 'graph' }
        : kind === 'calendar' ? { kind: 'calendar', ...(id === 'e' && parts[5] ? { entryId: parts[5] } : {}) }
        : kind === 'tasks' ? { kind: 'tasks', ...(id ? { taskId: id } : {}) }
        : kind === 't' && id ? { kind: 'thread', rootMessageId: id, ...(parts[5] === 'focus' ? { focus: true } : {}) }
        : kind === 'a' && id ? { kind: 'file', assetId: id, ...(parts[5] === 'files' ? { inFiles: true } : {}) }
        : kind === 'w' && id ? { kind: 'whiteboard', assetId: id }
        : GENERAL
    return { orgKey, spaceId, rail }
}

export function routePath(orgKey: string, target: { spaceId?: string; view?: OrgView; rail?: RailSelection }): string {
    const org = `/${encodeURIComponent(orgKey)}`
    if (target.view) return `${org}/${target.view}`
    if (!target.spaceId) return org
    const space = `${org}/s/${encodeURIComponent(target.spaceId)}`
    const rail = target.rail ?? GENERAL
    switch (rail.kind) {
        case 'discussions':
            return `${space}/discussions${rail.rootMessageId ? `/t/${encodeURIComponent(rail.rootMessageId)}` : ''}`
        case 'files':
            return `${space}/files${rail.folder ? `/${rail.folder.split('/').map(encodeURIComponent).join('/')}` : ''}`
        case 'settings':
        case 'graph':
            return `${space}/${rail.kind}`
        case 'calendar':
            return `${space}/calendar${rail.entryId ? `/e/${encodeURIComponent(rail.entryId)}` : ''}`
        case 'tasks':
            return `${space}/tasks${rail.taskId ? `/${encodeURIComponent(rail.taskId)}` : ''}`
        case 'thread':
            return `${space}/t/${encodeURIComponent(rail.rootMessageId)}${rail.focus ? '/focus' : ''}`
        case 'file':
            return `${space}/a/${encodeURIComponent(rail.assetId)}${rail.inFiles ? '/files' : ''}`
        case 'whiteboard':
            return `${space}/w/${encodeURIComponent(rail.assetId)}`
        default:
            return space
    }
}
