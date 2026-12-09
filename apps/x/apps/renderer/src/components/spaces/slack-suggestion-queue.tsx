import { useEffect, useState } from 'react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'

export function SlackSuggestionQueue({ orgId }: { orgId: string }) {
    const [rows, setRows] = useState<spaces.SlackSuggestion[]>([])
    const [revision, setRevision] = useState(0)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    useEffect(() => {
        let active = true
        window.ipc.invoke('spaces:listSlackSuggestions', { orgId }).then(result => {
            if (active) setRows(result.suggestions)
        }).catch(e => { if (active) setError(String(e)) })
        return () => { active = false }
    }, [orgId, revision])

    const review = async (row: spaces.SlackSuggestion, action: spaces.ReviewSlackSuggestion['action']) => {
        setBusy(true)
        setError('')
        try { await window.ipc.invoke('spaces:reviewSlackSuggestion', { orgId, ...row, action }) }
        catch (e) { setError(e instanceof Error ? e.message : 'Could not review this suggestion.') }
        finally { setRevision(n => n + 1); setBusy(false) }
    }
    const renderRow = (row: spaces.SlackSuggestion) => <li key={JSON.stringify([row.workspace, row.userId, row.destinations.map(d => d.spaceId)])}
        className="flex flex-wrap items-center gap-3 border-b border-border py-3 text-sm">
        <div className="min-w-0 flex-1 basis-48 break-words">
            <strong>{row.name}</strong> · {spaces.slackAccountStatus(row.deactivated)}
            <p className="text-xs text-muted-foreground">{row.workspace} · {row.userId}</p>
            <p>{row.email} → {row.memberName} ({row.memberId})</p>
            {row.destinations.map(d => <p key={d.spaceId} className="text-xs text-muted-foreground">
                #{d.spaceName} · {d.onRoster ? 'Links history and adds membership' : 'Links history only'}{d.archived && ' · Unarchive to approve'}
            </p>)}
        </div>
        {row.dismissed
            ? <Button disabled={busy} size="sm" variant="outline" onClick={() => void review(row, 'reopen')}>Reopen</Button>
            : <><Button disabled={busy || row.destinations.some(d => d.archived)} size="sm" onClick={() => void review(row, 'approve')}>Approve</Button>
                <Button disabled={busy} size="sm" variant="outline" onClick={() => void review(row, 'dismiss')}>Dismiss</Button></>}
    </li>
    const pending = rows.filter(row => !row.dismissed)
    const dismissed = rows.filter(row => row.dismissed)
    return <section className="space-y-2 border-b border-border py-5">
        <div className="flex items-center justify-between"><SectionTitle size="sm">Suggested profile links</SectionTitle>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setError(''); setRevision(n => n + 1) }}>Refresh</Button></div>
        {error && <p role="alert">{error}</p>}
        {pending.length ? <ul>{pending.map(renderRow)}</ul> : <p className="text-sm text-muted-foreground">No pending email matches.</p>}
        {dismissed.length > 0 && <details><summary className="cursor-pointer text-sm">Dismissed ({dismissed.length})</summary><ul>{dismissed.map(renderRow)}</ul></details>}
    </section>
}
