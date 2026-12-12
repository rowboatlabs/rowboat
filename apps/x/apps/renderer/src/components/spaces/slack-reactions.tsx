import { useState } from 'react'
import type { spaces } from '@x/shared'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/kit/dialog'
import { Button, Pressable } from '@/components/kit/button'
import { replaceShortcodes } from '@/lib/emoji-data'

export function SlackReactions({ message, onReact }: { message: spaces.Message; onReact?: (message: spaces.Message, emoji: string) => void }) {
    const reactions = message.author.slack?.reactions ?? []
    const [selected, setSelected] = useState<number | null>(null)
    const reaction = selected === null ? undefined : reactions[selected]
    const emoji = reaction ? replaceShortcodes(`:${reaction.name}:`) : ''
    return <>
        <div className="mt-1 flex flex-wrap gap-1">{reactions.map((r, i) =>
            // Exception (kit/button): a historical reaction, drawn as Rowboat's own reaction chips are (message-row.tsx).
            <Pressable key={i} className="spaces-reaction inline-flex items-center gap-1 rounded-full border border-border bg-background hover:bg-accent" onClick={() => setSelected(i)} aria-label={`Slack reaction ${r.name}, ${r.count}`}>
                <span className="text-lg leading-none">{replaceShortcodes(`:${r.name}:`)}</span>
                <span className="text-sm font-medium leading-none tabular-nums text-muted-foreground">{r.count} Slack</span>
            </Pressable>)}</div>
        <Dialog open={!!reaction} onOpenChange={open => { if (!open) setSelected(null) }}><DialogContent size="lg">
            <DialogHeader><DialogTitle>{emoji} · {reaction?.count} Slack reactions</DialogTitle><DialogDescription>Historical reactions from the export. These are separate from Rowboat reactions.</DialogDescription></DialogHeader>
            <ul className="max-h-60 overflow-auto text-sm">{reaction?.users.map(user => <li key={user.id}>{user.name}</li>)}</ul>
            {reaction && reaction.count > reaction.users.length && <p className="text-xs text-muted-foreground">Slack did not include every reacting profile in this export.</p>}
            {onReact && reaction && emoji !== `:${reaction.name}:` && <Button onClick={() => { onReact(message, emoji); setSelected(null) }}>Toggle my {emoji} reaction in Rowboat</Button>}
        </DialogContent></Dialog>
    </>
}
