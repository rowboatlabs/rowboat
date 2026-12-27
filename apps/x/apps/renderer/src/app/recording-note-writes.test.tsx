import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => [], on: () => () => {}, send: () => {} } })
vi.mock('@/lib/analytics', () => ({ meetingRecordingStarted: vi.fn(), meetingRecordingStopped: vi.fn(), meetingSummarizeFailed: vi.fn() }))
vi.mock('@/hooks/useRowboatAccount', () => ({ useRowboatAccount: () => ({ refresh: async () => null }) }))
vi.mock('@/hooks/use-rowboat-config', () => ({ fetchRowboatConfig: async () => null }))
vi.mock('@/lib/deepgram-finalize', () => ({ finalizeDeepgramStream: async () => {} }))

import { VoiceNoteButton } from '@/components/voice-note-button'
import { TooltipProvider } from '@/components/kit/tooltip'
import { useMeetingTranscription } from '@/hooks/useMeetingTranscription'
import { useMeetingRecording } from './use-meeting-recording'

// A recording writes to its note while the user takes notes in it (2026-12-27,
// safe note saves). The disk below keeps the etag promise core's writeFile makes.

let disk: Map<string, { data: string; rev: number; mtimeMs: number }>
let rev = 0
/** Runs once, just before the next write reaches the disk. */
let beforeWrite: (() => void) | null
let summarize: () => Promise<{ notes: string }>

const put = (path: string, data: string) => { disk.set(path, { data, rev: ++rev, mtimeMs: Date.now() }) }
/** A rename, a move, or a folder's rename, from the app or from outside it. The file keeps its mtime. */
const rename = (from: string, to: string) => { disk.set(to, disk.get(from)!); disk.delete(from) }
const text = (path: string) => disk.get(path)!.data
const etag = (path: string) => `${disk.get(path)!.rev}`
/** What an editor save does: the user's words go into the file. */
const userTypes = (path: string, from: string, to: string) => {
  expect(text(path)).toContain(from)
  put(path, text(path).replace(from, () => to))
}

const invoke = vi.fn(async (channel: string, args: { path: string; data: string; opts?: { encoding?: string; expectedEtag?: string } }): Promise<unknown> => {
  switch (channel) {
    case 'workspace:readFile':
      if (args.path === 'config/deepgram.json') return { data: '{"apiKey":"k"}', etag: '0' }
      if (!disk.has(args.path)) throw new Error('ENOENT: no such file or directory')
      return { data: text(args.path), etag: etag(args.path) }
    case 'workspace:readdir': return [...disk].filter(([path]) => path.startsWith(`${args.path}/`))
      .map(([path, { mtimeMs }]) => ({ path, name: path.split('/').pop(), kind: 'file', stat: { size: 1, mtimeMs } }))
    case 'workspace:exists': return { exists: disk.has(args.path) }
    case 'workspace:writeFile': {
      if (args.opts?.encoding === 'base64') return {}
      const hook = beforeWrite
      beforeWrite = null
      hook?.()
      const expected = args.opts?.expectedEtag
      if (expected && (!disk.has(args.path) || etag(args.path) !== expected)) throw new Error('File was modified (ETag mismatch)')
      put(args.path, args.data)
      return { etag: etag(args.path) }
    }
    case 'voice:getConfig': return { deepgram: { apiKey: 'k' } }
    case 'meeting:checkScreenPermission': return { granted: true }
    case 'meeting:summarize': return summarize()
  }
  return null
})

const track = { stop() {}, addEventListener() {}, readyState: 'live', muted: false }
const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }
const node = () => ({ connect() {}, disconnect() {} })
class FakeSocket {
  static OPEN = 1
  static last: FakeSocket
  readyState = 1
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  constructor() { FakeSocket.last = this; setTimeout(() => this.onopen?.(), 0) }
  send() {}
  close() {}
}
class FakeRecorder {
  static isTypeSupported = () => true
  state = 'recording'
  onstop: (() => Promise<void>) | null = null
  start() {}
  stop() { this.state = 'inactive'; void this.onstop?.() }
}

