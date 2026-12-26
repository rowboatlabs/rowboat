import { useId, useState } from 'react'
import type { spaces } from '@x/shared'
import { SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { applyProfileUpdate } from '@/hooks/use-space-members'
import { refusalText } from '@/lib/spaces-connections'

// Your own agent on the server, in your profile (harbor spec §8 Your Rowboat
// on the server, 2026-12-24). One switch turns it on (2026-12-25, Arjun: Home
// and `@rowboat` should come on together, since Home is where you connect the
// tools it works with): Home, `@rowboat`, and your own apps. Under it, and
// only while it is on, the two things it can do without you asking, each off
// until you turn it on (Arjun: "a hard setting for whether it should be
// invoked when somebody mentions me"). They act at once, like the Slack
// identities below them, so they sit outside the form's Save. Shown only where
// the server runs your agent (`me` answers `serverRowboat`).

const ON = 'Turn on your Rowboat'
const PROACTIVE = 'Proactive'
const ANSWERS = 'Answer when I’m mentioned'

type Switches = { answersMentions?: boolean; home?: boolean; proactive?: boolean }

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
            // Harbor says why: most often that there is no Rowboat account here to bill, or that an app is still connected in Home.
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
    const on = member.home === true
    return (
        <section aria-labelledby={id} className="space-y-3 border-t border-border pt-5">
            <SectionTitle id={id} size="sm">Your Rowboat</SectionTitle>
            {row(ON,
                'Your own agent, run on the server so it works from any device. Ask it in any space with @rowboat. You also get Home, at the top of the sidebar: a space of your own, like any other, where it answers what you write, no @ needed, and where you connect apps for it, like your email or a browser. Your notes to self stay as they are. It reads what you can read. Billed to your Rowboat account.',
                on, (home) => ({ home }))}
            {/* What it does unasked, offered only once it is on: Harbor refuses either without it, and turns both off with it. */}
            {on && (
                <div className="space-y-3 border-l border-border pl-4">
                    {row(PROACTIVE,
                        'About fifteen minutes after something is said in your spaces, it reads what is new and tells you in Home what waits on you. Most looks find nothing and say nothing. Each look that finds something new is billed like a request.',
                        member.proactive === true, (proactive) => ({ proactive }))}
                    {row(ANSWERS,
                        `When someone mentions you in a space you are in, your Rowboat replies for you, shown as “${member.displayName} · via Rowboat”. It reads what you can read, and is told to use its discretion with your privacy in mind. You are still notified, and you can stop a reply while it works.`,
                        member.answersMentions === true, (answersMentions) => ({ answersMentions }))}
                </div>
            )}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </section>
    )
}
