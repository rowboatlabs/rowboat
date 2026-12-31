import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { isTrustedDomain, linkDomain, trustDomain } from '@/lib/trusted-domains'
import { useI18n } from '@/i18n'

/**
 * A hostname short enough to label a button with. Tunnel and preview hosts
 * (ngrok, vercel, codespaces) carry a long random head, so it is the head that
 * goes: the registrable domain at the tail is the part the trust decision
 * actually turns on, and the dialog shows the full URL above regardless.
 */
function shortDomain(domain: string): string {
    return domain.length <= 28 ? domain : `…${domain.slice(-27)}`
}

/**
 * The gate in front of a link someone posted: the first open of a domain shows
 * the full destination and offers to trust the domain (stored locally); a
 * trusted domain opens straight in the system browser. Its own module since
 * 2026-12-10, so a message's link and the preview card under it ask the same
 * question (the card had opened the link directly). `open` is null for what
 * isn't http(s), which renders inert.
 */
export function useLinkGate(href: string): { open: (() => void) | null; gate: ReactNode } {
    const { t } = useI18n()
    const [confirming, setConfirming] = useState(false)
    const cancelRef = useRef<HTMLButtonElement>(null)
    const domain = linkDomain(href)
    if (!domain) return { open: null, gate: null }
    const go = () => window.open(href) // main routes this to the system browser
    const open = () => { if (isTrustedDomain(domain)) go(); else setConfirming(true) }
    const gate = confirming && (
        <Dialog open onOpenChange={(o) => { if (!o) setConfirming(false) }}>
            <DialogContent
                // The trust control leads the row, so the opening focus
                // is pinned past it: Enter on a gate like this one must
                // not mean "trust this domain forever".
                onOpenAutoFocus={(e) => { e.preventDefault(); cancelRef.current?.focus() }}
            >
                <DialogTitle>{t('linkGate.title')}</DialogTitle>
                {/* min-w-0 throughout: these are grid children, which
                    size to their content by default and would push a
                    long hostname straight through the card's edge. */}
                <div className="min-w-0 text-base text-muted-foreground">
                    {t('linkGate.desc')}
                    <div className="mt-2 max-h-24 overflow-y-auto break-all rounded-md bg-muted px-2 py-1.5 font-mono text-sm text-foreground">{href}</div>
                </div>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    {/* The one control the message gets to size, so it
                        leads the row and takes the whole line when it
                        wraps — shrinking and eliding, never growing. */}
                    <Button
                        variant="outline"
                        size="sm"
                        className="mr-auto min-w-0 max-w-full"
                        tooltip={domain}
                        aria-label={t('linkGate.trustDomain', { domain })}
                        onClick={() => { trustDomain(domain); setConfirming(false); go() }}
                    >
                        <span className="min-w-0 truncate">{t('linkGate.trustDomain', { domain: shortDomain(domain) })}</span>
                    </Button>
                    {/* Grouped so the answer to the dialog never splits
                        across lines when the trust control wraps. */}
                    <div className="flex shrink-0 items-center gap-2">
                        <Button ref={cancelRef} variant="outline" size="sm" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
                        <Button size="sm" onClick={() => { setConfirming(false); go() }}>{t('linkGate.openLink')}</Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
    return { open, gate }
}
