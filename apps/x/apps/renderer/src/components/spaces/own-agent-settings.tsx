import { useId, useState } from 'react'
import type { spaces } from '@x/shared'
import { SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { applyProfileUpdate } from '@/hooks/use-space-members'
import { refusalText } from '@/lib/spaces-connections'

// Your own agent on the server, in your profile (harbor spec §8 Your Rowboat
// on the server, 2026-12-24): the two switches that let it act without you
// asking. Each is off until you turn it on (Arjun: "a hard setting for whether
// it should be invoked when somebody mentions me"). They act at once, like the
// Slack identities below them, so they sit outside the form's Save. Shown only
// where the server runs your agent (`me` answers `serverRowboat`).

const HOME = 'Home'
const ANSWERS = 'Answer when I’m mentioned'

type Switches = { answersMentions?: boolean; home?: boolean }

export function OwnAgentSettings({ orgId, member, onChange }: { orgId: string; member: spaces.Member; onChange: (member: spaces.Member) => void }) {
    const id = useId()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const set = async (switches: Switches) => {
        setBusy(true)
        setError(null)
        try {
            const { member: updated } = await window.ipc.invoke('spaces:setOwnAgent', { orgId, ...switches })
            applyProfileUpdate(orgId, updated)
            onChange(updated)
        } catch (err) {
            // Harbor says why: most often that there is no Rowboat account here to bill.
            setError(refusalText(err, 'Could not change this'))
        } finally {
            setBusy(false)
        }
    }
    const row = (label: string, about: string, checked: boolean, change: (on: boolean) => Switches) => (
        <label className="flex items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-base font-semibold text-foreground">{label}</span>
                <span className="text-sm leading-snug text-muted-foreground">{about}</span>
            </span>
            <Switch aria-label={label} checked={checked} disabled={busy} onCheckedChange={(on) => void set(change(on))} />
        </label>
    )
    return (
        <section aria-labelledby={id} className="space-y-3 border-t border-border pt-5">
            <SectionTitle id={id} size="sm">Your Rowboat</SectionTitle>
            {row(HOME,
                'Your notes to self becomes Home, at the top of the sidebar. Your Rowboat answers what you write there, no @ needed, and about fifteen minutes after something is said in your spaces it tells you there what is new and what waits on you. It reads what you can read. Billed like your own @rowboat requests.',
                member.home === true, (home) => ({ home }))}
            {row(ANSWERS,
                `When someone mentions you in a space you are in, your Rowboat replies for you, shown as “${member.displayName} · via Rowboat”. It reads what you can read. You are still notified, and you can stop a reply while it works. Billed like your own @rowboat requests.`,
                member.answersMentions === true, (answersMentions) => ({ answersMentions }))}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </section>
    )
}
