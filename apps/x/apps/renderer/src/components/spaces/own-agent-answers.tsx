import { useId, useState } from 'react'
import type { spaces } from '@x/shared'
import { SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { applyProfileUpdate } from '@/hooks/use-space-members'
import { refusalText } from '@/lib/spaces-connections'

// Your own agent on the server, in your profile (harbor spec §8 Your Rowboat
// on the server, 2026-12-24): the one switch that lets it act without you
// asking. Off until you turn it on (Arjun: "a hard setting for whether it
// should be invoked when somebody mentions me"). It acts at once, like the
// Slack identities below it, so it sits outside the form's Save. Shown only
// where the server runs your agent (`me` answers `serverRowboat`).

const LABEL = 'Answer when I’m mentioned'

export function OwnAgentAnswers({ orgId, member, onChange }: { orgId: string; member: spaces.Member; onChange: (member: spaces.Member) => void }) {
    const id = useId()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const set = async (answersMentions: boolean) => {
        setBusy(true)
        setError(null)
        try {
            const { member: updated } = await window.ipc.invoke('spaces:setOwnAgent', { orgId, answersMentions })
            applyProfileUpdate(orgId, updated)
            onChange(updated)
        } catch (err) {
            // Harbor says why: most often that there is no Rowboat account here to bill.
            setError(refusalText(err, 'Could not change this'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <section aria-labelledby={id} className="space-y-3 border-t border-border pt-5">
            <SectionTitle id={id} size="sm">Your Rowboat</SectionTitle>
            <label className="flex items-start justify-between gap-3">
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-base font-semibold text-foreground">{LABEL}</span>
                    <span className="text-sm leading-snug text-muted-foreground">
                        When someone mentions you in a space you are in, your Rowboat replies for you, shown as “{member.displayName} · via Rowboat”. It reads what you can read. You are still notified, and you can stop a reply while it works. Billed like your own @rowboat requests.
                    </span>
                </span>
                <Switch aria-label={LABEL} checked={member.answersMentions === true} disabled={busy} onCheckedChange={(on) => void set(on)} />
            </label>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </section>
    )
}
