import type { spaces } from '@x/shared'
import { Plug } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/kit/dialog'
import { SpaceConnectionsPanel } from './space-connections'

// Your apps, from Home's menu (harbor spec §8 Your Rowboat on the server,
// 2026-12-25; Arjun: Home is where a person connects their tools, their email
// and the like). A shared space's connections are a tab of its settings, which
// an admin opens; Home has no settings and no admin, so the same panel opens
// here in a dialog, worded for a person's own accounts.

export function HomeAppsDialog({ org, space, names, onClose }: {
    org: { id: string }
    /** The person's Home (`Space.home`). */
    space: spaces.Space
    names: ReadonlyMap<string, string>
    onClose: () => void
}) {
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent size="3xl" className="max-h-[85vh] overflow-y-auto px-6 py-0">
                {/* The panel carries the visible heading and what it is for. */}
                <DialogTitle className="sr-only">Apps connected in your Home</DialogTitle>
                <DialogDescription className="sr-only">The accounts of your own that your Rowboat can use.</DialogDescription>
                <SpaceConnectionsPanel org={org} space={space} names={names} writable={!space.archived} home />
            </DialogContent>
        </Dialog>
    )
}

// The way in, in Home's header (2026-12-26). It was only an item of the title's
// menu, and Arjun, testing, could not find it: "I see home, but I don't see the
// space connections". So Home's header carries it by name; the menu item stays.
export function HomeAppsButton({ onOpen }: { onOpen: () => void }) {
    return (
        <Button type="button" variant="ghost" data-home-apps onClick={onOpen} tooltip="Connect your own apps, like your email, for your Rowboat">
            <Plug aria-hidden="true" className="size-3.5 shrink-0" />
            <span>Your apps</span>
        </Button>
    )
}
