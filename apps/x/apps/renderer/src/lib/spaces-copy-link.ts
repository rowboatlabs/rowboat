import { toast } from '@/components/kit/toast'
import { t } from '@/i18n'

/** Copy the canonical URL; sharing a link does not change its target's access. */
export async function copySpacesLink(url: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(url)
        toast.success(t('copyLink.copied'))
    } catch {
        toast.error(t('copyLink.failed'))
    }
}
