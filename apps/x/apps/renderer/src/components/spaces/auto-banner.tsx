import { Fragment } from 'react'
import { Check, Route, X as XIcon } from 'lucide-react'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Spinner } from '@/components/kit/page'
import { Reveal } from '@/components/kit/reveal'
import { useI18n } from '@/i18n'

// The strip Auto puts above a composer (2026-09-23) when it has something to
// say about the text in the box: "Auto put this reply here" over a thread
// composer, "this reads as a new message" over the stream composer. This is
// where the person says "not this". It stays until they act, since a toast
// would fade and a wrong destination should not. Rendered inside the composer
// dock's side padding so it lines up with the frame.
//
// Chips (2026-09-24) are offers, never actions: a tag chip adds its mention
// when clicked and takes it back when clicked again; its × declines it for
// this draft. Sending with chips untouched sends nothing extra.

export interface BannerChip {
    key: string
    label: string
    /** The chip's mention is in the draft now. */
    added: boolean
    onToggle: () => void
    onDecline: () => void
}

export function AutoBanner({ message, hint, actions, busy = false, onDismiss, dismissTitle, chips, chipsLabel }: {
    message: string
    /** Quieter text after the message, e.g. how to confirm. */
    hint?: string
    actions: { label: string; onClick: () => void }[]
    busy?: boolean
    onDismiss: () => void
    dismissTitle: string
    chips?: BannerChip[]
    chipsLabel?: string
}) {
    // One size everywhere (2026-09-24 review): every text node says text-sm
    // itself, so nothing inherits something else, and the message and the
    // actions differ only by colour, not by size or weight.
    const { t } = useI18n()
    const resolvedChipsLabel = chipsLabel ?? t('autoBanner.tag')
    return (
        <div className="shrink-0 px-[16px] pt-3">
            <Card variant="soft" size="none" role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm leading-5">
                <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Route className="size-3.5 shrink-0" />
                    <span className="text-sm">{message}</span>
                    {hint && <span className="text-sm text-muted-foreground">{hint}</span>}
                </span>
                {actions.map((action, i) => (
                    <Fragment key={action.label}>
                        {i > 0 && <span aria-hidden className="text-sm text-ink-faint">·</span>}
                        <TextButton
                            type="button"
                            variant="inherit"
                            disabled={busy}
                            onClick={action.onClick}
                            className="inline-flex items-center gap-1"
                        >
                            {busy && i === actions.length - 1 && <Spinner size="xs" />}
                            {action.label}
                        </TextButton>
                    </Fragment>
                ))}
                <span className="flex-1" />
                <IconButton
                    type="button"
                    size="xs"
                    onClick={onDismiss}
                    label={dismissTitle}
                    tooltip={dismissTitle}
                >
                    <XIcon className="size-3.5" />
                </IconButton>
                {chips && chips.length > 0 && (
                    /* w-full: its own line under the verdict. */
                    <div className="flex w-full flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-sm text-muted-foreground">{resolvedChipsLabel}</span>
                        {chips.map((chip) => (
                            // The chip and its × sit side by side (2026-12-08, kit
                            // buttons): the × was inside the chip's own border.
                            <span data-reveal-host="" key={chip.key} className="inline-flex items-center">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    pill
                                    onClick={chip.onToggle}
                                    aria-pressed={chip.added}
                                    tooltip={chip.added ? t('autoBanner.removeTag') : t('autoBanner.tagThem')}
                                >
                                    {chip.added && <Check />}
                                    {chip.label}
                                </Button>
                                {!chip.added && (
                                    <Reveal asChild>
                                        <IconButton
                                            type="button"
                                            size="xs"
                                            round
                                            onClick={chip.onDecline}
                                            label={t('autoBanner.notLabel', { label: chip.label })}
                                            tooltip={t('autoBanner.notThisOne')}
                                        >
                                            <XIcon />
                                        </IconButton>
                                    </Reveal>
                                )}
                            </span>
                        ))}
                    </div>
                )}
            </Card>
        </div>
    )
}
