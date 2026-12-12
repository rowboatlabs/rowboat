// The huddle orb's metals (2026-12-11, #1634; Gagan in rowboat: "more variety, premium metallic
// colours"): sixteen metals and jewel tones, so two agents rarely share one. Shared since
// 2026-12-12 so the phone's orb takes the same metal as the desktop's, rather than the avatar hue.
// The shader's own light, tuned by eye: artwork, not the app's colours (2026-12-07, "consistent-ui"
// in rowboat). `drift` is a deeper tone of the same metal, so the silk reads as one material
// rather than two colours.

type Rgb = readonly [number, number, number]
/** `silk`: the orb's colour, and the one that drifts through it. Each channel 0 to 1. */
export type AgentTint = { silk: Rgb; drift: Rgb }

export const ORB_TINTS: readonly AgentTint[] = [
    { silk: [0.95, 0.74, 0.32], drift: [0.78, 0.5, 0.18] },   // gold
    { silk: [0.93, 0.6, 0.55], drift: [0.78, 0.42, 0.48] },   // rose gold
    { silk: [0.9, 0.5, 0.3], drift: [0.68, 0.3, 0.2] },       // copper
    { silk: [0.94, 0.85, 0.68], drift: [0.76, 0.64, 0.48] },  // champagne
    { silk: [0.84, 0.87, 0.92], drift: [0.6, 0.67, 0.8] },    // platinum
    { silk: [0.5, 0.56, 0.64], drift: [0.32, 0.38, 0.5] },    // gunmetal
    { silk: [0.48, 0.66, 0.9], drift: [0.56, 0.5, 0.86] },    // titanium
    { silk: [0.24, 0.44, 0.94], drift: [0.36, 0.28, 0.82] },  // sapphire
    { silk: [0.2, 0.66, 0.76], drift: [0.16, 0.42, 0.66] },   // cobalt teal
    { silk: [0.22, 0.72, 0.5], drift: [0.1, 0.5, 0.44] },     // emerald
    { silk: [0.58, 0.78, 0.62], drift: [0.38, 0.6, 0.56] },   // jade
    { silk: [0.64, 0.44, 0.9], drift: [0.44, 0.3, 0.78] },    // amethyst
    { silk: [0.86, 0.22, 0.34], drift: [0.62, 0.12, 0.38] },  // ruby
    { silk: [0.76, 0.58, 0.34], drift: [0.56, 0.38, 0.22] },  // bronze
    { silk: [0.92, 0.5, 0.76], drift: [0.7, 0.36, 0.78] },    // orchid
    { silk: [0.46, 0.46, 0.52], drift: [0.58, 0.52, 0.66] },  // graphite
]

/** Which of the orb's metals is this agent's: its own hash, so it does not follow the avatar colour (2026-12-11). */
export function orbTintIndex(agentId: string): number {
    let hash = 0x811c9dc5
    for (let i = 0; i < agentId.length; i++) hash = Math.imul(hash ^ agentId.charCodeAt(i), 0x01000193)
    return (hash >>> 0) % ORB_TINTS.length
}

export const agentTint = (agentId: string): AgentTint => ORB_TINTS[orbTintIndex(agentId)]!
