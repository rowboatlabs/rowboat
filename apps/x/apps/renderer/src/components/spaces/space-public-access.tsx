import type { spaces } from '@x/shared'
import { publicSpaceUrl } from '@x/shared/dist/spaces.js'
import { Button } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import type { Confirmation } from './space-settings'

type Access = keyof spaces.PublicAccess

// The three switches of a public space (2026-12-25, "public showcase" in
// rowboat, Arjun: "enable and disable each separately"; harbor spec §5 Public
// spaces). Each needs the one before it and keeps its setting while that one
// is off, so a switch that can't act now is greyed, not cleared. Turning on
// reading asks first: it shows the world what was said here before anyone
// knew it would.
export function SpacePublicAccess({ org, space, agentName, disabled, perform, ask }: {
    org: { id: string; address: string }
    space: spaces.Space
    agentName: string | undefined
    disabled: boolean
    perform: (run: () => Promise<unknown>, message: string) => Promise<void>
    ask: (confirmation: Confirmation) => void
}) {
    const set = space.publicAccess ?? { read: false, post: false, agents: false }
    const change = (access: Access, on: boolean) => () => window.ipc.invoke('spaces:setSpacePublicAccess', { orgId: org.id, spaceId: space.id, [access]: on })
    const setRead = (on: boolean) => {
        if (!on) return void perform(change('read', false), `${space.name} is no longer public`)
        const visitors = set.post ? (set.agents && agentName ? ` Visitors will also be able to post and ask ${agentName}.` : ' Visitors will also be able to post.') : ''
        ask({
            title: `Let anyone read ${space.name}?`,
            description: `Anyone with the link can read every message here, from the first one, with the names and pictures of who wrote them and the files they link. No account needed.${visitors}`,
            confirmLabel: 'Make public',
            done: `${space.name} is public`,
            run: change('read', true),
        })
    }
    const row = (access: Access, title: string, about: string, needs: boolean, onChange: (on: boolean) => void) => (
        <div className="flex items-center justify-between gap-4">
            <p id={`space-public-${access}`} className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">{title}</span> {about}</p>
            <Switch aria-labelledby={`space-public-${access}`} checked={set[access]} disabled={disabled || !needs} onCheckedChange={onChange} />
        </div>
    )
    return (
        <section className="space-y-4 border-t border-border pt-7">
            <div>
                <SectionTitle>Public access</SectionTitle>
                <p className="mt-1 max-w-xl text-base text-muted-foreground">What people outside the organization can do in this space, on a page of its own. They never see its other spaces, its people or this space’s Files tab.</p>
            </div>
            {row('read', 'Anyone can read.', 'Anyone with the link sees the messages, without an account.', true, setRead)}
            {row('post', 'Visitors can post.', 'Anyone signed in to Rowboat can write here. They can’t mention anyone, and an admin can delete what they post.', set.read,
                (on) => void perform(change('post', on), on ? 'Visitors can post' : 'Visitors can no longer post'))}
            {row('agents', 'Visitors can use the agent.', agentName
                ? `They can ask ${agentName}, which answers from what the public can read and can do nothing else. It bills like any reply, up to 10 a day for each visitor and 100 for the space.`
                : 'They can ask this space’s own agent. Turn on the space agent first.', set.read && set.post && agentName !== undefined,
                (on) => void perform(change('agents', on), on ? 'Visitors can use the agent' : 'Visitors can no longer use the agent'))}
            {set.read && <Button variant="outline" onClick={() => void copySpacesLink(publicSpaceUrl(org.address, space.id))}>Copy public link</Button>}
        </section>
    )
}
