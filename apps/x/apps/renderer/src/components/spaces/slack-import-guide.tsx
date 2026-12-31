import { useId, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronDown, ChevronUp, Minus } from 'lucide-react'
import { RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { SectionTitle } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// 2026-11-18: keep preparation and v1 boundaries beside the upload, in plain language.
export function SlackImportGuide() {
    const { t } = useI18n()
    const [open, setOpen] = useState(false)
    const contentId = useId()
    const toggle = useRef<HTMLButtonElement>(null)

    return <Card variant="soft" size="none">
        <RowButton ref={toggle} aria-expanded={open} aria-controls={contentId}
            onClick={() => setOpen(current => !current)}
            className="flex w-full items-center gap-2 p-4 text-left text-sm font-medium">
            <BookOpen className="size-4 text-muted-foreground" aria-hidden />
            {t('slackGuide.toggle')}
            <ChevronDown className={`ml-auto size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
        </RowButton>
        <div id={contentId} className="spaces-collapse" data-open={open} aria-hidden={!open} inert={!open}>
            <div>
                <div className="max-h-[min(30dvh,18rem)] space-y-5 overflow-y-auto overscroll-contain border-t border-border p-4 text-sm leading-relaxed">
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">{t('slackGuide.s1Title')}</SectionTitle>
                        <p>{t('slackGuide.s1Intro')}</p>
                        <ol className="list-decimal space-y-2 pl-5">
                            <li>{t('slackGuide.s1Step1')}</li>
                            <li>{t('slackGuide.s1Step2')}</li>
                            <li>{t('slackGuide.s1Step3')}</li>
                        </ol>
                        <p className="text-muted-foreground">{t('slackGuide.s1Enterprise')}</p>
                        <p className="text-muted-foreground">{t('slackGuide.s1Plans')}</p>
                        <a href="https://slack.com/help/articles/201658943-Export-your-workspace-data" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">{t('slackGuide.s1Link')}<ArrowUpRight className="size-3.5" aria-hidden /></a>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">{t('slackGuide.s2Title')}</SectionTitle>
                        <ol className="list-decimal space-y-2 pl-5">
                            <li>{t('slackGuide.s2Step1')}</li>
                            <li>{t('slackGuide.s2Step2')}</li>
                            <li>{t('slackGuide.s2Step3')}</li>
                            <li>{t('slackGuide.s2Step4')}</li>
                            <li>{t('slackGuide.s2Step5')}</li>
                        </ol>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">{t('slackGuide.whatComesAcross')}</SectionTitle>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Card size="sm">
                                <SectionTitle as="h4" size="sm" className="mb-2 flex items-center gap-2"><Check className="size-4" aria-hidden />{t('slackGuide.includedTitle')}</SectionTitle>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>{t('slackGuide.inc1')}</li>
                                    <li>{t('slackGuide.inc2')}</li>
                                    <li>{t('slackGuide.inc3')}</li>
                                    <li>{t('slackGuide.inc4')}</li>
                                    <li>{t('slackGuide.inc5')}</li>
                                    <li>{t('slackGuide.inc6')}</li>
                                </ul>
                            </Card>
                            <Card size="sm">
                                <SectionTitle as="h4" size="sm" className="mb-2 flex items-center gap-2"><Minus className="size-4" aria-hidden />{t('slackGuide.notIncludedTitle')}</SectionTitle>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>{t('slackGuide.not1')}</li>
                                    <li>{t('slackGuide.not2')}</li>
                                    <li>{t('slackGuide.not3')}</li>
                                    <li>{t('slackGuide.not4')}</li>
                                    <li>{t('slackGuide.not5')}</li>
                                </ul>
                            </Card>
                        </div>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">{t('slackGuide.s3Title')}</SectionTitle>
                        <p>{t('slackGuide.s3P1')}</p>
                        <p className="text-muted-foreground">{t('slackGuide.s3P2')}</p>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">{t('slackGuide.s4Title')}</SectionTitle>
                        <p>{t('slackGuide.s4P1')}</p>
                        <p className="text-muted-foreground">{t('slackGuide.s4P2')}</p>
                    </section>
                    <TextButton variant="inherit" className="inline-flex items-center gap-1 text-sm font-medium" onClick={() => {
                        toggle.current?.focus()
                        setOpen(false)
                    }}>{t('slackGuide.collapse')} <ChevronUp className="size-4" aria-hidden /></TextButton>
                </div>
            </div>
        </div>
    </Card>
}
