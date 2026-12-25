import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, Hash } from 'lucide-react'
import { SpacesClient, SpacesRequestError } from '@x/spaces-client'
import type { spaces } from '@x/shared'
import { PUBLIC_MESSAGE_MAX } from '@x/shared/dist/spaces.js'
import { Badge } from '@/components/kit/badge'
import { Button, TextButton } from '@/components/kit/button'
import { EmptyState, ErrorState, LoadingState, PaneHeader } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { Textarea } from '@/components/kit/textarea'
import { OrbFace } from '@/components/spaces/huddle-orb'
import { Streamdown } from '@/components/streamdown'
import { userMessageRemarkPlugins } from '@/lib/markdown-render'
import { avatarColorClass, formatFeedTime, formatFullTimestamp, initials } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'
import { beginSignIn, hasSession } from './account'
import { parsePublicPath, publicOrgUrl, publicPath, type PublicTarget } from './public-route'
import { mergeNewest, type Listing } from './public-listing'
import { harborSession } from './session'

// A public space as someone outside the org sees it (2026-12-25, "public
// showcase" in rowboat; harbor spec §5 Public spaces). A page of its own, not
// the app with things hidden: it knows only the public face's shapes, so
// there is nothing members-only here to leak. It reads with no credential and
// asks again every few seconds, since the live socket is members' only.

const POLL_MS = 15_000
const DRAFT_KEY = 'rowboat.spaces.web.public-draft.v1'

const reasonOf = (err: unknown) => err instanceof Error ? err.message : 'Something went wrong.'

export function PublicSpacePage() {
    const [target, setTarget] = useState(() => parsePublicPath(window.location.pathname))
    useEffect(() => {
        const read = () => setTarget(parsePublicPath(window.location.pathname))
        window.addEventListener('popstate', read)
        return () => window.removeEventListener('popstate', read)
    }, [])
    const base = target ? publicOrgUrl(target.address) : null
    if (!target || !base) return <Shell><EmptyState align="center" title="This link doesn’t open a public space">Ask whoever sent it for a new one.</EmptyState></Shell>
    const go = (threadId?: string) => {
        const next = { address: target.address, spaceId: target.spaceId, ...(threadId ? { threadId } : {}) }
        window.history.pushState(null, '', publicPath(next))
        setTarget(next)
    }
    // Keyed by the thread: the stream and each thread load, scroll and draft on their own.
    return <PublicConversation key={target.threadId ?? ''} base={base} target={target} go={go} />
}

function Shell({ title, children }: { title?: ReactNode; children: ReactNode }) {
    return (
        <main className="spaces-surface flex h-svh min-w-0 flex-1 flex-col bg-background">
            <PaneHeader as="header" className="gap-3 px-5">
                <img src="/logo-only.png" alt="Rowboat" className="size-6 shrink-0 rounded-md" />
                <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
                {/* What someone who likes it should do next: start their own, not stay a visitor here. */}
                <Button size="sm" asChild><a href="/">Create your own org</a></Button>
            </PaneHeader>
            {children}
        </main>
    )
}

