import { useState, useCallback, useRef, useEffect } from 'react'
import { ChevronRight, X, Plus } from 'lucide-react'
import { extractAllFrontmatterValues, buildFrontmatter } from '@/lib/frontmatter'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Reveal } from '@/components/kit/reveal'

interface FrontmatterPropertiesProps {
  raw: string | null
  onRawChange: (raw: string | null) => void
  editable?: boolean
}

type FieldEntry = { key: string; value: string | string[] }

function fieldsFromRaw(raw: string | null): FieldEntry[] {
  const record = extractAllFrontmatterValues(raw)
  return Object.entries(record).map(([key, value]) => ({ key, value }))
}

function fieldsToRaw(fields: FieldEntry[], preserveRaw: string | null): string | null {
  const record: Record<string, string | string[]> = {}
  for (const { key, value } of fields) {
    if (key.trim()) record[key.trim()] = value
  }
  return buildFrontmatter(record, preserveRaw)
}

export function FrontmatterProperties({ raw, onRawChange, editable = true }: FrontmatterPropertiesProps) {
  const [expanded, setExpanded] = useState(false)
  const [fields, setFields] = useState<FieldEntry[]>(() => fieldsFromRaw(raw))
  const [editingNewKey, setEditingNewKey] = useState(false)
  const newKeyRef = useRef<HTMLInputElement>(null)
  const lastCommittedRaw = useRef(raw)

  // Sync local fields when raw changes externally (e.g. tab switch)
  useEffect(() => {
    if (raw !== lastCommittedRaw.current) {
      setFields(fieldsFromRaw(raw))
      lastCommittedRaw.current = raw
    }
  }, [raw])

  useEffect(() => {
    if (editingNewKey && newKeyRef.current) {
      newKeyRef.current.focus()
    }
  }, [editingNewKey])

  const commit = useCallback((updated: FieldEntry[]) => {
    // Use the latest raw seen as the preserve-source so structured keys
    // (like `live:`) survive a round-trip through this UI.
    const newRaw = fieldsToRaw(updated, raw ?? lastCommittedRaw.current)
    lastCommittedRaw.current = newRaw
    onRawChange(newRaw)
  }, [onRawChange, raw])

  // For scalar fields: update local state immediately, commit on blur
  const updateLocalValue = useCallback((index: number, newValue: string) => {
    setFields(prev => {
      const next = [...prev]
      next[index] = { ...next[index], value: newValue }
      return next
    })
  }, [])

  const commitField = useCallback((_index: number) => {
    setFields(prev => {
      commit(prev)
      return prev
    })
  }, [commit])

  // For array fields and structural changes: update + commit immediately
  const updateAndCommit = useCallback((updater: (prev: FieldEntry[]) => FieldEntry[]) => {
    setFields(prev => {
      const next = updater(prev)
      commit(next)
      return next
    })
  }, [commit])

  const removeField = useCallback((index: number) => {
    updateAndCommit(prev => prev.filter((_, i) => i !== index))
  }, [updateAndCommit])

  const addField = useCallback((key: string) => {
    const trimmed = key.trim()
    if (!trimmed) return
    if (fields.some(f => f.key === trimmed)) return
    updateAndCommit(prev => [...prev, { key: trimmed, value: '' }])
    setEditingNewKey(false)
  }, [fields, updateAndCommit])

  const count = fields.length

  return (
    <div className="frontmatter-properties">
      <RowButton
        className="flex items-center gap-1 px-3 py-1 text-sm text-muted-foreground select-none"
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight
          size={14}
          className={`frontmatter-chevron ${expanded ? 'expanded' : ''}`}
        />
        <span className="frontmatter-label">
          Properties{count > 0 ? ` (${count})` : ''}
        </span>
      </RowButton>

      {expanded && (
        <div className="frontmatter-fields">
          {fields.map((field, index) => (
            <div data-reveal-host="" key={`${field.key}-${index}`} className="frontmatter-row">
              <span className="frontmatter-key" title={field.key}>
                {field.key}
              </span>
              <div className="frontmatter-value-area">
                {Array.isArray(field.value) ? (
                  <ArrayField
                    value={field.value}
                    editable={editable}
                    onChange={(v) => updateAndCommit(prev => {
                      const next = [...prev]
                      next[index] = { ...next[index], value: v }
                      return next
                    })}
                  />
                ) : (
                  <Input
                    variant="inline"
                    size="xs"
                    className={editable ? undefined : 'cursor-default'}
                    value={field.value}
                    readOnly={!editable}
                    onChange={(e) => updateLocalValue(index, e.target.value)}
                    onBlur={() => commitField(index)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur()
                      }
                    }}
                  />
                )}
              </div>
              {editable && (
                <Reveal asChild>
                  <IconButton
                    variant="destructive-ghost"
                    size="xs"
                    onClick={() => removeField(index)}
                    label="Remove property"
                    tooltip="Remove property"
                  >
                    <X size={12} />
                  </IconButton>
                </Reveal>
              )}
            </div>
          ))}

          {editable && (
            editingNewKey ? (
              <div className="frontmatter-row frontmatter-new-row">
                <Input
                  ref={newKeyRef}
                  variant="inline"
                  size="xs"
                  className="w-[110px] shrink-0"
                  placeholder="Property name"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      addField(e.currentTarget.value)
                    } else if (e.key === 'Escape') {
                      setEditingNewKey(false)
                    }
                  }}
                  onBlur={(e) => {
                    if (e.currentTarget.value.trim()) {
                      addField(e.currentTarget.value)
                    } else {
                      setEditingNewKey(false)
                    }
                  }}
                />
              </div>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                className="mt-0.5"
                onClick={() => setEditingNewKey(true)}
              >
                <Plus size={12} />
                <span>Add property</span>
              </Button>
            )
          )}
        </div>
      )}
    </div>
  )
}

function ArrayField({
  value,
  editable,
  onChange,
}: {
  value: string[]
  editable: boolean
  onChange: (v: string[]) => void
}) {
  const removeItem = (index: number) => {
    onChange(value.filter((_, i) => i !== index))
  }

  const addItem = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    onChange([...value, trimmed])
  }

  return (
    <div className="frontmatter-array">
      {value.map((item, i) => (
        <span key={i} className="frontmatter-chip">
          <span className="frontmatter-chip-text">{item}</span>
          {editable && (
            <IconButton
              size="xs"
              className="ml-0.5"
              onClick={() => removeItem(i)}
              label={`Remove ${item}`}
            >
              <X size={10} />
            </IconButton>
          )}
        </span>
      ))}
      {editable && (
        <Input
          variant="bare"
          className="w-[60px] text-sm"
          placeholder="Add..."
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              addItem(e.currentTarget.value)
              e.currentTarget.value = ''
            } else if (e.key === 'Backspace' && !e.currentTarget.value && value.length > 0) {
              removeItem(value.length - 1)
            }
          }}
          onBlur={(e) => {
            if (e.currentTarget.value.trim()) {
              addItem(e.currentTarget.value)
              e.currentTarget.value = ''
            }
          }}
        />
      )}
    </div>
  )
}
