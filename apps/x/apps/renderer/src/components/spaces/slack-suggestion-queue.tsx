import { useEffect, useState } from 'react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { useI18n } from '@/i18n'

export function SlackSuggestionQueue({ orgId }: { orgId: string }) {
    const { t } = useI18n()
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
        catch (e) { setError(e instanceof Error ? e.message : t('slackSuggest.reviewFailed')) }
        finally { setRevision(n => n + 1); setBusy(false) }
    }
    const renderRow = (row: spaces.SlackSuggestion) => <li key={JSON.stringify([row.workspace, row.userId, row.destinations.map(d => d.spaceId)])}
        className="flex flex-wrap items-center gap-3 border-b border-border py-3 text-sm">
        <div className="min-w-0 flex-1 basis-48 break-words">
            <strong>{row.name}</strong> · {spaces.slackAccountStatus(row.deactivated)}
            <p className="text-xs text-muted-foreground">{row.workspace} · {row.userId}</p>
            <p>{row.email} → {row.memberName} ({row.memberId})</p>
            {row.destinations.map(d => <p key={d.spaceId} className="text-xs text-muted-foreground">
                #{d.spaceName} · {d.onRoster ? t('slackSuggest.linksAndAdds') : t('slackSuggest.linksOnly')}{d.archived && t('slackSuggest.unarchiveToApprove')}
            </p>)}
        </div>
        {row.dismissed
            ? <Button disabled={busy} size="sm" variant="outline" onClick={() => void review(row, 'reopen')}>{t('slackSuggest.reopen')}</Button>
            : <><Button disabled={busy || row.destinations.some(d => d.archived)} size="sm" onClick={() => void review(row, 'approve')}>{t('approval.approve')}</Button>
                <Button disabled={busy} size="sm" variant="outline" onClick={() => void review(row, 'dismiss')}>{t('tasks.dismiss')}</Button></>}
    </li>
    const pending = rows.filter(row => !row.dismissed)
    const dismissed = rows.filter(row => row.dismissed)
    return <section className="space-y-2 border-b border-border py-5">
        <div className="flex items-center justify-between"><SectionTitle size="sm">{t('slackSuggest.title')}</SectionTitle>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setError(''); setRevision(n => n + 1) }}>{t('slackSuggest.refresh')}</Button></div>
        {error && <p role="alert">{error}</p>}
        {pending.length ? <ul>{pending.map(renderRow)}</ul> : <p className="text-sm text-muted-foreground">{t('slackSuggest.noPending')}</p>}
        {dismissed.length > 0 && <details><summary className="cursor-pointer text-sm">{t('slackSuggest.dismissedCount', { count: dismissed.length })}</summary><ul>{dismissed.map(renderRow)}</ul></details>}
    </section>
}
