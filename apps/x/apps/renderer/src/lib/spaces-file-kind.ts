import type { ComponentType, SVGProps } from 'react'
import { File, FileText, Folder, Image as ImageIcon, ListTodo, PenTool } from 'lucide-react'
import { spaces } from '@x/shared'
import { isTodoListPath, todoListDisplayName } from '@/lib/todo-list'
import { isImageMime } from '@/lib/spaces-presentation'
import { t } from '@/i18n'

// One fixed icon per kind of file (2026-12-17, Ramnique in spaces-ux: "file
// icons should be locked down and consistent - not random emojis"). The tree,
// the list and the gallery all ask here, so a page never reads one way in the
// tree and another in the list. A page had no icon at all before.

export type SpaceFileKind = 'folder' | 'page' | 'todo' | 'board' | 'image' | 'file'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<SpaceFileKind, Icon> = {
    folder: Folder,
    page: FileText,
    todo: ListTodo,
    board: PenTool,
    image: ImageIcon,
    file: File,
}

const LABELS: Record<SpaceFileKind, string> = {
    folder: 'Folder',
    page: 'Page',
    todo: 'Todo list',
    board: 'Board',
    image: 'Image',
    file: 'File',
}

export function spaceFileKind(entry: Pick<spaces.SpacesAssetEntry, 'path' | 'blob'>): SpaceFileKind {
    if (spaces.isWhiteboardPath(entry.path)) return 'board'
    if (isTodoListPath(entry.path)) return 'todo'
    if (entry.blob) return isImageMime(entry.blob.mime) ? 'image' : 'file'
    return /\.md$/i.test(entry.path) ? 'page' : 'file'
}

export function spaceFileIcon(kind: SpaceFileKind): Icon {
    return ICONS[kind]
}

export function spaceFileKindLabel(kind: SpaceFileKind): string {
    switch (kind) {
        case 'folder': return t('fileKind.folder')
        case 'page': return t('fileKind.page')
        case 'todo': return t('fileKind.todo')
        case 'board': return t('fileKind.board')
        case 'image': return t('fileKind.image')
        case 'file': return t('fileKind.file')
    }
}

/**
 * What a file is called on screen: its name without the folder, and without
 * `.md` (a page is a page, not a file type; 2026-12-17). A board drops its
 * `.excalidraw`. Every other extension stays: `pricing.pdf` says what it is.
 */
export function spaceFileTitle(path: string): string {
    if (spaces.isWhiteboardPath(path)) return spaces.whiteboardDisplayName(path)
    if (isTodoListPath(path)) return todoListDisplayName(path)
    const base = path.slice(path.lastIndexOf('/') + 1)
    return base.replace(/\.md$/i, '') || base
}
