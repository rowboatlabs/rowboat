import { useState } from 'react'
import { Copy, Eye, EyeOff, KeyRound, X as XIcon } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { getIntlLocale, t, useI18n } from '@/i18n'

// Secrets in a thread (Harbor spec §8, 2026-11-04, "secrets card" in Main): a
// person shares an API key with the people and agents a message mentions, and
// the rest of the space sees only the card, never the value. Harbor decides
// the readers from the mentions when the message is posted; the composer shows
// the same list first, so a stray mention is seen before it is sent.

/** A secret waiting in the composer, value and all, until the message is sent. */
export interface DraftSecret {
    name: string
    value: string
}

/** The wire's name rule (protocol SecretName): an environment variable's. */
const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

/** "Harsh, Gagan and Scout". */
function readersLabel(readers: string[], names: ReadonlyMap<string, string>, selfMemberId?: string): string {
    const labels = readers.map((id) => (id === selfMemberId ? t('approval.youLower') : names.get(id) ?? t('secrets.aMember')))
    return new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(labels)
}

export function AddSecretDialog({ open, onOpenChange, readers, names, onAdd }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Who the draft mentions, who will read it. */
    readers: string[]
    names: ReadonlyMap<string, string>
    onAdd: (secret: DraftSecret) => void
}) {
    return <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
            {/* Mounted per opening, so each one starts empty. */}
            <SecretForm readers={readers} names={names} onAdd={onAdd} onClose={() => onOpenChange(false)} />
        </DialogContent>
    </Dialog>
}

function SecretForm({ readers, names, onAdd, onClose }: {
    readers: string[]
    names: ReadonlyMap<string, string>
    onAdd: (secret: DraftSecret) => void
    onClose: () => void
}) {
    const [name, setName] = useState('')
    const [value, setValue] = useState('')
    const nameOk = SECRET_NAME_RE.test(name)
    const { t: tr } = useI18n()
    const ready = readers.length > 0 && nameOk && value.length > 0
    const add = () => {
        if (!ready) return
        onAdd({ name, value })
        onClose()
    }
    return <>
        <DialogHeader>
            <DialogTitle>{tr('composer.addSecret')}</DialogTitle>
            <DialogDescription>
                {readers.length === 0
                    ? tr('secrets.mentionFirst')
                    : tr('secrets.readableByHint', { readers: readersLabel(readers, names) })}
            </DialogDescription>
        </DialogHeader>
        {readers.length > 0 && (
            <div className="flex flex-col gap-3">
                <Input autoFocus aria-label={tr('newSpace.nameLabel')} placeholder="OPENAI_API_KEY" value={name} spellCheck={false}
                    onChange={(e) => setName(e.target.value.trim())} />
                {name && !nameOk && <span className="-mt-2 text-sm text-destructive">{tr('secrets.nameInvalid')}</span>}
                <Input aria-label={tr('secrets.valueLabel')} type="password" autoComplete="off" placeholder={tr('secrets.valueLabel')} value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && add()} />
            </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button onClick={add} disabled={!ready}>{tr('secrets.addSecretBtn')}</Button>
        </div>
    </>
}

/** The composer's chips: what this message will share, and with whom, removable before sending. */
export function DraftSecretChips({ secrets, readers, names, onRemove }: {
    secrets: DraftSecret[]
    readers: string[]
    names: ReadonlyMap<string, string>
    onRemove: (secret: DraftSecret) => void
}) {
    if (secrets.length === 0) return null
    return <>
        {secrets.map((s) => (
            <Card asChild key={s.name} size="none" className="inline-flex max-w-56 items-center gap-1.5 px-2 py-1 text-sm text-foreground">
                <span data-draft-secret={s.name}>
                    <KeyRound className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono">{s.name}</span>
                    <IconButton type="button" onClick={() => onRemove(s)} label={t('picker.removeItem', { title: s.name })} size="xs"
                        className="shrink-0">
                        <XIcon />
                    </IconButton>
                </span>
            </Card>
        ))}
        <span data-draft-secret-readers className={readers.length === 0 ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
            {readers.length === 0 ? t('secrets.mentionWhoReads') : t('secrets.readableBy', { readers: readersLabel(readers, names) })}
        </span>
    </>
}

/**
 * The card on a posted message: its secrets' names and readers. A reader who
 * is a person reveals a value here, fetched on demand and never kept; the
 * value never reaches anyone else's client.
 */
export function MessageSecretsCard({ orgId, message, memberNames, selfMemberId }: {
    orgId?: string
    message: Pick<spaces.Message, 'id' | 'spaceId' | 'secrets'>
    memberNames: ReadonlyMap<string, string>
    selfMemberId?: string
}) {
    const secrets = message.secrets
    if (!secrets) return null
    const reader = orgId !== undefined && selfMemberId !== undefined && secrets.readers.includes(selfMemberId)
    return (
        <div className="mt-1 flex flex-col gap-1" data-message-secrets>
            {secrets.names.map((name) => (
                <SecretRow key={name} name={name} reveal={reader ? { orgId: orgId!, spaceId: message.spaceId, messageId: message.id } : undefined} />
            ))}
            <span className="text-sm text-muted-foreground">{t('secrets.readableByOnly', { readers: readersLabel(secrets.readers, memberNames, selfMemberId) })}</span>
        </div>
    )
}

function SecretRow({ name, reveal }: { name: string; reveal?: { orgId: string; spaceId: string; messageId: string } }) {
    const { t: tr } = useI18n()
    const [value, setValue] = useState<string | null>(null)
    const [loading, setLoading] = useState(false)
    const show = async () => {
        if (!reveal || loading) return
        setLoading(true)
        try {
            setValue((await window.ipc.invoke('spaces:readMessageSecret', { ...reveal, name })).value)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : tr('secrets.readFailed'))
        } finally {
            setLoading(false)
        }
    }
    const copy = async () => {
        if (value === null) return
        await navigator.clipboard.writeText(value)
        toast.success(tr('secrets.copiedToast', { name }))
    }
    return (
        <Card asChild variant="soft" size="none" className="inline-flex w-fit max-w-full items-center gap-1.5 px-2 py-1 text-sm">
            <span>
                <KeyRound className="size-3 shrink-0 text-muted-foreground" />
                <span className="font-mono">{name}</span>
                {value !== null && <span data-secret-value className="truncate font-mono text-foreground">{value}</span>}
                {reveal && (value === null ? (
                    <TextButton type="button" variant="muted" onClick={() => void show()} aria-label={tr('secrets.revealItem', { name })}
                        className="inline-flex items-center gap-1">
                        {loading ? <Spinner size="xs" /> : <Eye className="size-3" />}
                        <span>{tr('secrets.reveal')}</span>
                    </TextButton>
                ) : (
                    <>
                        <IconButton type="button" onClick={() => void copy()} label={tr('secrets.copyItem', { name })} size="xs">
                            <Copy />
                        </IconButton>
                        <IconButton type="button" onClick={() => setValue(null)} label={tr('secrets.hideItem', { name })} size="xs">
                            <EyeOff />
                        </IconButton>
                    </>
                ))}
            </span>
        </Card>
    )
}
