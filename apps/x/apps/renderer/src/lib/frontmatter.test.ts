import { describe, expect, it } from 'vitest'
import {
  buildFrontmatter,
  extractAllFrontmatterValues,
  joinFrontmatter,
  splitFrontmatter,
} from './frontmatter'

describe('frontmatter with Windows line endings', () => {
  it('keeps every property after adding one and adds no blank line before the body', () => {
    const note =
      '---\r\ntitle: Weekly sync\r\ntype: note\r\ntags:\r\n  - alpha\r\n  - beta\r\ndate: 2024-01-15\r\n---\r\nLine one\r\nLine two'

    const { raw, body } = splitFrontmatter(note)
    const fields = extractAllFrontmatterValues(raw)
    expect(fields).toEqual({
      title: 'Weekly sync',
      type: 'note',
      tags: ['alpha', 'beta'],
      date: '2024-01-15',
    })

    fields.status = 'active'
    const saved = joinFrontmatter(buildFrontmatter(fields, raw), body)
    const reparsed = splitFrontmatter(saved)

    expect(extractAllFrontmatterValues(reparsed.raw)).toEqual({
      title: 'Weekly sync',
      type: 'note',
      tags: ['alpha', 'beta'],
      date: '2024-01-15',
      status: 'active',
    })
    expect(reparsed.body).toBe(body)
    expect(saved.endsWith('---\nLine one\r\nLine two')).toBe(true)
  })

  it('keeps a structured live block on save', () => {
    const note =
      '---\r\ntitle: Standup\r\nlive:\r\n  status: active\r\n  agenda:\r\n    - one\r\n    - two\r\n---\r\nBody'

    const { raw, body } = splitFrontmatter(note)
    const fields = extractAllFrontmatterValues(raw)
    expect(fields).toEqual({ title: 'Standup' })

    fields.owner = 'team'
    const saved = joinFrontmatter(buildFrontmatter(fields, raw), body)

    expect(saved).toContain('live:\n  status: active\n  agenda:\n    - one\n    - two')
    expect(saved).toContain('title: Standup')
    expect(saved).toContain('owner: team')
  })

  it('round trips an LF note byte for byte through split and join', () => {
    const note = '---\ntitle: Hello\ntype: note\n---\nBody line\n\nSecond paragraph'
    const { raw, body } = splitFrontmatter(note)
    expect(joinFrontmatter(raw, body)).toBe(note)
  })
})
