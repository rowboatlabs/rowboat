import { toast } from '@/components/kit/toast'

/** Copy the canonical URL; sharing a link does not change its target's access. */
export async function copySpacesLink(url: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(url)
        toast.success('Link copied')
    } catch {
        toast.error('Could not copy link')
    }
}
