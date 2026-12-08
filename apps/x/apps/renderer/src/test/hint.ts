// A control's hint, which the kit's buttons carry as aria-description beside
// their tooltip (2026-12-08, kit page pieces). The tooltip itself renders only
// on hover or focus, and the testing library's description query does not read
// aria-description yet, so tests find a control by its hint here.
export function queryByHint(text: string): HTMLElement | null {
    return [...document.querySelectorAll<HTMLElement>('[aria-description]')].find((el) => el.getAttribute('aria-description') === text) ?? null
}

export function byHint(text: string): HTMLElement {
    const found = queryByHint(text)
    if (!found) throw new Error(`No control with the hint "${text}"`)
    return found
}
