// Deterministic hue/pattern assignment shared by the "My apps" grid and
// the catalog grid, so both render the same card visual language. The hues
// are the theme's eight identity roles, taken in turn (2026-12-07, theme
// migration), so the cards follow styles/theme.css.

export type CardTheme = { hue: string; hueInk: string; glow: string }

// Ordered so the first five keep roughly the hues the grid had before.
const HUES = [6, 2, 7, 4, 3, 8, 1, 5]
const THEMES: CardTheme[] = HUES.map((n) => ({
  hue: `var(--identity-${n})`,
  hueInk: `var(--identity-${n}-ink)`,
  glow: `color-mix(in srgb, var(--identity-${n}) 42%, transparent)`,
}))
const PATTERNS = ['dots', 'grid', 'diagonal', 'radial', 'waves', 'mesh', 'cross', 'rings', 'zigzag', 'plus', 'checker', 'beams']

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

export const themeForIndex = (i: number): CardTheme => THEMES[i % THEMES.length]
export const patternFor = (id: string): string => PATTERNS[hash(id + '·pat') % PATTERNS.length]
