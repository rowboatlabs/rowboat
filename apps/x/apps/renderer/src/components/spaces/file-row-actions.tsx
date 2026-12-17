import { Copy, Download, Eye, Link as LinkIcon, Pencil, Plus, Trash2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/kit/context-menu'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/kit/dropdown-menu'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { copySpaceFile, downloadSpaceFile, spaceFileCopyLabel } from '@/lib/space-file-actions'

// A file's and a folder's actions, one set for every place that lists them
// (2026-12-17, spaces-ux plans/files-view-two-modes.md): the tree beside an
// open file, and the Files page's List and Gallery, which lost the tree that
// used to carry them. Each takes the menu it sits in, right-click or ⋯, so the
// two never drift.

type MenuKind = 'context' | 'dropdown'

function Item({ menu, disabled, onSelect, children }: { menu: MenuKind; disabled?: boolean; onSelect: () => void; children: React.ReactNode }) {
    return menu === 'context'
        ? <ContextMenuItem disabled={disabled} onSelect={onSelect}>{children}</ContextMenuItem>
        : <DropdownMenuItem disabled={disabled} onClick={onSelect}>{children}</DropdownMenuItem>
}

function Separator({ menu }: { menu: MenuKind }) {
    return menu === 'context' ? <ContextMenuSeparator /> : <DropdownMenuSeparator />
}

/** A file's menu: Open, Download, Copy, Copy link, Rename / move, Delete. */
export function FileMenuItems({ menu, entry, orgId, orgAddress, spaceId, writable, onOpen, onRename, onDelete }: {
    menu: MenuKind
    entry: spaces.SpacesAssetEntry
    orgId: string
    orgAddress: string
    spaceId: string
    writable: boolean
    /** Left out where the row itself already opens it on a click (the ⋯ menu). */
    onOpen?: () => void
    onRename: () => void
    onDelete: () => void
}) {
    const ref = { orgId, spaceId, assetId: entry.id }
    const copyLabel = spaceFileCopyLabel(entry)
    return <>
        {onOpen && <Item menu={menu} onSelect={onOpen}><Eye className="size-3.5 mr-2" /> Open</Item>}
        <Item menu={menu} onSelect={() => void downloadSpaceFile(ref)}><Download className="size-3.5 mr-2" /> Download</Item>
        {copyLabel && <Item menu={menu} onSelect={() => void copySpaceFile(ref)}><Copy className="size-3.5 mr-2" /> {copyLabel}</Item>}
        <Item menu={menu} onSelect={() => void copySpacesLink(spaces.assetUrl(orgAddress, spaceId, entry.id))}><LinkIcon className="size-3.5 mr-2" /> Copy link</Item>
        <Item menu={menu} disabled={!writable} onSelect={onRename}><Pencil className="size-3.5 mr-2" /> Rename / move</Item>
        <Separator menu={menu} />
        <Item menu={menu} disabled={!writable} onSelect={onDelete}><Trash2 className="size-3.5 mr-2" /> Delete…</Item>
    </>
}

/** A folder's menu: New file in it, and Remove folder while it is an empty one only this viewer made. */
export function FolderMenuItems({ menu, writable, onNewFile, onRemove }: {
    menu: MenuKind
    writable: boolean
    onNewFile?: () => void
    onRemove?: () => void
}) {
    return <>
        <Item menu={menu} disabled={!writable || !onNewFile} onSelect={() => onNewFile?.()}><Plus className="size-3.5 mr-2" /> New file</Item>
        {onRemove && <>
            <Separator menu={menu} />
            <Item menu={menu} onSelect={onRemove}><Trash2 className="size-3.5 mr-2" /> Remove folder</Item>
        </>}
    </>
}
