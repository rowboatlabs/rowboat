// Chart series take the theme's data palette in fixed slot order (2026-12-07,
// "consistent-ui" in rowboat). recharts draws SVG, which resolves var()
// itself, so a theme switch needs no re-render. Shared by the chat's charts
// (components/chart-renderer.tsx) and the notes chart block.
export const CHART_SERIES = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)']
