import { useEffect, useRef, useState } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@/styles/xterm.css'
import { RefreshCw } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { fail } from '@/components/spaces/agent-hosting-state'
import { ScreenHeader, Tag } from '@/components/spaces/agent-tabs'
import { useTheme } from '@/contexts/theme-context'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// The VM's shell, live (2026-10-30). Harbor mints a short-lived console token for
// the agent's own end user on Maritime, and the browser opens Maritime's terminal
// socket with it: the same socket the Maritime dashboard's Console tab uses.
// Output arrives as binary frames; control is JSON text (`resize` up, `ping`
// down answered with `pong`). Keystrokes go down as the bytes themselves.
// Nothing of the session passes through Harbor, so the org's edge never sees
// what is typed, and a dropped socket is reopened with a new token.
//
// A Codex's owner can sign in to their ChatGPT plan here (2026-10-30; Overview's
// Sign in with ChatGPT does it in one click since 2026-12-05), which
// Harbor cannot see happen: given `signIn`, the page's own check, the screen
// runs it once a connected session ends, and on its button.

type Link = 'connecting' | 'connected' | 'disconnected'

// xterm takes resolved strings, not CSS variables (2026-12-07, "consistent-ui"
// in rowboat): the theme's roles as the terminal's box sees them, read again
// when the theme changes. xterm draws an opaque selection colour at 30%.
const role = (element: HTMLElement, name: string): string => getComputedStyle(element).getPropertyValue(name).trim()
function terminalTheme(element: HTMLElement): ITheme {
    const ink = role(element, '--foreground')
    return { background: role(element, '--background'), foreground: ink, cursor: ink, selectionBackground: role(element, '--link') }
}

const encoder = new TextEncoder()

function sendResize(ws: WebSocket | null, term: Terminal) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
}

/** A JSON control message from the platform, or nothing when the frame is not one. */
function control(text: string): { type?: string; data?: string } | null {
    if (!text.startsWith('{')) return null
    try {
        const parsed: unknown = JSON.parse(text)
        return parsed && typeof parsed === 'object' ? (parsed as { type?: string; data?: string }) : null
    } catch {
        return null
    }
}