function PublicConversation({ base, target, go }: { base: string; target: PublicTarget; go: (threadId?: string) => void }) {
    const { spaceId, threadId } = target
    const client = useMemo(() => new SpacesClient({ baseUrl: base, token: harborSession }), [base])
    const [listing, setListing] = useState<Listing | null>(null)
    const [error, setError] = useState<{ gone: boolean; message: string } | null>(null)
    const [loadingOlder, setLoadingOlder] = useState(false)
    const scroller = useRef<HTMLDivElement>(null)
    // Follow the newest message only while the reader is at the bottom.
    const pinned = useRef(true)

    const read = useCallback((before?: number): Promise<Listing> =>
        threadId ? client.readPublicThread(spaceId, threadId, before) : client.readPublicSpace(spaceId, before), [client, spaceId, threadId])
    const refresh = useCallback(async () => {
        try {
            const newest = await read()
            setListing((shown) => mergeNewest(shown, newest))
            setError(null)
        } catch (err) {
            // Closed since it was opened, or never public: what is on screen goes too.
            const gone = err instanceof SpacesRequestError && err.status === 404
            if (gone) setListing(null)
            setError({ gone, message: reasonOf(err) })
        }
    }, [read])

    useEffect(() => {
        void refresh()
        const tick = () => { if (document.visibilityState === 'visible') void refresh() }
        const timer = setInterval(tick, POLL_MS)
        document.addEventListener('visibilitychange', tick)
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
    }, [refresh])

    const newestId = listing?.messages.at(-1)?.id
    useEffect(() => {
        const el = scroller.current
        if (el && pinned.current) el.scrollTop = el.scrollHeight
    }, [newestId])

    const spaceName = listing?.space.name
    const orgName = listing?.space.orgName
    useEffect(() => { if (spaceName) document.title = `#${spaceName} · ${orgName}` }, [spaceName, orgName])

    const loadOlder = async () => {
        const before = listing?.messages[0]?.offset
        if (before === undefined || loadingOlder) return
        setLoadingOlder(true)
        const el = scroller.current
        const fromBottom = el ? el.scrollHeight - el.scrollTop : 0
        try {
            const older = await read(before)
            setListing((shown) => shown && { ...shown, messages: [...older.messages.filter((m) => m.offset < (shown.messages[0]?.offset ?? before)), ...shown.messages], hasMore: older.hasMore })
            // Hold the reader's place: what they were reading moved down by what came in above it.
            requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - fromBottom })
        } catch (err) {
            setError({ gone: false, message: reasonOf(err) })
        } finally {
            setLoadingOlder(false)
        }
    }

    if (!listing) {
        return <Shell>{error
            ? error.gone
                ? <EmptyState align="center" title={threadId ? 'This conversation isn’t public' : 'This space isn’t public'}>It may have been closed, or the link may be wrong.</EmptyState>
                : <ErrorState align="center" title="Couldn’t load this space" onRetry={() => void refresh()}>{error.message}</ErrorState>
            : <LoadingState align="center" />}</Shell>
    }
    const { space, root, messages } = listing
    const title = <>
        {threadId && <Button variant="ghost" size="sm" onClick={() => go()}><ArrowLeft /> Back</Button>}
        <span className="flex min-w-0 items-center gap-1 text-base font-medium"><Hash className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{space.name}</span></span>
        <span className="hidden truncate text-sm text-muted-foreground sm:inline">{space.orgName}</span>
        <Badge>Public</Badge>
    </>
    return (
        <Shell title={title}>
            <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" onScroll={(e) => {
                const el = e.currentTarget
                pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
            }}>
                <div className="mx-auto flex max-w-3xl flex-col py-4">
                    {root && <div className="border-b border-border pb-2"><PublicRow base={base} spaceId={spaceId} message={root} /></div>}
                    {listing.hasMore && <div className="flex justify-center py-2"><Button variant="outline" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? 'Loading…' : 'Show earlier messages'}</Button></div>}
                    {messages.map((m) => <PublicRow key={m.id} base={base} spaceId={spaceId} message={m} {...(threadId ? {} : { onOpenThread: () => go(m.id), canReply: space.access.post })} />)}
                    {messages.length === 0 && <EmptyState align="center" size="sm" title={threadId ? 'No replies yet' : 'Nothing here yet'} />}
                </div>
            </div>
            {space.access.post && <PublicComposer client={client} target={target} space={space} {...(root ? { threadRoot: root.id } : {})}
                onPosted={(message, asked) => {
                    pinned.current = true
                    // The agent answers in the message's thread, so an ask goes there to wait for it.
                    if (asked && !threadId) go(message.id)
                    else void refresh()
                }} />}
        </Shell>
    )
}

const CARD: Record<NonNullable<spaces.PublicMessage['card']>, string> = {
    approval: 'An approval request, for this team only.',
    event: 'A calendar event, for this team only.',
    task: 'A task, for this team only.',
    'org chart': 'A change to the org chart, for this team only.',
    browser: 'A browser session, for this team only.',
}

function PublicRow({ base, spaceId, message, onOpenThread, canReply }: {
    base: string
    spaceId: string
    message: spaces.PublicMessage
    onOpenThread?: () => void
    canReply?: boolean
}) {
    const { author } = message
    const aside = message.deleted ? 'This message was deleted' : message.card ? CARD[message.card] : null
    return (
        <article className="flex gap-3 px-5 py-2">
            <PublicAvatar base={base} author={author} />
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="text-base font-bold leading-[22px]">{author.name}</span>
                    {author.kind === 'agent' && <Badge className="self-center">Agent</Badge>}
                    {author.visitor && <Badge className="self-center">Visitor</Badge>}
                    <time dateTime={message.postedAt} title={formatFullTimestamp(message.postedAt)} className="text-muted-foreground">{formatFeedTime(message.postedAt)}</time>
                    {message.edited && <span className="text-muted-foreground">(edited)</span>}
                </div>
                {aside ? <p className="text-base italic leading-relaxed text-muted-foreground">{aside}</p> : <PublicBody base={base} spaceId={spaceId} body={message.body} />}
                {message.reactions.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{message.reactions.map((r) => <Badge key={r.emoji} variant="outline" size="lg" pill>{r.emoji} {r.count}</Badge>)}</div>}
                {onOpenThread && (message.replyCount > 0 || canReply) && !(message.deleted && message.replyCount === 0) && (
                    <TextButton variant={message.replyCount > 0 ? 'link' : 'muted'} className="mt-1 text-sm" onClick={onOpenThread}>
                        {message.replyCount === 0 ? 'Reply' : message.replyCount === 1 ? '1 reply' : `${message.replyCount} replies`}
                    </TextButton>
                )}
            </div>
        </article>
    )
}

