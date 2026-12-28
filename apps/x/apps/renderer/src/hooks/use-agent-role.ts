import { useCallback, useState } from 'react'
import type { spaces } from '@x/shared'
import { CUSTOM_ROLE_COLOR, agentRolePreset, presetRole } from '@x/shared/dist/spaces.js'

// A new or edited agent's role (2026-12-25, plans/agent-roles-onboarding.md):
// the preset or Custom, its label's color, and a custom label.

/** A preset's id, or Custom; null until picked. */
export type RoleChoice = spaces.AgentRoleId | 'custom'

/** The form's role, its label's color and a custom label. `reset` sets them to a saved role, or none. */
export function useAgentRole(initial?: spaces.AgentRole) {
    const [specializations, setSpecializations] = useState<string[]>(initial?.specializations ?? [])
    const [template, setTemplate] = useState(!!initial?.template)
    const [choice, setChoice] = useState<RoleChoice | null>(initial ? initial.preset ?? 'custom' : null)
    const [color, setColor] = useState<spaces.RoleColor>(initial?.color ?? CUSTOM_ROLE_COLOR)
    const [customLabel, setCustomLabel] = useState(initial && !initial.preset ? initial.label : '')
    const preset = choice && choice !== 'custom' ? agentRolePreset(choice) : null
    const pick = useCallback((next: RoleChoice | null) => {
        if (next === choice) return
        setSpecializations([])
        setTemplate(false)
        setChoice(next)
        setColor(next && next !== 'custom' ? agentRolePreset(next).color : CUSTOM_ROLE_COLOR)
        if (next !== 'custom') setCustomLabel('')
    }, [choice])
    const reset = useCallback((to?: spaces.AgentRole) => {
        setSpecializations(to?.specializations ?? [])
        setTemplate(!!to?.template)
        setChoice(to ? to.preset ?? 'custom' : null)
        setColor(to?.color ?? CUSTOM_ROLE_COLOR)
        setCustomLabel(to && !to.preset ? to.label : '')
    }, [])
    /** What the agent is saved with: a preset's label, a custom one, or none. */
    const role: spaces.AgentRole | undefined = preset ? presetRole(preset.id, color) : choice === 'custom' && customLabel.trim() ? { label: customLabel.trim(), color, ...(template ? { template: true } : {}) } : undefined
    if (role && specializations.length) role.specializations = specializations
    return { setSpecializations, template, setTemplate, choice, pick, reset, preset, color, setColor, customLabel, setCustomLabel, role }
}
export type AgentRoleState = ReturnType<typeof useAgentRole>