beforeEach(() => {
  disk = new Map()
  beforeWrite = null
  summarize = async () => ({ notes: '## Notes\n\n### Decisions\n\nSign on Friday.' })
  invoke.mockClear()
  shown.mockClear()
  ;(globalThis as { ipc?: unknown }).ipc = { invoke, on: () => () => {}, send: () => {} }
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('AudioContext', class {
    createMediaStreamSource = node
    createChannelMerger = node
    createScriptProcessor = node
    close() {}
  })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: async () => [], getUserMedia: async () => stream, getDisplayMedia: async () => stream,
  } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const say = (transcript: string, is_final = true) => act(() => {
  FakeSocket.last.onmessage?.({ data: JSON.stringify({ channel_index: [0], is_final, channel: { alternatives: [{ transcript }] } }) })
})
const TRANSCRIPT_WRITE = 1200

const shown = vi.fn(async (path: string) => { void path })

async function record() {
  const view = renderHook(() => {
    const meetingTranscription = useMeetingTranscription()
    return { ...useMeetingRecording({ meetingTranscription, handleVoiceNoteCreated: shown }), state: meetingTranscription.state }
  })
  await act(() => view.result.current.handleToggleMeeting())
  await waitFor(() => expect(view.result.current.state).toBe('recording'))
  return { path: [...disk.keys()][0], stop: () => act(() => view.result.current.handleToggleMeeting()) }
}

describe('a meeting note while the meeting is recorded', () => {
  it('keeps what the user writes as the transcript grows', async () => {
    const { path } = await record()
    say('Hello')
    await pause(TRANSCRIPT_WRITE)
    userTypes(path, '# Meeting Notes\n', '# Lease call\n\nAsk about parking.\n')
    say('everyone')
    // And again, just as the transcript is being written.
    beforeWrite = () => userTypes(path, 'parking.', 'parking and the deposit.')
    await pause(TRANSCRIPT_WRITE)
    expect(text(path)).toContain('# Lease call\n\nAsk about parking and the deposit.\n')
    expect(text(path)).toContain('{"transcript":"**You:** Hello everyone"}')
    expect(text(path).match(/```transcript/g)).toHaveLength(1)
  })

  it('puts the generated notes in without taking the user\'s out', async () => {
    const { path, stop } = await record()
    say('Hello')
    await pause(TRANSCRIPT_WRITE)
    userTypes(path, '# Meeting Notes\n', '# Meeting Notes\n\nAsk about parking.\n')
    const finish = summarize
    // The user goes on writing while the notes are generated.
    summarize = async () => { userTypes(path, 'parking.', 'parking. Done.'); return finish() }
    await stop()
    const body = text(path).split('\n---\n')[1]
    expect(body).toBe('\n# Meeting Notes\n\nAsk about parking. Done.\n\n### Decisions\n\nSign on Friday.\n\n```transcript\n{"transcript":"**You:** Hello"}\n```')
  })

  it('ends with the whole transcript when its last two writes overlap', async () => {
    const { path, stop } = await record()
    say('one')
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const write = invoke.getMockImplementation()!
    invoke.mockImplementationOnce(async (channel, args) => { await held; return write(channel, args) })
    await pause(TRANSCRIPT_WRITE)
    say('two')
    summarize = async () => ({ notes: '' })
    const stopping = stop()
    release()
    await stopping
    await pause(20)
    expect(text(path)).toContain('one two')
  })

  it('follows the note when it is renamed, and moved again as the notes are generated', async () => {
    const { path, stop } = await record()
    // Another note changed during the meeting, and a copy of its date in a note's text.
    put('knowledge/Notes/Plan.md', `---\ntype: note\n---\n${text(path).match(/^date:.*$/m)![0]}`)
    const other = text('knowledge/Notes/Plan.md')
    say('Hello')
    await pause(TRANSCRIPT_WRITE)
    rename(path, 'knowledge/Meetings/Lease call.md')
    say('everyone')
    await pause(TRANSCRIPT_WRITE)
    expect([...disk.keys()].sort()).toEqual(['knowledge/Meetings/Lease call.md', 'knowledge/Notes/Plan.md'])
    expect(text('knowledge/Meetings/Lease call.md')).toContain('Hello everyone')

    const finish = summarize
    summarize = async () => { rename('knowledge/Meetings/Lease call.md', 'knowledge/Home/Lease call.md'); return finish() }
    await stop()
    expect([...disk.keys()].sort()).toEqual(['knowledge/Home/Lease call.md', 'knowledge/Notes/Plan.md'])
    expect(text('knowledge/Home/Lease call.md')).toContain('Sign on Friday.')
    expect(text('knowledge/Notes/Plan.md')).toBe(other)
    expect(shown).toHaveBeenLastCalledWith('knowledge/Home/Lease call.md')
  })

  it('follows the note when it is renamed just as the transcript is written', async () => {
    const { path } = await record()
    say('Hello')
    beforeWrite = () => rename(path, 'knowledge/Lease call.md')
    await pause(TRANSCRIPT_WRITE)
    expect([...disk.keys()]).toEqual(['knowledge/Lease call.md'])
    expect(text('knowledge/Lease call.md')).toContain('Hello')
  })

  it('keeps the transcript when the note is deleted', async () => {
    const { path } = await record()
    disk.delete(path)
    say('Hello')
    await pause(TRANSCRIPT_WRITE)
    expect(text(path)).toContain('Hello')
  })
})

describe('a voice note while it is recorded and transcribed', () => {
  async function memo() {
    let transcribed: (transcript: string | null) => void = () => {}
    vi.stubGlobal('fetch', async () => {
      const transcript = await new Promise<string | null>((r) => { transcribed = r })
      return { ok: transcript !== null, json: async () => ({ results: { channels: [{ alternatives: [{ transcript }] }] } }) }
    })
    render(<TooltipProvider><VoiceNoteButton onNoteCreated={shown} /></TooltipProvider>)
    fireEvent.click(await screen.findByLabelText('New voice note'))
    const stop = await screen.findByLabelText('Stop recording')
    const path = [...disk.keys()][0]
    return {
      path,
      stop: async () => { fireEvent.click(stop); await waitFor(() => expect([...disk.values()].some((f) => f.data.includes('Recording in progress'))).toBe(false)); await pause(20) },
      transcribe: async (transcript: string | null) => { transcribed(transcript); await pause(20) },
    }
  }

  it('fills in the transcript around what the user wrote', async () => {
    const { path, stop, transcribe } = await memo()
    const recorded = text(path).match(/^recorded:.*$/m)![0]
    userTypes(path, '# Voice Memo', '# Parking')
    await stop()
    expect(text(path)).toContain('*Transcribing...*')
    userTypes(path, '# Parking', '# Parking\n\nFor Sam.')
    await transcribe('Call $& about $1.')
    expect(text(path)).toContain('# Parking\n\nFor Sam.\n\n## Transcript\n\nCall $& about $1.\n')
    expect(text(path)).toContain(recorded)
    expect(text(path)).not.toContain('Transcribing')
  })

  it('adds the transcript at the end if the user removed its placeholder', async () => {
    const { path, stop, transcribe } = await memo()
    userTypes(path, '## Transcript\n\n*Recording in progress...*\n', 'My own words.')
    await stop()
    await transcribe('Call Sam.')
    expect(text(path)).toMatch(/My own words\.\n\nCall Sam\.\n$/)
  })

  it('follows the note when it is renamed while recording and while transcribing', async () => {
    const { path, stop, transcribe } = await memo()
    rename(path, 'knowledge/Voice Memos/Parking.md')
    await stop()
    expect(text('knowledge/Voice Memos/Parking.md')).toContain('*Transcribing...*')
    rename('knowledge/Voice Memos/Parking.md', 'knowledge/Home/Parking.md')
    await transcribe('Call Sam.')
    expect([...disk.keys()]).toEqual(['knowledge/Home/Parking.md'])
    expect(text('knowledge/Home/Parking.md')).toContain('## Transcript\n\nCall Sam.\n')
    expect(shown).toHaveBeenLastCalledWith('knowledge/Home/Parking.md')
  })
})