// The public is sent no member ids, so a face's colour comes from the name.
function PublicAvatar({ base, author }: { base: string; author: spaces.PublicAuthor }) {
    if (author.avatar) return <img src={`${base}${author.avatar}`} alt="" className={cn('mt-0.5 size-9 shrink-0 object-cover', author.kind === 'agent' ? 'rounded-full' : 'rounded-md')} />
    if (author.kind === 'agent') return <OrbFace id={author.name} name={author.name} className="mt-0.5 size-9" />
    return <span aria-hidden className={cn('mt-0.5 inline-flex size-9 shrink-0 select-none items-center justify-center rounded-md text-sm font-semibold leading-none', avatarColorClass(author.name))}>{initials(author.name)}</span>
}

function PublicBody({ base, spaceId, body }: { base: string; spaceId: string; body: string }) {
    const files = `${base}/v1/public/spaces/${spaceId}/blobs/`
    // A file here is a path on the org's address; the page is on another.
    const text = useMemo(() => body.replaceAll(`](/v1/public/spaces/${spaceId}/blobs/`, `](${files}`), [body, spaceId, files])
    const components = useMemo(() => ({
        // Only this space's own pictures load by themselves. Anyone may write here, and an
        // image from elsewhere would tell its host about everyone who reads the page.
        img: ({ src, alt }: { src?: string | Blob; alt?: string }) => {
            if (typeof src !== 'string') return null
            return src.startsWith(files)
                ? <img src={src} alt={alt ?? ''} className="my-1 max-h-80 max-w-full rounded-lg border border-border" />
                : <OutLink href={src}>{alt || src}</OutLink>
        },
        a: ({ href, children }: { href?: string; children?: ReactNode }) => <OutLink href={href}>{children}</OutLink>,
    }), [files])
    return <Streamdown mode="static" className="space-markdown-body" components={components} remarkPlugins={userMessageRemarkPlugins}>{text}</Streamdown>
}

function OutLink({ href, children }: { href?: string | undefined; children?: ReactNode }) {
    return <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-link underline-offset-2 hover:underline">{children}</a>
}

interface Draft { path: string; text: string; ask: boolean }

/** What was being written when the visitor left to sign in, taken once, on the page it was written on. */
function takeDraft(path: string): Draft | null {
    try {
        const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null') as Draft | null
        if (draft?.path !== path) return null
        sessionStorage.removeItem(DRAFT_KEY)
        return draft
    } catch {
        return null
    }
}

function PublicComposer({ client, target, space, threadRoot, onPosted }: {
    client: SpacesClient
    target: PublicTarget
    space: spaces.PublicSpace
    threadRoot?: string
    onPosted: (message: spaces.PublicMessage, asked: boolean) => void
}) {
    const path = publicPath(target)
    const [text, setText] = useState('')
    const [ask, setAsk] = useState(false)
    const [busy, setBusy] = useState(false)
    const [note, setNote] = useState<string | null>(null)
    // In an effect, not a state initializer: taking it removes it, and StrictMode runs an initializer twice.
    useEffect(() => {
        const draft = takeDraft(path)
        if (draft) { setText(draft.text); setAsk(draft.ask) }
    }, [path])
    const signedIn = hasSession()
    const agent = space.access.agents ? space.agentName : undefined
    const asking = ask && agent !== undefined

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (busy || (signedIn && !text.trim())) return
        setBusy(true)
        setNote(null)
        try {
            if (!signedIn) {
                sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ path, text, ask } satisfies Draft))
                await beginSignIn(path)
            }
            const { message, agentRefusal } = await client.postPublicMessage(space.id, { body: text, ...(threadRoot ? { threadRoot } : {}), ...(asking ? { askAgent: true } : {}) })
            setText('')
            if (agentRefusal) setNote(agentRefusal)
            onPosted(message, asking && !agentRefusal)
        } catch (err) {
            setNote(reasonOf(err))
        } finally {
            setBusy(false)
        }
    }
    return (
        <form onSubmit={(e) => void submit(e)} className="mx-auto w-full max-w-3xl shrink-0 space-y-2 px-5 pb-5 pt-2">
            <Textarea aria-label={threadRoot ? 'Reply' : `Message #${space.name}`} placeholder={threadRoot ? 'Reply…' : `Message #${space.name}`} value={text} maxLength={PUBLIC_MESSAGE_MAX} rows={2}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} />
            <div className="flex flex-wrap items-center gap-3">
                {agent !== undefined && <label className="flex items-center gap-2 text-sm text-muted-foreground"><Switch checked={ask} onCheckedChange={setAsk} aria-label={`Ask ${agent}`} /> Ask {agent}</label>}
                <p role="status" className="min-w-0 flex-1 text-sm max-sm:order-first max-sm:basis-full text-muted-foreground">{note ?? 'What you post here is public, with your name.'}</p>
                <Button type="submit" size="sm" className="ml-auto" disabled={busy || (signedIn && !text.trim())}>{signedIn ? 'Post' : 'Sign in to post'}</Button>
            </div>
        </form>
    )
}
