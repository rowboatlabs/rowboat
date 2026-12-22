import { useId } from 'react'
import type { SpaceFileKind } from '@/lib/spaces-file-kind'
import { cn } from '@/lib/utils'

// The Files redesign's icons (2026-12-21, Gagan in rowboat: "stupid icons, the div … make them
// premium"): a sheet of paper with a folded corner and the kind's mark on it, and a folder in the
// system's blue, in place of a line icon in a tinted box. Still one fixed drawing per kind and
// extension (2026-12-17, Ramnique: "locked down and consistent"), so a file reads the same in the
// list, the gallery, the tree and over an open file. Every colour is a role in styles/theme.css
// (`--glyph-*` for the paper and the folder, `--file-*` for a kind's mark).

/** A blob's extension band: the label on the sheet and its colour. */
const BANDS: { exts: readonly string[]; label?: string; color: string }[] = [
    { exts: ['pdf'], label: 'PDF', color: 'var(--file-pdf)' },
    { exts: ['doc', 'docx', 'rtf', 'odt', 'pages'], label: 'DOC', color: 'var(--file-doc)' },
    { exts: ['xls', 'xlsx', 'ods', 'numbers'], label: 'XLS', color: 'var(--file-sheet)' },
    { exts: ['csv', 'tsv'], color: 'var(--file-sheet)' },
    { exts: ['ppt', 'pptx', 'odp', 'key'], label: 'PPT', color: 'var(--file-slides)' },
    { exts: ['zip', 'tar', 'gz', 'tgz', 'rar', '7z'], color: 'var(--file-generic)' },
    { exts: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'], color: 'var(--file-video)' },
    { exts: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'], color: 'var(--file-audio)' },
]

const extOf = (path: string) => {
    const base = path.slice(path.lastIndexOf('/') + 1)
    const dot = base.lastIndexOf('.')
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function band(path: string): { label: string; color: string } {
    const ext = extOf(path)
    const known = BANDS.find((b) => b.exts.includes(ext))
    return { label: known?.label ?? (ext.slice(0, 4).toUpperCase() || 'FILE'), color: known?.color ?? 'var(--file-generic)' }
}

const PAGE_TINT = 'var(--file-page)'
const TODO_TINT = 'var(--file-todo)'
const BOARD_TINT = 'var(--file-board)'

/** The mark a kind draws on the sheet, in the glyph's 24-unit box. */
function Mark({ kind, path }: { kind: SpaceFileKind; path: string }) {
    if (kind === 'page') {
        return (
            <g fill={PAGE_TINT}>
                <rect x="7.4" y="10.4" width="9.2" height="1.5" rx=".75" />
                <rect x="7.4" y="13.4" width="9.2" height="1.5" rx=".75" opacity=".55" />
                <rect x="7.4" y="16.4" width="5.6" height="1.5" rx=".75" opacity=".55" />
            </g>
        )
    }
    if (kind === 'todo') {
        return (
            <>
                <rect x="7.2" y="9.9" width="3.4" height="3.4" rx="1" fill={TODO_TINT} />
                <path d="M8.05 11.65l.75.75 1.1-1.3" stroke="var(--file-mark)" strokeWidth=".9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                <rect x="12" y="10.95" width="4.6" height="1.3" rx=".65" fill={TODO_TINT} opacity=".5" />
                <rect x="7.6" y="15.3" width="2.6" height="2.6" rx=".8" fill="none" stroke={TODO_TINT} strokeWidth=".9" />
                <rect x="12" y="15.95" width="4.6" height="1.3" rx=".65" fill={TODO_TINT} opacity=".5" />
            </>
        )
    }
    if (kind === 'board') {
        return (
            <>
                <rect x="7.2" y="9.6" width="5.2" height="5.2" rx="1" fill="var(--file-note)" stroke="var(--file-note-edge)" strokeWidth=".55" transform="rotate(-7 9.8 12.2)" />
                <rect x="11.6" y="11.6" width="4.6" height="4.6" rx="1" fill="var(--file-note-alt)" stroke="var(--file-note-alt-edge)" strokeWidth=".55" transform="rotate(5 13.9 13.9)" />
                <path d="M8 18.4c2.2.5 4.6.2 7.6-1.4" stroke={BOARD_TINT} strokeWidth="1.1" fill="none" strokeLinecap="round" />
            </>
        )
    }
    if (kind === 'image') {
        return (
            <>
                <rect x="6.6" y="9.4" width="10.8" height="8.6" rx="1.6" fill="var(--file-image)" opacity=".14" />
                <circle cx="9.6" cy="12" r="1.25" fill="var(--file-board)" />
                <path d="M6.6 16.4l3.1-3 2.3 2.1 2.2-2.6 3.2 3.4v.1a1.6 1.6 0 0 1-1.6 1.6H8.2a1.6 1.6 0 0 1-1.6-1.6z" fill="var(--file-image)" />
            </>
        )
    }
    const { label, color } = band(path)
    return (
        <>
            <g fill={color} opacity=".35">
                <rect x="7.4" y="7.4" width="5.5" height="1.3" rx=".65" />
                <rect x="7.4" y="9.9" width="8.6" height="1.3" rx=".65" />
            </g>
            <rect x="2.6" y="12.6" width="13" height="6.6" rx="1.7" fill={color} />
            <text x="9.1" y="17.25" textAnchor="middle" fontSize={label.length > 3 ? 3.5 : 4.3} fontWeight="800" fill="var(--file-mark)"
                fontFamily="-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif" letterSpacing=".15">{label}</text>
        </>
    )
}

/** A file's icon: the sheet and its kind's mark. `size` is in pixels. */
export function FileGlyph({ kind, path, size = 20, className }: { kind: SpaceFileKind; path: string; size?: number; className?: string }) {
    const id = `glyph${useId().replace(/[^a-zA-Z0-9]/g, '')}`
    if (kind === 'folder') return <FolderGlyph size={size} className={className} />
    return (
        <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" className={cn('shrink-0 overflow-visible', className)}>
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" style={{ stopColor: 'var(--glyph-paper-top)' }} />
                    <stop offset="1" style={{ stopColor: 'var(--glyph-paper-bottom)' }} />
                </linearGradient>
            </defs>
            <path d="M6.6 2.4h8.1l5.2 5.2v11.9a2.1 2.1 0 0 1-2.1 2.1H6.6a2.1 2.1 0 0 1-2.1-2.1V4.5a2.1 2.1 0 0 1 2.1-2.1z"
                fill={`url(#${id})`} stroke="var(--glyph-edge)" strokeWidth=".8" />
            <path d="M14.7 2.4v3.4a1.8 1.8 0 0 0 1.8 1.8h3.4" fill="var(--glyph-ear)" stroke="var(--glyph-edge)" strokeWidth=".8" strokeLinejoin="round" />
            <Mark kind={kind} path={path} />
        </svg>
    )
}

/** A folder: its back, and its front over it; `open` tilts the front, for the folder the tree has unfolded. */
export function FolderGlyph({ size = 20, open = false, className }: { size?: number; open?: boolean; className?: string }) {
    const id = `folder${useId().replace(/[^a-zA-Z0-9]/g, '')}`
    const front = open
        ? 'M4.1 10.3a1.6 1.6 0 0 1 1.5-1.1h15.6a1.1 1.1 0 0 1 1.05 1.4l-2.05 7.9a2 2 0 0 1-1.95 1.5H4.6a2 2 0 0 1-2-2.1z'
        : 'M2.5 10.1a1.6 1.6 0 0 1 1.6-1.6h15.8a1.6 1.6 0 0 1 1.6 1.6v7.9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z'
    return (
        <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" className={cn('shrink-0 overflow-visible', className)}>
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" style={{ stopColor: 'var(--glyph-folder-top)' }} />
                    <stop offset="1" style={{ stopColor: 'var(--glyph-folder-bottom)' }} />
                </linearGradient>
            </defs>
            <path d="M2.5 6.4a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.45.62L11.5 6.4h8a2 2 0 0 1 2 2v9.6a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="var(--glyph-folder-back)" />
            <path d={front} fill={`url(#${id})`} />
            {!open && <path d="M4.2 9.25h15.6" stroke="var(--glyph-folder-shine)" strokeWidth=".7" strokeLinecap="round" />}
        </svg>
    )
}
