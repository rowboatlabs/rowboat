import { useEffect, useRef, useState } from 'react'
import { Mic, MicOff, Minimize2, MonitorUp, PhoneOff, Presentation, Square, User, Video, VideoOff } from 'lucide-react'

import { pttKey } from '@x/shared'

import { MascotFaceIcon, TalkingHead } from '@/components/talking-head'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import type { TTSState } from '@/hooks/useVoiceTTS'
import { isMac } from '@/lib/shortcut'
import { cn } from '@/lib/utils'

// Hold-to-talk key: right ⌘ on macOS, right Ctrl elsewhere. Naming the wrong
// key is worse than naming none — a ⌘ glyph on a PC keyboard points at a key
// that isn't there.
const PTT_LABEL = pttKey.pttKeyLabel(isMac)

export type VideoCallStatus = 'idle' | 'listening' | 'thinking' | 'speaking'

export type PttStatus = 'idle' | 'held' | 'locked'

interface VideoCallViewProps {
  /** Live camera stream from useVideoMode — attached to the user's tile. */
  streamRef: React.MutableRefObject<MediaStream | null>
  cameraOn: boolean
  onToggleCamera: () => void
  /** User mute = full input pause: no mic audio AND no frame capture. */
  micMuted: boolean
  onToggleMic: () => void
  /** Starting a share collapses this view into the floating popout (the
   *  surface is derived from devices — see App.tsx). */
  onToggleScreenShare: () => void
  /** Practice preset: the assistant is coaching this session. */
  practiceMode?: boolean
  /** Shrink to the floating pill without touching any devices. */
  onMinimize: () => void
  /** Stop the assistant: silence speech and abort the run if still going. */
  onInterrupt: () => void
  ttsState: TTSState
  /** Live TTS output level — drives the mascot's mouth animation. */
  getTtsLevel: () => number
  status: VideoCallStatus
  /** Push-to-talk gate: 'held' while the key/button is down, 'locked' after
   *  a quick tap (hands-free until the next tap). */
  pttStatus: PttStatus
  /** Press/release edges of the on-screen talk button. */
  onPttDown: () => void
  onPttUp: () => void
  /** Live transcript of the user's in-progress utterance. */
  interimText?: string
  /** The assistant line currently being spoken aloud. */
  assistantCaption?: string
  onLeave: () => void
}

const STATUS_DISPLAY: Record<VideoCallStatus, { label: string; dotClass: string }> = {
  idle: { label: `Hold ${PTT_LABEL} to talk · press & release it to go hands-free`, dotClass: 'bg-muted-foreground' },
  listening: { label: 'Listening — release to send', dotClass: 'bg-success animate-pulse' },
  thinking: { label: 'Thinking…', dotClass: 'bg-progress' },
  speaking: { label: 'Speaking', dotClass: 'bg-voice animate-pulse' },
}

/**
 * Full-screen call surface: a Meet-style two-tile layout with the user's
 * webcam on one side and the mascot as the other participant. Shown only
 * while the camera is on with no screen share (the derived-surface rule in
 * App.tsx) — sharing or muting the camera moves the call into the floating
 * popout. The mascot animates with the assistant's speech; dismissing it
 * swaps in a Meet-style letter avatar ("R"). Live captions run along the
 * bottom. The stage is dark in either appearance: `dark` on its root makes
 * every role inside resolve to the dark palette (2026-12-07, theme migration).
 */
