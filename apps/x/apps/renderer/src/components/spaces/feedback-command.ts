import { toast } from '@/components/kit/toast'
import type { SlashCommand } from '@/components/spaces/composer'
import { invokeSpace } from '@/lib/spaces-invoke'

/**
 * `/feedback` (2026-12-22, Arjun: "anybody putting any feedback using
 * /feedback comes to a channel"): the words go to the Rowboat team, not into
 * this space, and the hint says so before they are sent. The composer empties
 * as a command runs, so a send that fails hands the text back through `restore`.
 */
export function feedbackCommand({ orgId, restore }: { orgId: string; restore: (draft: string) => void }): SlashCommand {
    return {
        name: 'feedback',
        args: '<message>',
        hint: 'Send feedback to the Rowboat team, with your name and org',
        run: async (args) => {
            const body = args.trim()
            try {
                await invokeSpace('spaces:sendFeedback', { orgId, body })
                toast.success('Thanks! Your feedback went to the Rowboat team')
            } catch (err) {
                restore(`/feedback ${body}`)
                toast.error('Could not send your feedback', { description: err instanceof Error ? err.message : undefined })
            }
        },
    }
}
