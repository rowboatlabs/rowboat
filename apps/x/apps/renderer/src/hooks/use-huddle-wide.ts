import { useEffect, useState } from 'react'

// Full view (2026-11-25, the user: "add an option to maximise that huddle
// into full view"): past this width the huddle window lays the call out in
// two panels. Read from the window's own width, so maximizing from the green
// button or a title-bar double-click looks the same as the expand button.
const WIDE_PX = 880

export function useHuddleWide(): boolean {
    const [wide, setWide] = useState(() => window.innerWidth >= WIDE_PX)
    useEffect(() => {
        const onResize = () => setWide(window.innerWidth >= WIDE_PX)
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
    }, [])
    return wide
}