export function VideoCallView({
  streamRef,
  cameraOn,
  onToggleCamera,
  micMuted,
  onToggleMic,
  onToggleScreenShare,
  practiceMode,
  onMinimize,
  onInterrupt,
  ttsState,
  getTtsLevel,
  status,
  pttStatus,
  onPttDown,
  onPttUp,
  interimText,
  assistantCaption,
  onLeave,
}: VideoCallViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [mascotVisible, setMascotVisible] = useState(true)

  useEffect(() => {
    if (!cameraOn) return
    const videoEl = videoRef.current
    if (!videoEl) return
    videoEl.srcObject = streamRef.current
    videoEl.play().catch(() => {})
    return () => {
      videoEl.srcObject = null
    }
  }, [streamRef, cameraOn])

  const userSpeaking = status === 'listening' && Boolean(interimText)
  const assistantSpeaking = ttsState === 'speaking'

  const caption = assistantSpeaking && assistantCaption
    ? { who: 'Rowboat', text: assistantCaption }
    : interimText
      ? { who: 'You', text: interimText }
      : null

  return (
    <div className="dark fixed inset-0 z-[100] flex flex-col bg-ground text-foreground">
      {practiceMode && (
        <span className="absolute left-4 top-4 z-10 flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-sm font-medium text-foreground/90">
          <Presentation className="h-3.5 w-3.5" />
          Practice session
        </span>
      )}
      {/* Participant tiles */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-4 pb-2 md:grid-cols-2">
        {/* User */}
        <div
          className={cn(
            'relative flex items-center justify-center overflow-hidden rounded-2xl bg-background transition-shadow',
            userSpeaking && 'ring-2 ring-success/80'
          )}
        >
          {cameraOn ? (
            <video
              ref={videoRef}
              muted
              playsInline
              className="h-full w-full object-cover"
              style={{ transform: 'scaleX(-1)' }}
            />
          ) : (
            <span className="flex h-40 w-40 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-label="Camera off">
              <User className="h-20 w-20" />
            </span>
          )}
          <span className="absolute bottom-3 left-3 rounded-md bg-scrim px-2 py-0.5 text-base text-foreground">
            You
          </span>
          {micMuted && (
            <span className="absolute bottom-3 right-3 flex items-center gap-1.5 rounded-md bg-destructive/90 px-2 py-0.5 text-base font-medium text-on-color">
              <MicOff className="h-3.5 w-3.5" />
              Muted — nothing is heard or captured
            </span>
          )}
        </div>

        {/* Assistant */}
        <div
          className={cn(
            'group relative flex items-center justify-center overflow-hidden rounded-2xl bg-background transition-shadow',
            assistantSpeaking && 'ring-2 ring-voice/80'
          )}
        >
          {mascotVisible ? (
            <TalkingHead ttsState={ttsState} getLevel={getTtsLevel} size={220} />
          ) : (
            <span
              className="flex h-40 w-40 items-center justify-center rounded-full bg-identity-1 text-8xl font-medium text-on-color"
              aria-label="Rowboat"
            >
              R
            </span>
          )}
          <span className="absolute bottom-3 left-3 rounded-md bg-scrim px-2 py-0.5 text-base text-foreground">
            Rowboat
          </span>
          {(status === 'thinking' || status === 'speaking') && (
            <button
              type="button"
              onClick={onInterrupt}
              className="absolute bottom-3 right-3 flex items-center gap-1.5 rounded-md bg-destructive/90 px-2.5 py-1 text-base font-medium text-on-color transition-colors hover:bg-destructive"
              aria-label="Stop the assistant"
              title={status === 'speaking' ? 'Stop speaking' : 'Stop responding'}
            >
              <Square className="h-3 w-3 fill-current" />
              Stop
            </button>
          )}
          <button
            type="button"
            onClick={() => setMascotVisible((v) => !v)}
            className="absolute right-3 top-3 rounded-md bg-scrim px-2 py-1 text-sm text-foreground/80 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
          >
            {mascotVisible ? 'Hide mascot' : 'Show mascot'}
          </button>
        </div>
      </div>

      {/* Captions */}
      <div className="flex h-14 items-center justify-center px-6">
        {caption && (
          <div className="max-w-3xl truncate rounded-lg bg-scrim px-4 py-2 text-base text-foreground/90">
            <span className="mr-2 font-semibold text-foreground">{caption.who}:</span>
            {caption.text}
          </div>
        )}
      </div>

      {/* Control bar. Wraps and lets the status chip shrink: seven round
          buttons plus a full-sentence hint do not fit a 1366-wide (or merely
          un-maximised) window, and an un-wrapped row pushed End call clean
          off the screen edge. */}
      <div className="flex flex-wrap items-center justify-center gap-3 px-4 pb-5">
        <span className="flex h-10 min-w-0 max-w-full items-center gap-2 rounded-full bg-muted px-4 text-sm font-medium text-foreground/90">
          {/* Muted overrides the PTT hint — pressing to talk does nothing
              while muted. Thinking/speaking still show: output continues. */}
          {micMuted && (status === 'idle' || status === 'listening') ? (
            <>
              <span className="block h-2 w-2 rounded-full bg-destructive" />
              Muted
            </>
          ) : pttStatus === 'locked' ? (
            <>
              <span className="block h-2 w-2 rounded-full bg-success animate-pulse" />
              Hands-free — press {PTT_LABEL} again to send
            </>
          ) : (
            <>
              <span className={cn('block h-2 w-2 shrink-0 rounded-full', STATUS_DISPLAY[status].dotClass)} />
              <span className="truncate">{STATUS_DISPLAY[status].label}</span>
            </>
          )}
        </span>
        {/* On-screen push-to-talk: hold to talk, quick tap to lock
            hands-free — mirrors the talk key. Pointer capture keeps the
            release edge even if the cursor slides off mid-hold. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                onPttDown()
              }}
              onPointerUp={onPttUp}
              onPointerCancel={onPttUp}
              disabled={micMuted}
              className={cn(
                'flex h-10 items-center gap-2 rounded-full px-4 text-base font-medium transition-colors select-none',
                pttStatus !== 'idle'
                  ? 'bg-success text-on-color hover:bg-success/85'
                  : 'bg-secondary text-foreground/90 hover:bg-secondary/80',
                micMuted && 'opacity-50'
              )}
              aria-label={pttStatus === 'idle' ? 'Hold to talk' : pttStatus === 'locked' ? 'Tap to send' : 'Release to send'}
            >
              <Mic className="h-4 w-4" />
              {pttStatus === 'idle' ? 'Hold to talk' : pttStatus === 'locked' ? 'Tap to send' : 'Release to send'}
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">Hold to talk (tap to go hands-free) — or hold the {PTT_LABEL} key</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onToggleMic}
              className={cn(
                'flex h-10 w-10 items-center justify-center rounded-full transition-colors',
                micMuted
                  ? 'bg-destructive text-on-color hover:bg-destructive/90'
                  : 'bg-secondary text-foreground/90 hover:bg-secondary/80'
              )}
              aria-label={micMuted ? 'Unmute' : 'Mute (pauses mic and frame capture)'}
            >
              {micMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">{micMuted ? 'Unmute' : 'Mute — pauses your mic and all frame capture'}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onToggleCamera}
              className={cn(
                'flex h-10 w-10 items-center justify-center rounded-full transition-colors',
                cameraOn
                  ? 'bg-secondary text-foreground/90 hover:bg-secondary/80'
                  : 'bg-destructive text-on-color hover:bg-destructive/90'
              )}
              aria-label={cameraOn ? 'Turn off camera' : 'Turn on camera'}
            >
              {cameraOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">{cameraOn ? 'Turn off camera' : 'Turn on camera'}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onToggleScreenShare}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground/90 transition-colors hover:bg-secondary/80"
              aria-label="Share your screen"
            >
              <MonitorUp className="h-5 w-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">Share your screen</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setMascotVisible((v) => !v)}
              className="relative flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground/90 transition-colors hover:bg-secondary/80"
              aria-label={mascotVisible ? 'Hide mascot' : 'Show mascot'}
            >
              <MascotFaceIcon />
              {!mascotVisible && (
                <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <span className="block h-[1.5px] w-6 -rotate-45 rounded-full bg-foreground/80" />
                </span>
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">{mascotVisible ? 'Hide mascot' : 'Show mascot'}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onMinimize}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground/90 transition-colors hover:bg-secondary/80"
              aria-label="Minimize to the floating pill (shares your screen)"
            >
              <Minimize2 className="h-5 w-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">Minimize — keep working with the floating pill</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onLeave}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive text-on-color transition-colors hover:bg-destructive/90"
              aria-label="End call"
            >
              <PhoneOff className="h-5 w-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[110]">End call</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
