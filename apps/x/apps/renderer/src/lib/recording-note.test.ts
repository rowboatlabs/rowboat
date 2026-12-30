import { describe, expect, it } from 'vitest'
import { withMeetingNotes, withTranscript } from './recording-note'

const block = (text: string) => '```transcript\n' + JSON.stringify({ transcript: text }) + '\n```'

describe('the parts of a note a recording writes', () => {
  it('replaces only the transcript, whatever was said', () => {
    expect(withTranscript(`# A\n\nmine\n\n${block('one')}\n\nbelow`, block('$& $1 ```'))).toBe(`# A\n\nmine\n\n${block('$& $1 ```')}\n\nbelow`)
    expect(withTranscript(`# A\n\n${block('$& $1 ```')}\n\nbelow`, block('two'))).toBe(`# A\n\n${block('two')}\n\nbelow`)
  })
  it('puts a removed transcript back at the end', () => {
    expect(withTranscript('# A\n\nmine\n', block('one'))).toBe(`# A\n\nmine\n\n${block('one')}`)
  })
  it('puts meeting notes above the transcript, or at the end without one', () => {
    expect(withMeetingNotes(`# A\n\nmine\n\n${block('one')}`, 'Notes\n')).toBe(`# A\n\nmine\n\nNotes\n\n${block('one')}`)
    expect(withMeetingNotes('# A\n\nmine\n', 'Notes\n')).toBe('# A\n\nmine\n\nNotes')
  })
})
