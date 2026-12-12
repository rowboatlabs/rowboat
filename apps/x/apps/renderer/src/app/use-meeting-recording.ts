import { useCallback, useEffect, useRef, useState } from 'react'
import type { useMeetingTranscription, CalendarEventMeta } from '@/hooks/useMeetingTranscription'
import { splitFrontmatter } from '@/lib/frontmatter'
import { isMac } from '@/lib/shortcuts'
import { sayFailed } from '@/lib/say-failed'
import * as analytics from '@/lib/analytics'

// Recording a meeting (moved out of App.tsx, 2026-12-12, "splitting App.tsx"
// step 1): start and stop, the screen-recording permission check, writing the
// notes from the transcript once it stops, and the calendar block's "join
// meeting & take notes".

export function useMeetingRecording({ meetingTranscription, handleVoiceNoteCreated }: {
  meetingTranscription: ReturnType<typeof useMeetingTranscription>
  /** Open (or refresh) the note a recording writes into. */
  handleVoiceNoteCreated: (notePath: string) => Promise<void>
}) {
  const meetingNotePathRef = useRef<string | null>(null)
  const meetingRecordingStartedAtMsRef = useRef<number | null>(null)
  const pendingCalendarEventRef = useRef<CalendarEventMeta | undefined>(undefined)
  const [meetingSummarizing, setMeetingSummarizing] = useState(false)
  const [showMeetingPermissions, setShowMeetingPermissions] = useState(false)
  const [recordingMeetingSource, setRecordingMeetingSource] = useState<string | null>(null)

  const [checkingPermission, setCheckingPermission] = useState(false)

  const startMeetingNow = useCallback(async () => {
    const calEvent = pendingCalendarEventRef.current
    pendingCalendarEventRef.current = undefined
    setRecordingMeetingSource(calEvent?.source ?? null)
    const notePath = await meetingTranscription.start(calEvent)
    if (notePath) {
      meetingRecordingStartedAtMsRef.current = performance.now()
      analytics.meetingRecordingStarted(Boolean(calEvent))
      meetingNotePathRef.current = notePath
      await handleVoiceNoteCreated(notePath)
    }
  }, [meetingTranscription, handleVoiceNoteCreated])

  const handleCheckPermissionAndRetry = useCallback(async () => {
    setCheckingPermission(true)
    try {
      const { granted } = await window.ipc.invoke('meeting:checkScreenPermission', null)
      if (granted) {
        setShowMeetingPermissions(false)
        await startMeetingNow()
      }
    } finally {
      setCheckingPermission(false)
    }
  }, [startMeetingNow])

  const handleOpenScreenRecordingSettings = useCallback(async () => {
    await window.ipc.invoke('meeting:openScreenRecordingSettings', null)
  }, [])

  const handleToggleMeeting = useCallback(async () => {
    if (meetingTranscription.state === 'recording') {
      await meetingTranscription.stop()
      const recordingStartedAt = meetingRecordingStartedAtMsRef.current
      meetingRecordingStartedAtMsRef.current = null
      analytics.meetingRecordingStopped(recordingStartedAt != null ? (performance.now() - recordingStartedAt) / 1000 : 0)
      setRecordingMeetingSource(null)

      // Read the final transcript and generate meeting notes via LLM
      const notePath = meetingNotePathRef.current
      if (notePath) {
        setMeetingSummarizing(true)
        try {
          const result = await window.ipc.invoke('workspace:readFile', { path: notePath, encoding: 'utf8' })
          const fileContent = result.data
          if (fileContent && fileContent.trim()) {
            // Extract meeting start time and calendar event from frontmatter
            const dateMatch = fileContent.match(/^date:\s*"(.+)"$/m)
            const meetingStartTime = dateMatch?.[1]
            // If a calendar event was linked, pass it directly so the summarizer
            // skips scanning and uses this event for attendee/title info.
            const calEventMatch = fileContent.match(/^calendar_event:\s*'(.+)'$/m)
            const calendarEventJson = calEventMatch?.[1]?.replace(/''/g, "'")
            const { notes } = await window.ipc.invoke('meeting:summarize', { transcript: fileContent, meetingStartTime, calendarEventJson })
            if (notes) {
              // Prepend meeting notes above the existing transcript block
              const { raw: fm, body } = splitFrontmatter(fileContent)
              const fmTitleMatch = fileContent.match(/^title:\s*(.+)$/m)
              const noteTitle = fmTitleMatch?.[1]?.trim() || 'Meeting Notes'
              const cleanedNotes = notes.replace(/^#{1,2}\s+.+\n+/, '')
              // Extract the existing transcript block and preserve it as-is
              const transcriptBlockMatch = body.match(/(```transcript\n[\s\S]*?\n```)/)
              const transcriptBlock = transcriptBlockMatch?.[1] || ''
              const newBody = `# ${noteTitle}\n\n` + cleanedNotes + (transcriptBlock ? '\n\n' + transcriptBlock : '')
              const newContent = fm ? `${fm}\n${newBody}` : newBody
              await window.ipc.invoke('workspace:writeFile', {
                path: notePath,
                data: newContent,
                opts: { encoding: 'utf8' },
              })
              // Refresh the file view
              await handleVoiceNoteCreated(notePath)
              // Notes are done — bring Rowboat to the foreground on the
              // finished note (the post-call "redirect"). The notification
              // below is background-only, so it only fires if the focus
              // grab didn't take.
              void window.ipc.invoke('app:focusMainWindow', null).catch(() => {})
              void window.ipc
                .invoke('meeting:notifyNotesReady', { notePath, title: noteTitle })
                .catch(() => { /* notification is best-effort */ })
            }
          }
        } catch (err) {
          analytics.meetingSummarizeFailed()
          sayFailed('Could not write the meeting notes', err)
        }
        setMeetingSummarizing(false)
        meetingNotePathRef.current = null
      }
    } else if (meetingTranscription.state === 'idle') {
      // On macOS, check screen recording permission before starting
      if (isMac) {
        const result = await window.ipc.invoke('meeting:checkScreenPermission', null)
        console.log('[meeting] Permission check result:', result)
        if (!result.granted) {
          setShowMeetingPermissions(true)
          return
        }
      }
      await startMeetingNow()
    }
  }, [meetingTranscription, handleVoiceNoteCreated, startMeetingNow])
  // The calendar block's listener (below) is registered once; it calls the latest toggle.
  const toggleRef = useRef(handleToggleMeeting)
  toggleRef.current = handleToggleMeeting

  // Listen for calendar block "join meeting & take notes" events
  useEffect(() => {
    const handler = () => {
      // Read calendar event data set by the calendar block on window
      const pending = window.__pendingCalendarEvent
      window.__pendingCalendarEvent = undefined
      if (pending) {
        pendingCalendarEventRef.current = {
          summary: pending.summary,
          start: pending.start,
          end: pending.end,
          location: pending.location,
          htmlLink: pending.htmlLink,
          conferenceLink: pending.conferenceLink,
          source: pending.source,
        }
      }
      // Use the same toggle flow — it will pick up pendingCalendarEventRef
      void toggleRef.current()
    }
    window.addEventListener('calendar-block:join-meeting', handler)
    return () => window.removeEventListener('calendar-block:join-meeting', handler)
  }, [])

  return {
    meetingSummarizing, showMeetingPermissions, setShowMeetingPermissions, recordingMeetingSource, checkingPermission,
    startMeetingNow, handleCheckPermissionAndRetry, handleOpenScreenRecordingSettings, handleToggleMeeting,
  }
}
