import { useState } from 'react'
import { Globe } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { invokeSpace } from '@/lib/spaces-invoke'
import { browserSignedInReply, refusalText } from '@/lib/spaces-connections'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// The space's browser asking someone to sign in (2026-12-07, Arjun: "can the
// agent not give me the link to the browser tab when it needs me to sign
// in"). The card carries no address: Open browser asks Harbor for the live
// view, which it answers only to a person in the space, so the link that
// drives the logged-in browser never passes through the agent or sits in the
// thread. I've signed in is the person's own reply, mentioning the agent, so
// it carries on as with any mention. Renders INSTEAD of the body, which is
// Harbor's text for card-blind clients.

export function BrowserLoginCard({ card, message, orgId, memberNames }: {
    card: spaces.BrowserLoginCard
    message: Pick<spaces.Message, 'spaceId' | 'threadRoot' | 'id'>
    orgId?: string
    memberNames: Map<string, string>
}) {
    const { t } = useI18n()
    const [busy, setBusy] = useState<'open' | 'done' | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [told, setTold] = useState(false)
    const agent = memberNames.get(card.agentId) ?? 'The agent'

    const open = async () => {
        if (!orgId || busy) return
        setBusy('open')
        setError(null)
        try {
            const { url } = await invokeSpace('spaces:openConnectionBrowser', { orgId, spaceId: message.spaceId, connectionId: card.connectionId })
            // The system browser on the desktop (main routes window.open there), a new tab on the web.
            window.open(url, '_blank', 'noopener,noreferrer')
        } catch (err) {
            setError(refusalText(err, 'Could not open the browser'))
        } finally {
            setBusy(null)
        }
    }

    const done = async () => {
        if (!orgId || busy) return
        setBusy('done')
        setError(null)
        try {
            await invokeSpace('spaces:postMessage', {
                orgId,
                spaceId: message.spaceId,
                threadRoot: message.threadRoot ?? message.id,
                body: browserSignedInReply(card, agent),
            })
            setTold(true)
        } catch (err) {
            setError(refusalText(err, `Could not tell ${agent}`))
        } finally {
            setBusy(null)
        }
    }

    return (
        <Card size="sm" className="max-w-xl" aria-label={t('browserLogin.signInTo', { site: card.site })}>
            <div className="flex items-start gap-2">
                <Globe aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                    <p className="text-base font-medium">{t('browserLogin.signInTo', { site: card.site })}</p>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                        {t('browserLogin.waitingDesc', { agent })}
                    </p>
                </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={busy !== null || !orgId} onClick={() => void open()}>
                    {busy === 'open' && <Spinner size="sm" />}
                    {t('browserLogin.openBrowser')}
                </Button>
                <Button size="sm" variant="outline" disabled={busy !== null || !orgId || told} onClick={() => void done()}>
                    {busy === 'done' && <Spinner size="sm" />}
                    {told ? t('browserLogin.toldAgent', { agent }) : t('browserLogin.signedIn')}
                </Button>
            </div>
            {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        </Card>
    )
}
