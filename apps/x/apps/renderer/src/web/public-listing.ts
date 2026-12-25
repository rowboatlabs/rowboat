import type { spaces } from '@x/shared'

// What a public space's page has loaded (public-space.tsx, 2026-12-25), and how a poll joins it.

export type Listing = { space: spaces.PublicSpace; root?: spaces.PublicMessage; messages: spaces.PublicMessage[]; hasMore: boolean }

/** The newest page over what is on screen: kept where they meet, replaced where too much was said in between. */
export function mergeNewest(shown: Listing | null, newest: Listing): Listing {
    const from = newest.messages[0]?.offset
    if (!shown || from === undefined || !shown.messages.some((m) => m.offset >= from)) return newest
    const older = shown.messages.filter((m) => m.offset < from)
    return { ...newest, messages: [...older, ...newest.messages], hasMore: older.length > 0 ? shown.hasMore : newest.hasMore }
}
