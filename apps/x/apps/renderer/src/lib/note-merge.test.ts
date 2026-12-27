import { describe, expect, it } from 'vitest'
import { mergeLines, mergeNote } from './note-merge'

const lines = (...l: string[]) => l.join('\n')

describe('merging a note by line', () => {
  it.each([
    ['edits in different places', 'a\n\nb\n\nc', 'a!\n\nb\n\nc', 'a\n\nb\n\nc!', 'a!\n\nb\n\nc!'],
    ['edits on neighbouring lines', '- a\n- b', '- a!\n- b', '- a\n- b!', '- a!\n- b!'],
    ['the same line: the user wins', 'a\nb', 'a\nmine', 'a\ntheirs', 'a\nmine'],
    ['a run of lines where only one clashes', '- [ ] a\n- [ ] b\n- [ ] c', '- [ ] a\n- [ ] b!\n- [ ] c', '- [x] a\n- [x] b\n- [x] c', '- [x] a\n- [ ] b!\n- [x] c'],
    ['typing on the last line while text is appended', 'a', 'a more', 'a\n\nagent', 'a more\n\nagent'],
    ['the same, in a file that ends in a newline', 'a\n', 'a more', 'a\nagent\n', 'a more\nagent'],
    ['both appending', 'a', 'a\n\nmine', 'a\n\ntheirs', 'a\n\nmine\n\ntheirs'],
    ['both adding the same', 'a\nz', 'a\nsame\nz', 'a\nsame\nz', 'a\nsame\nz'],
    ['the user deleting what the agent left alone', 'a\nb\nc', 'a\nc', 'a\nb\nc\nd', 'a\nc\nd'],
    ['the user deleting a line the agent changed', 'a\nb\nc', 'a\nc', 'a\nb!\nc', 'a\nc'],
    ['the agent deleting a line the user changed', 'a\nb\nc', 'a\nb!\nc', 'a\nc', 'a\nb!\nc'],
    ['a line the editor only re-spaced', 'a  \nb', 'a\nb!', 'a, by the agent\nb', 'a, by the agent\nb!'],
  ])('%s', (_, base, mine, theirs, merged) => {
    expect(mergeLines(base, mine, theirs)).toBe(merged)
  })

  it('loses no line either side added, wherever they were added', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    for (let round = 0; round < 500; round++) {
      const base = Array.from({ length: 1 + random(12) }, (_, i) => `line ${i}`)
      const add = (who: string) => {
        const next = [...base]
        for (let i = 0; i <= random(3); i++) next.splice(random(next.length + 1), 0, `${who} ${i}`)
        return next
      }
      const mine = add('mine')
      const theirs = add('theirs')
      const merged = mergeLines(lines(...base), lines(...mine), lines(...theirs)).split('\n')
      expect(merged.filter((l) => !l.startsWith('theirs'))).toEqual(mine)
      expect(merged.filter((l) => !l.startsWith('mine'))).toEqual(theirs)
    }
  })
})

describe('merging a whole note', () => {
  it('merges properties line by line, apart from the body', () => {
    expect(mergeNote('---\na: 1\nb: 1\n---\nx', '---\na: 2\nb: 1\n---\nx', '---\na: 1\nb: 2\n---\nx\n\ny')).toBe('---\na: 2\nb: 2\n---\nx\n\ny')
  })
  it('never ends up with two frontmatter blocks', () => {
    expect(mergeNote('x', '---\na: 1\n---\nx', '---\nb: 1\n---\nx')).toBe('---\na: 1\n---\nx')
  })
})
