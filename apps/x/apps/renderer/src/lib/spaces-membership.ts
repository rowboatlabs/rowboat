import type { spaces } from '@x/shared'
import { t } from '@/i18n'

// The words of a join or leave line in the stream (2026-09-29): who acted,
// and how, from the membership event alone.

function nameOf(id: string, names: ReadonlyMap<string, string>): string {
    // Someone who left may be off every roster this member can see.
    return names.get(id) ?? 'A former member'
}

/** "Ramnique added Replicas", "Harsh joined", "Harsh left". */
export function membershipLineText(event: spaces.MembershipEvent, names: ReadonlyMap<string, string>): string {
    const who = nameOf(event.membership.memberId, names)
    const by = event.by && event.by.memberId !== event.membership.memberId ? event.by : undefined
    const actor = by ? (by.actingMode !== 'direct' ? t('membership.viaAgent', { name: nameOf(by.memberId, names), agent: by.agentName ?? 'agent' }) : nameOf(by.memberId, names)) : undefined
    switch (event.action) {
        case 'joined':
            return actor ? t('membership.added', { actor, who }) : t('membership.joined', { who })
        case 'left':
            return t('membership.left', { who })
        case 'removed':
            return actor ? t('membership.removed', { actor, who }) : t('membership.wasRemoved', { who })
    }
}