export function TerminalScreen({ orgId, agentId, agentName, signIn }: { orgId: string; agentId: string; agentName: string; signIn?: () => Promise<boolean> }) {
    const { resolvedTheme } = useTheme()
    const containerRef = useRef<HTMLDivElement>(null)
    const termRef = useRef<Terminal | null>(null)
    const fitRef = useRef<FitAddon | null>(null)
    const wsRef = useRef<WebSocket | null>(null)
    const { t } = useI18n()
    const [link, setLink] = useState<Link>('connecting')
    const [session, setSession] = useState(0)
    const [checking, setChecking] = useState(false)
    const signInRef = useRef(signIn)
    useEffect(() => {
        signInRef.current = signIn
    }, [signIn])

    const checkSignIn = () => {
        if (!signIn || checking) return
        setChecking(true)
        signIn()
            .then((found) => {
                if (!found) toast.error(t('agentTerminal.noChatgptSignIn', { name: agentName }))
            })
            .catch((err: unknown) => fail(err, t('agentSignIn.checkFailed')))
            .finally(() => setChecking(false))
    }

    // The terminal lives as long as the screen; sessions come and go beneath it.
    useEffect(() => {
        const container = containerRef.current
        if (!container) return
        const term = new Terminal({
            fontSize: parseFloat(role(container, '--text-sm')),
            fontFamily: role(container, '--font-code'),
            cursorBlink: true,
            scrollback: 5000,
            theme: terminalTheme(container),
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.open(container)
        fit.fit()
        termRef.current = term
        fitRef.current = fit
        const input = term.onData((data) => {
            const ws = wsRef.current
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(encoder.encode(data))
        })
        // Hidden tabs keep their panel mounted at no height: nothing to fit until it shows again.
        const observer =
            typeof ResizeObserver === 'undefined'
                ? null
                : new ResizeObserver(() => {
                      if (container.clientHeight === 0) return
                      fit.fit()
                      sendResize(wsRef.current, term)
                  })
        observer?.observe(container)
        return () => {
            observer?.disconnect()
            input.dispose()
            term.dispose()
            termRef.current = null
            fitRef.current = null
        }
        // The theme is applied live below; it must not rebuild the terminal.
    }, [])

    useEffect(() => {
        const term = termRef.current
        const container = containerRef.current
        if (term && container) term.options.theme = terminalTheme(container)
    }, [resolvedTheme])

    // One session per token: Harbor mints it, the browser opens the platform's socket with it.
    useEffect(() => {
        const term = termRef.current
        if (!term) return
        let ws: WebSocket | null = null
        let gone = false
        let connected = false
        let asked = false
        // Once a connected session ends, the owner may have signed in: the page's check, if any, runs once.
        const afterSession = () => {
            if (!connected || asked) return
            asked = true
            void signInRef.current?.().catch(() => undefined)
        }
        setLink('connecting')
        void (async () => {
            let opened: spaces.HostingConsole
            try {
                opened = (await window.ipc.invoke('spaces:openHostingConsole', { orgId, agentId })).console
            } catch (err) {
                if (gone) return
                fail(err, t('agentTerminal.openFailed'))
                setLink('disconnected')
                return
            }
            if (gone) return
            ws = new WebSocket(`${opened.url}?token=${encodeURIComponent(opened.token)}`)
            ws.binaryType = 'arraybuffer'
            wsRef.current = ws
            ws.onopen = () => {
                if (gone) return
                connected = true
                setLink('connected')
                fitRef.current?.fit()
                sendResize(ws, term)
                term.focus()
            }
            ws.onmessage = (event: MessageEvent<unknown>) => {
                if (gone) return
                if (typeof event.data !== 'string') {
                    // Binary frames are the shell's bytes (the socket is in arraybuffer mode).
                    if (event.data && typeof event.data === 'object') term.write(new Uint8Array(event.data as ArrayBuffer))
                    return
                }
                const message = control(event.data)
                if (!message) {
                    term.write(event.data)
                    return
                }
                if (message.type === 'ping') ws?.send(JSON.stringify({ type: 'pong' }))
                else if (typeof message.data === 'string') term.write(message.data)
            }
            ws.onclose = (event: CloseEvent) => {
                if (gone) return
                wsRef.current = null
                setLink('disconnected')
                term.write(`\r\n\x1b[2m[disconnected${event.reason ? `: ${event.reason}` : ''}]\x1b[0m\r\n`)
                afterSession()
            }
        })()
        return () => {
            gone = true
            wsRef.current = null
            if (ws) {
                ws.onclose = null
                ws.close()
            }
            afterSession()
        }
    }, [orgId, agentId, session])

    const status = link === 'connecting' ? t('agentTerminal.opening') : link === 'connected' ? t('agentTerminal.connectedNote') : t('agentTerminal.disconnectedNote')
    return (
        <>
            <ScreenHeader
                title={t('agentPage.tabTerminal')}
                note={`${t('agentTerminal.note', { name: agentName })}${signIn ? t('agentTerminal.noteSignInSuffix') : ''}`}
            />
            <div className="flex items-center gap-2">
                <Tag tone={link === 'connected' ? 'accent' : link === 'connecting' ? 'muted' : 'warn'}>{link === 'connected' ? t('agentTerminal.stateConnected') : link === 'connecting' ? t('agentTerminal.stateConnecting') : t('agentTerminal.stateDisconnected')}</Tag>
                <p role="status" className="text-xs text-muted-foreground">
                    {status}
                </p>
                <div className="ml-auto flex items-center gap-1.5">
                    {signIn && (
                        <Button type="button" variant="outline" size="sm" disabled={checking} onClick={checkSignIn}>
                            {checking && <Spinner size="xs" />} {t('agentTerminal.checkSignIn')}
                        </Button>
                    )}
                    {link === 'disconnected' && (
                        <Button type="button" variant="outline" size="sm" onClick={() => setSession((s) => s + 1)}>
                            <RefreshCw className="size-3" /> {t('connections.reconnect')}
                        </Button>
                    )}
                </div>
            </div>
            {/* Exception (kit/card): the terminal's frame, where xterm mounts and fits itself; not a card. */}
            <div
                ref={containerRef}
                role="application"
                aria-label={t('agentPage.tabTerminal')}
                className="h-80 min-h-0 overflow-hidden rounded-lg border border-border bg-background p-1.5 [&_.xterm]:h-full"
            />
        </>
    )
}
