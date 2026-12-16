import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { ArtifactGroup } from '@/lib/spaces-conventions'
import { ThreadFilesPane } from './artifacts'

afterEach(cleanup)

function group(assetId: string, assetPath: string, committedAt: string): ArtifactGroup {
    const latest = { assetId, assetPath, committedAt, attribution: { memberId: 'm1', actingMode: 'direct' } } as unknown as spaces.ChangeSet
    return { assetId, assetPath, fromVersion: 0, toVersion: 1, latest, changeSets: [latest] }
}

const groups = [
    group('a1', 'plans/space-apps.md', '2026-12-15T23:18:00Z'),
    group('a2', 'apps/github-activity/dist/app.js', '2026-12-15T23:40:00Z'),
    group('a3', 'old.md', '2026-12-15T23:00:00Z'),
]
const entries = [{ id: 'a3', path: 'old.md', state: 'deleted' }] as unknown as spaces.SpacesAssetEntry[]

function renderPane() {
    const onOpenFile = vi.fn()
    const onBack = vi.fn()
    render(<ThreadFilesPane groups={groups} entries={entries} memberNames={new Map([['m1', 'Arjun']])} working={false} onOpenFile={onOpenFile} onBack={onBack} />)
    return { onOpenFile, onBack }
}

it('lists every changed file, newest first, and a row opens its file', () => {
    const { onOpenFile } = renderPane()
    const rows = screen.getAllByRole('button').filter((b) => b.title.startsWith('Open') || b.title.endsWith('in Trash'))
    expect(rows.map((r) => r.textContent)).toEqual([
        expect.stringContaining('apps/github-activity/dist/app.js'),
        expect.stringContaining('plans/space-apps.md'),
        expect.stringContaining('old.md'),
    ])
    fireEvent.click(rows[1]!)
    expect(onOpenFile).toHaveBeenCalledWith('a1')
})

it('a file in Trash cannot be opened', () => {
    const { onOpenFile } = renderPane()
    const trashed = screen.getByTitle('old.md is in Trash')
    expect(trashed).toBeDisabled()
    fireEvent.click(trashed)
    expect(onOpenFile).not.toHaveBeenCalled()
})

it('back and Esc return to the thread', () => {
    const { onBack } = renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the thread' }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onBack).toHaveBeenCalledTimes(2)
})
