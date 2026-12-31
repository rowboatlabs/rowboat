import { useState } from 'react'
import type { spaces } from '@x/shared'
import { AGENT_ROLE_LABEL_MAX, SPECIALIZATION_LIMIT } from '@x/shared/dist/spaces.js'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'

const suggestions = {
    engineering: ['Backend', 'Frontend', 'Full Stack', 'Mobile', 'AI/ML', 'Security', 'Infrastructure'],
    'code-review': ['QA', 'Automation', 'Performance', 'Security'],
    devops: ['Infrastructure', 'Cloud', 'SRE', 'CI/CD'],
    product: ['Strategy', 'Discovery', 'Analytics'],
    research: ['Market', 'Technical', 'Competitive'],
    data: ['Analytics', 'Data Engineering', 'Data Science'],
    growth: ['SEO', 'Content', 'Paid Ads', 'Social'],
    sales: ['Outbound', 'Inbound', 'Enterprise'],
    support: ['Technical Support', 'Onboarding', 'Customer Success'],
    'chief-of-staff': ['Planning', 'Operations', 'Communications'],
} satisfies Record<spaces.AgentRoleId, string[]>

const customSuggestions = new Map([
    ['design', ['UI', 'UX', 'Branding', 'Motion']],
    ['qa', ['Automation', 'Manual Testing', 'Performance']],
])

export function SpecializationFields({ role, onChange }: { role: spaces.AgentRole; onChange: (labels: string[]) => void }) {
    const [draft, setDraft] = useState('')
    const labels = role.specializations ?? []
    const options = role.preset ? suggestions[role.preset] : customSuggestions.get(role.label.toLowerCase()) ?? []
    const full = labels.length >= SPECIALIZATION_LIMIT
    const available = (value: string) => value && !labels.some(label => label.toLowerCase() === value.toLowerCase())
    const next = draft.trim().replace(/\s+/g, ' ')
    const add = (value: string) => {
        if (full || !available(value)) return
        onChange([...labels, value])
        setDraft('')
    }
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">Specializations <span className="text-muted-foreground">{labels.length}/{SPECIALIZATION_LIMIT}</span></legend>
            <div className="flex flex-wrap gap-1">
                {labels.map(label => (
                    <Button key={label} size="sm" pill aria-label={`Remove ${label}`} onClick={() => onChange(labels.filter(item => item !== label))}>
                        {label} ×
                    </Button>
                ))}
                {!full && options.filter(available).map(label => (
                    <Button key={label} size="sm" pill variant="outline" onClick={() => add(label)}>{label}</Button>
                ))}
            </div>
            {!full && (
                <div className="flex items-center gap-2">
                    <Input aria-label="Custom specialization" placeholder="Add your own" maxLength={AGENT_ROLE_LABEL_MAX}
                        value={draft} onChange={event => setDraft(event.target.value)}
                        onKeyDown={event => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.preventDefault()
                                add(next)
                            }
                        }} />
                    <Button size="sm" variant="outline" disabled={!available(next)} onClick={() => add(next)}>Add</Button>
                </div>
            )}
        </fieldset>
    )
}
