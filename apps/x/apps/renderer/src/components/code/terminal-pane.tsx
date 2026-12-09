import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useTheme } from '@/contexts/theme-context'

// xterm paints to a canvas and needs resolved values, not var(): read the
// theme's roles off the pane itself (2026-12-07, consistent-ui theme). The
// selection is the opaque link hue; xterm draws an opaque selection at 30%.
function readRole(element: HTMLElement, name: string): string {
  return getComputedStyle(element).getPropertyValue(name).trim()
}

function xtermTheme(element: HTMLElement) {
  const foreground = readRole(element, '--foreground')
  return {
    background: readRole(element, '--background'),
    foreground,
    cursor: foreground,
    selectionBackground: readRole(element, '--link'),
  }
}

// One embedded terminal view, attached to a per-session PTY in the main
// process. The PTY outlives this component (collapse/switch just detaches);
// on mount we re-attach and repaint from the backlog the main process keeps.
export function TerminalPane({ terminalId, cwd }: { terminalId: string; cwd: string }) {
  const { resolvedTheme } = useTheme()
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const term = new Terminal({
      fontSize: parseFloat(readRole(container, '--text-sm')),
      fontFamily: readRole(container, '--font-code'),
      cursorBlink: true,
      scrollback: 5000,
      theme: xtermTheme(container),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    fit.fit()
    termRef.current = term

    let disposed = false

    // Attach (or spawn) the PTY at the current size, then repaint history.
    void window.ipc.invoke('terminal:ensure', {
      id: terminalId,
      cwd,
      cols: term.cols,
      rows: term.rows,
    }).then(({ backlog }) => {
      if (disposed) return
      if (backlog) term.write(backlog)
      term.focus()
    }).catch((err: unknown) => {
      // A shell that failed to start must say so — a silent black pane
      // reads as "the terminal is broken" with nothing to go on.
      if (disposed) return
      const message = err instanceof Error ? err.message : String(err)
      term.write(`\r\n\x1b[31mCould not start a shell:\x1b[0m ${message.replace(/\n/g, '\r\n')}\r\n\x1b[2mPress Enter to retry.\x1b[0m\r\n`)
    })

    const dataDisposable = term.onData((data) => {
      void window.ipc.invoke('terminal:input', { id: terminalId, data })
    })

    const offData = window.ipc.on('terminal:data', (payload) => {
      if (payload.id === terminalId) term.write(payload.data)
    })
    const offExit = window.ipc.on('terminal:exit', (payload) => {
      if (payload.id !== terminalId) return
      term.write(`\r\n\x1b[2m[process exited with code ${payload.exitCode} — press Enter to restart]\x1b[0m\r\n`)
    })

    // Restart the shell on Enter after it exited (ensure() respawns dead PTYs).
    const keyDisposable = term.onKey(({ domEvent }) => {
      if (domEvent.key !== 'Enter') return
      window.ipc.invoke('terminal:ensure', {
        id: terminalId,
        cwd,
        cols: term.cols,
        rows: term.rows,
      }).catch((err: unknown) => {
        if (disposed) return
        const message = err instanceof Error ? err.message : String(err)
        term.write(`\r\n\x1b[31mCould not start a shell:\x1b[0m ${message.replace(/\n/g, '\r\n')}\r\n`)
      })
    })

    const resizeObserver = new ResizeObserver(() => {
      if (container.clientHeight === 0) return
      fit.fit()
      void window.ipc.invoke('terminal:resize', { id: terminalId, cols: term.cols, rows: term.rows })
    })
    resizeObserver.observe(container)

    return () => {
      disposed = true
      resizeObserver.disconnect()
      offData()
      offExit()
      dataDisposable.dispose()
      keyDisposable.dispose()
      term.dispose()
      termRef.current = null
    }
    // The PTY is keyed by terminalId; cwd changes (worktree cleanup) respawn via ensure.
  }, [terminalId, cwd])

  // Live theme switches restyle the existing terminal without a respawn.
  // The theme class is already on <html> when resolvedTheme changes, so the
  // roles read here are the new appearance's.
  useEffect(() => {
    const term = termRef.current
    const container = containerRef.current
    if (term && container) term.options.theme = xtermTheme(container)
  }, [resolvedTheme])

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden bg-background px-2 pt-1"
    />
  )
}
