import { useId, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronDown, ChevronUp, Minus } from 'lucide-react'
import { RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { SectionTitle } from '@/components/kit/page'

// 2026-11-18: keep preparation and v1 boundaries beside the upload, in plain language.
export function SlackImportGuide() {
    const [open, setOpen] = useState(false)
    const contentId = useId()
    const toggle = useRef<HTMLButtonElement>(null)

    return <Card variant="soft" size="none">
        <RowButton ref={toggle} aria-expanded={open} aria-controls={contentId}
            onClick={() => setOpen(current => !current)}
            className="flex w-full items-center gap-2 p-4 text-left text-sm font-medium">
            <BookOpen className="size-4 text-muted-foreground" aria-hidden />
            Slack import guide
            <ChevronDown className={`ml-auto size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
        </RowButton>
        <div id={contentId} className="spaces-collapse" data-open={open} aria-hidden={!open} inert={!open}>
            <div>
                <div className="max-h-[min(30dvh,18rem)] space-y-5 overflow-y-auto overscroll-contain border-t border-border p-4 text-sm leading-relaxed">
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">1. Download your Slack export</SectionTitle>
                        <p>You need permission to export the Slack workspace. If the export option is missing, ask your workspace owner.</p>
                        <ol className="list-decimal space-y-2 pl-5">
                            <li>On Slack desktop, open <strong>Admin → Workspace settings → Security → Import &amp; export data</strong>.</li>
                            <li>Open the <strong>Export</strong> tab, choose a date range, and start the export. Choose JSON if Slack offers a format choice.</li>
                            <li>Wait for Slack’s email, return to the export page, and download the ZIP. Keep it zipped.</li>
                        </ol>
                        <p className="text-muted-foreground">Enterprise: open your organization menu → Tools &amp; settings → Organization settings → Security → Exports. Choose a JSON export for a specific workspace. Nested multi-workspace archives and TXT exports are not supported here.</p>
                        <p className="text-muted-foreground">Public-channel exports are available on all Slack plans. Private-channel exports depend on your plan and approved export permissions. Only history included in your export can be imported.</p>
                        <a href="https://slack.com/help/articles/201658943-Export-your-workspace-data" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">Slack’s export instructions<ArrowUpRight className="size-3.5" aria-hidden /></a>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">2. Review and import in Rowboat</SectionTitle>
                        <ol className="list-decimal space-y-2 pl-5">
                            <li>Open <strong>New space → Import from Slack</strong>, or <strong>Space settings → Imports</strong> to import later.</li>
                            <li>Drop the ZIP into the upload area or select Browse files to preview it.</li>
                            <li>Select Choose channels. Enter your Slack workspace domain and select the channels you want. Each selected channel becomes its own space, even when you start from an existing space’s settings.</li>
                            <li>Select Next: People, then choose Keep Slack profiles or Link Rowboat profiles to review senders. Choose the Rowboat member for each link you approve, then select Start import. You can leave this screen while it runs.</li>
                            <li>Return to Recent imports to check progress, open imported spaces, or retry unfinished channels after a failure.</li>
                        </ol>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">What comes across?</SectionTitle>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Card size="sm">
                                <SectionTitle as="h4" size="sm" className="mb-2 flex items-center gap-2"><Check className="size-4" aria-hidden />Included when present</SectionTitle>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>Public and private channel message history</li>
                                    <li>Threads, timestamps, and original sender names</li>
                                    <li>Basic formatting and readable mentions</li>
                                    <li>Available message text from app cards and attachment previews</li>
                                    <li>Historical reactions and file links</li>
                                    <li>Archived-channel state and exported edit/deletion markers</li>
                                </ul>
                            </Card>
                            <Card size="sm">
                                <SectionTitle as="h4" size="sm" className="mb-2 flex items-center gap-2"><Minus className="size-4" aria-hidden />Not included in v1</SectionTitle>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>Downloaded attachments: links may still require Slack access</li>
                                    <li>Direct messages, group DMs, and canvases</li>
                                    <li>New Rowboat accounts and Slack roles</li>
                                    <li>Interactive card layouts, Slack apps, workflows, or custom emoji images</li>
                                    <li>History missing from the export or a full edit history</li>
                                </ul>
                            </Card>
                        </div>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">3. Review people and map senders</SectionTitle>
                        <p>Rowboat suggests an active organization member when their email matches the Slack export. Check the Slack account status and choose which links to approve. You can also select a member manually. A linked person joins the space only if the exported channel roster includes them. Later email matches appear in Space settings → Imports for an admin to approve or dismiss.</p>
                        <p className="text-muted-foreground">The original Slack sender ID stays saved. Use Sender mapping on an imported message to change or remove its profile link. Unlinking leaves existing memberships in place. Historical mentions and reactions do not send new notifications.</p>
                    </section>
                    <section className="space-y-2">
                        <SectionTitle as="h3" size="sm">Importing more history later</SectionTitle>
                        <p>Upload another export using the same workspace domain. Previously imported channels are skipped by default. Choose “Append new messages” to add unseen messages to your previous destinations; you must belong to the destination and administer the organization. Existing messages, edits, and deletions are not synchronized.</p>
                        <p className="text-muted-foreground">Up to 100 channels per import. ZIP files can be up to 100 MiB; the export must also stay within 100 MiB unpacked, 10 MiB per file, and 100,000 records. If a limit is reached, export a smaller date range and import in batches. A smaller ZIP alone may not reduce the unpacked size.</p>
                    </section>
                    <TextButton variant="inherit" className="inline-flex items-center gap-1 text-sm font-medium" onClick={() => {
                        toggle.current?.focus()
                        setOpen(false)
                    }}>Collapse guide <ChevronUp className="size-4" aria-hidden /></TextButton>
                </div>
            </div>
        </div>
    </Card>
}
