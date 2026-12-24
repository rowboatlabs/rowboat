import { useSyncExternalStore } from 'react'

// Experiments (2026-12-24, "Home" in rowboat, Arjun: "in the sidebar create a
// button called Experiments and add 'Session in sidebar' and 'Home row' under
// it so individual users can enable or disable (disabled by default)"). Each
// is one switch on this device, for every org, off until its person turns it
// on. The Sessions tab's switch is older and stays with its code
// (spaces-session-mute.ts); the rail's Experiments button shows both.
const HOME_ROW_KEY = 'spaces:home-row'
const listeners = new Set<() => void>()
let homeRowOn: boolean | undefined

export function homeRowEnabled(): boolean {
    if (homeRowOn === undefined) {
        try { homeRowOn = window.localStorage.getItem(HOME_ROW_KEY) === '1' } catch { homeRowOn = false }
    }
    return homeRowOn
}

export function setHomeRowEnabled(next: boolean): void {
    homeRowOn = next
    try {
        if (next) window.localStorage.setItem(HOME_ROW_KEY, '1')
        else window.localStorage.removeItem(HOME_ROW_KEY)
    } catch { /* Storage unavailable: the switch holds for this visit. */ }
    for (const l of listeners) l()
}

export function useHomeRowEnabled(): boolean {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
        },
        homeRowEnabled,
    )
}
