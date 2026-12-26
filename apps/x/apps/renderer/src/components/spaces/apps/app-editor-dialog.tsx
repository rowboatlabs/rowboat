import { Card } from '@/components/kit/card'
import { useMemo, useState } from 'react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Checkbox, Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { toolLabel } from './app-tools'

const ALL_TOOLS = [...spaces.appToolNames].sort()

/**
 * Add an app by hand, or its next version (2026-12-26, harbor spec §8 Server
 * apps): the page as a file or pasted, and what it may do. Most apps are made
 * by an agent through `create_app`; this is for a page someone already has.
 * What is saved is a draft either way.
 */
export function AppEditorDialog({ orgId, app, onClose, onSaved }: {
    orgId: string
    /** The app getting a new version; absent, a new app. */
    app?: spaces.App | undefined
    onClose: () => void
    onSaved: (app: spaces.App) => void
}) {
    const from = app?.latest
    const [name, setName] = useState(from?.name ?? '')
    const [description, setDescription] = useState(from?.description ?? '')
    const [icon, setIcon] = useState(from?.icon ?? '')
    const [html, setHtml] = useState('')
    const [tools, setTools] = useState<ReadonlySet<string>>(() => new Set(from?.tools ?? []))
    const [filter, setFilter] = useState('')
    const [busy, setBusy] = useState(false)
    const [saveError, setSaveError] = useState<string | null>(null)
    const tooBig = new Blob([html]).size > spaces.APP_HTML_MAX_BYTES
    const shownTools = useMemo(() => ALL_TOOLS.filter((t) => toolLabel(t).includes(filter.trim().toLowerCase())), [filter])
    // A new app needs its page; a new version may change only its name or what it may do.
    const ready = name.trim().length > 0 && !tooBig && (app ? true : html.trim().length > 0)

    const save = async (): Promise<void> => {
        setBusy(true)
        setSaveError(null)
        try {
            const fields = { name: name.trim(), description: description.trim(), tools: [...tools] }
            const { app: saved } = app
                ? await window.ipc.invoke('spaces:updateApp', { orgId, appId: app.id, patch: { ...fields, icon: icon.trim(), ...(html.trim() ? { html } : {}) } })
                : await window.ipc.invoke('spaces:createApp', { orgId, app: { ...fields, ...(icon.trim() ? { icon: icon.trim() } : {}), html } })
            onSaved(saved)
        } catch (err) {
            setSaveError(err instanceof Error ? err.message : 'Could not save the app')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent size="xl">
                <DialogHeader>
                    <DialogTitle>{app ? `New version of ${from!.name}` : 'New app'}</DialogTitle>
                    <DialogDescription>
                        One self-contained HTML page. It is saved as a draft: you can preview it, and an admin turns it on for everyone.
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <div className="flex gap-2">
                        <Input aria-label="Icon" placeholder="🙂" value={icon} maxLength={16} onChange={(e) => setIcon(e.target.value)} className="w-16 text-center" />
                        <Input aria-label="Name" placeholder="Name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} className="flex-1" autoFocus />
                    </div>
                    <Input aria-label="Description" placeholder="What it is for" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">Page</span>
                            <input type="file" accept=".html,.htm,text/html" aria-label="Choose an HTML file" className="text-sm text-muted-foreground"
                                onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then(setHtml) }} />
                        </div>
                        <Textarea aria-label="HTML" value={html} onChange={(e) => setHtml(e.target.value)} rows={6} spellCheck={false} size="sm" className="font-mono"
                            placeholder={app ? 'Leave empty to keep the page as it is, or paste the whole new page' : '<!doctype html>…'} />
                        {tooBig && <p className="text-sm text-destructive">The page is over the {Math.round(spaces.APP_HTML_MAX_BYTES / 1024)} KB limit.</p>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">What it may do, as whoever uses it{tools.size > 0 ? ` (${tools.size})` : ''}</span>
                            <Input aria-label="Filter actions" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-40" />
                        </div>
                        <Card size="sm" role="group" aria-label="Actions the app may use" className="grid max-h-40 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto">
                            {shownTools.map((tool) => (
                                <label key={tool} className="flex items-center gap-2 text-sm text-foreground">
                                    <Checkbox checked={tools.has(tool)} onChange={(e) => setTools((now) => {
                                        const next = new Set(now)
                                        if (e.target.checked) next.add(tool)
                                        else next.delete(tool)
                                        return next
                                    })} />
                                    <span className="truncate">{toolLabel(tool)}</span>
                                </label>
                            ))}
                        </Card>
                        <p className="text-sm text-muted-foreground">Tick only what the page calls with <code>rowboat.call</code>. With none ticked it can still keep its own data.</p>
                    </div>
                    {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
                    <Button onClick={() => void save()} disabled={!ready || busy}>{busy ? 'Saving…' : 'Save draft'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
