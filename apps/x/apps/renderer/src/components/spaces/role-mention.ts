import type { CSSProperties } from 'react'
import type { spaces } from '@x/shared'

// 2026-12-28, role mentions. Scope both stream colors to the chip so its
// options caret follows the same role, including after a profile change.
export function roleMentionStyle(role?: spaces.AgentRole): CSSProperties | undefined {
    if (!role) return undefined
    return {
        '--stream-link': `color-mix(in oklab, var(--role-${role.color}) var(--role-ink), var(--foreground))`,
        '--stream-mention-wash': `color-mix(in oklab, var(--role-${role.color}) var(--role-wash), var(--background))`,
    } as CSSProperties
}
