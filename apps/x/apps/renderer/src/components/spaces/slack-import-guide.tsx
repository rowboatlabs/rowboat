import { useId, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronDown, ChevronUp, Minus } from 'lucide-react'

// 2026-11-18: keep preparation and v1 boundaries beside the upload, in plain language.
export function SlackImportGuide() {
    const [open, setOpen] = useState(false)
    const contentId = useId()
    const toggle = useRef<HTMLButtonElement>(null)

    return <div className="rounded-xl border border-border bg-muted/20">
        <button type="button" ref={toggle} aria-expanded={open} aria-controls={contentId}
            onClick={() => setOpen(current => !current)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-xl p-4 text-left text-sm font-medium hover:bg-muted/40 focus-visible:outline-ring">
            <BookOpen className="size-4 text-muted-foreground" aria-hidden />
            Slack import guide
            <ChevronDown className={`ml-auto size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
        <div id={contentId} className="spaces-collapse" data-open={open} aria-hidden={!open} inert={!open}>
            <div>
                <div className="max-h-[min(30dvh,18rem)] space-y-5 overflow-y-auto overscroll-contain border-t border-border p-4 text-sm leading-relaxed">
                    <section className="space-y-2">
                        <h3 className="font-semibold">1. Download your Slack export</h3>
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
                        <h3 className="font-semibold">2. Review and import in Rowboat</h3>
                        <ol className="list-decimal space-y-2 pl-5">
                            <li>Open <strong>New space → Import from Slack</strong>, or <strong>Space settings → Imports</strong> to import later.</li>
                            <li>Drop the ZIP into the upload area or select Browse files to preview it.</li>
                            <li>Read any preview warnings, then select Choose channels. Enter your Slack workspace domain and select the channels you want. Each selected channel becomes its own space, even when you start from an existing space’s settings.</li>
                            <li>Choose Keep Slack profiles or Link Rowboat profiles for the whole import. If you choose to link, review the email matches, then select Start import. You can leave this screen while it runs.</li>
                            <li>Return to Recent imports to check progress, open imported spaces, or retry unfinished channels after a failure.</li>
                        </ol>
                    </section>
                    <section className="space-y-2">
                        <h3 className="font-semibold">What comes across?</h3>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="rounded-lg border border-border bg-background p-3">
                                <h4 className="mb-2 flex items-center gap-2 font-medium"><Check className="size-4" aria-hidden />Included when present</h4>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>Public and private channel message history</li>
                                    <li>Threads, timestamps, and original sender names</li>
                                    <li>Basic formatting and readable mentions</li>
                                    <li>Available message text from app cards and attachment previews</li>
                                    <li>Historical reactions and file links</li>
                                    <li>Archived-channel state and exported edit/deletion markers</li>
                                </ul>
                            </div>
                            <div className="rounded-lg border border-border bg-background p-3">
                                <h4 className="mb-2 flex items-center gap-2 font-medium"><Minus className="size-4" aria-hidden />Not included in v1</h4>
                                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                                    <li>Downloaded attachments: links may still require Slack access</li>
                                    <li>Direct messages, group DMs, and canvases</li>
                                    <li>New Rowboat accounts and Slack roles</li>
                                    <li>Interactive card layouts, Slack apps, workflows, or custom emoji images</li>
                                    <li>History missing from the export or a full edit history</li>
                                </ul>
                            </div>
                        </div>
                    </section>
                    <section className="space-y-2">
                        <h3 className="font-semibold">3. Review people and map senders</h3>
                        <p>Link Rowboat profiles adds people with a unique verified email match to the spaces for their Slack channels. People who join later with a matching verified email receive their imported spaces and a notice linking to their history. Messages without a unique email match keep their original Slack author. As an organization admin in the space, click an imported Slack sender and choose an existing Rowboat member. Their imported messages then show that member’s name, avatar, and profile. This is optional and can be changed or removed using Sender mapping.</p>
                        <p className="text-muted-foreground">The original Slack sender ID stays saved. Changing a sender mapping after import preserves space membership. Historical mentions and reactions do not send new notifications.</p>
                    </section>
                    <section className="space-y-2">
                        <h3 className="font-semibold">Importing more history later</h3>
                        <p>Upload another export using the same workspace domain. Previously imported channels are skipped by default. Choose “Append new messages” to add unseen messages to your previous destinations; you must belong to the destination and administer the organization. Existing messages, edits, and deletions are not synchronized.</p>
                        <p className="text-muted-foreground">Up to 100 channels per import. ZIP files can be up to 100 MiB; the export must also stay within 100 MiB unpacked, 10 MiB per file, and 100,000 records. If a limit is reached, export a smaller date range and import in batches. A smaller ZIP alone may not reduce the unpacked size.</p>
                    </section>
                    <button type="button" className="inline-flex items-center gap-1 text-sm font-medium hover:underline" onClick={() => {
                        toggle.current?.focus()
                        setOpen(false)
                    }}>Collapse guide <ChevronUp className="size-4" aria-hidden /></button>
                </div>
            </div>
        </div>
    </div>
}
