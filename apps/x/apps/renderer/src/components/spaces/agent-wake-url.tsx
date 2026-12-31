import { useState } from 'react'
import { CheckCircle2, CircleAlert } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Spinner } from '@/components/kit/page'
import { toast } from '@/components/kit/toast'
import { useI18n } from '@/i18n'

// A Grok Bot's wake URL (2026-12-15, Harshvardhan's review of #1570): the
// webhook its routine gives its owner, and the routine's key. Two plain fields
// with only the key hidden (one masked "URL, space, key" box hid what was
// pasted), joined as Harbor's one credential on save. Shown in the setup
// dialog, so setup finishes in one sitting, and on the agent's page, with Send
// test, the one way to know it works short of a real mention.

export function WakeUrlForm({ orgId, agentId, credential: given, canEdit, lastAnswered, onSaved }: {
    orgId: string
    agentId: string
    credential?: spaces.AgentCredential | undefined
    canEdit: boolean
    /** When its key was last used: Grok answering is the only sign it reaches Rowboat. */
    lastAnswered?: string | undefined
    onSaved: () => Promise<void> | void
}) {
    // What this form saved, until the listing it came from catches up (the setup dialog has none).
    const { t } = useI18n()
    const [saved, setSaved] = useState<spaces.AgentCredential | null>(null)
    const credential = given ?? saved ?? undefined
    const [editing, setEditing] = useState(!credential)
    const [url, setUrl] = useState('')
    const [key, setKey] = useState('')
    const [busy, setBusy] = useState<'save' | 'test' | null>(null)
    // What Save or Send test said: the failure in place, where the fields are, rather than a toast.
    const [error, setError] = useState<string | null>(null)
    const [passed, setPassed] = useState<string | null>(null)
    const clear = () => (setError(null), setPassed(null))
    const ready = /^https?:\/\/\S+$/.test(url.trim()) && key.trim() !== '' && !/\s/.test(key.trim())

    const save = async () => {
        if (!ready || busy) return
        setBusy('save')
        clear()
        try {
            const { credential: next } = await window.ipc.invoke('spaces:setAgentCredential', { orgId, agentId, secret: `${url.trim()} ${key.trim()}` })
            setSaved(next)
            setUrl('')
            setKey('')
            setEditing(false)
            toast.success(t('agentWake.saved'))
            await onSaved()
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save the webhook')
        } finally {
            setBusy(null)
        }
    }

    const test = async () => {
        if (busy) return
        setBusy('test')
        clear()
        try {
            await window.ipc.invoke('spaces:testAgentCredential', { orgId, agentId })
            setPassed('Grok took the test. Its routine will run, find no work and stop; mention it to try a real request.')
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The test didn’t go through')
            await onSaved()
        } finally {
            setBusy(null)
        }
    }

    if (!canEdit && !credential) return <p className="text-sm text-muted-foreground">{t('agentWake.notFinished')}</p>

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {credential && !editing && (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-muted-foreground">
                        Webhook <span className="text-foreground">{credential.hint}</span>
                        {credential.rejectedAt
                            ? <span className="text-destructive">{t('agentWake.grokRejected')}</span>
                            : <span> · {lastAnswered ? t('agentWake.lastAnswered', { time: lastAnswered }) : t('agentWake.notAnsweredYet')}</span>}
                    </span>
                    {canEdit && (
                        <span className="flex shrink-0 gap-1.5">
                            <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void test()}>
                                {busy === 'test' && <Spinner size="sm" />} {t('agentWake.sendTest')}
                            </Button>
                            <Button type="button" size="sm" variant="ghost" onClick={() => (setEditing(true), clear())}>{t('agentWake.change')}</Button>
                        </span>
                    )}
                </div>
            )}
            {editing && canEdit && (
                <form
                    className="flex min-w-0 flex-col gap-2"
                    onSubmit={(e) => {
                        e.preventDefault()
                        void save()
                    }}
                >
                    <label className="flex flex-col gap-1 text-xs font-medium">
                        {t('agentWake.urlLabel')}
                        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-label={t('agentWake.urlLabel')} size="sm" autoComplete="off" spellCheck={false} />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium">
                        {t('agentWake.keyLabel')}
                        <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('agentWake.keyPlaceholder')} aria-label={t('agentWake.keyAria')} size="sm" autoComplete="off" />
                    </label>
                    <div className="flex items-center gap-1.5">
                        <Button type="submit" size="sm" disabled={!ready || busy !== null}>
                            {busy === 'save' && <Spinner size="sm" />} {t('common.save')}
                        </Button>
                        {credential && <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), clear())}>{t('common.cancel')}</Button>}
                    </div>
                </form>
            )}
            {(error ?? passed) && (
                <p className={`flex items-start gap-1.5 text-sm ${error ? 'text-destructive' : 'text-muted-foreground'}`} role={error ? 'alert' : 'status'}>
                    {error ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> : <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />}
                    <span className="min-w-0 break-words">{error ?? passed}</span>
                </p>
            )}
        </div>
    )
}
