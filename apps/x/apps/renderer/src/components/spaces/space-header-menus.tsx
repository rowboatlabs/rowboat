import { useRef, useState, type RefObject } from 'react'
import { Bookmark, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Hash, Link as LinkIcon, Lock, Mail, MessagesSquare, Plus, Rows3, Settings, UserPlus, Users } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, RowButton } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/kit/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/kit/popover'
import { toast } from '@/components/kit/toast'
import { MemberAvatar } from '@/components/spaces/atoms'
import { BookmarksPanel } from '@/components/spaces/bookmarks'
import { InviteLinkPanel } from '@/components/spaces/invite-link'
import { MemberDirectory } from '@/components/spaces/member-directory'
import { directoryGroups, type DirectoryTab } from '@/lib/spaces-member-groups'
import { SearchField } from '@/components/kit/search-field'
import { STREAM_READ_KEY } from '@/hooks/use-space-chat'
import { moveBetweenRows } from '@/lib/arrow-keys'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { cn } from '@/lib/utils'

// A space header's two menus (2026-12-12, "structure" in rowboat): they lived
// inside SpacePane (spaces-view.tsx), whose 28 pieces of state included their
// open and sub-view flags. Each now keeps its own, and takes what it shows.
//
//   SpaceTitleMenu   the space's name: what it is, its settings, Pinned & saved
//                    (a panel in the menu's place), and the stream's choices
//   SpacePeopleMenu  the people and agents counts: the members dialog, and inviting

/** A row in the menus' panels (Pinned & saved, Invite): the kit's RowButton at menu size. */
const MENU_ROW = 'flex min-h-8 items-center gap-2.5 px-2.5 py-1.5 text-sm [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

export function SpaceTitleMenu({ org, space, spaceTitle, isDirect, isSelf, directOtherId, members, online, selfName, canAdminSpace, member, writable, streamView, topics, titleRef, onNavigate, onOpenSettings, onOpenScheduled, onMarkAllRead, onToggleRepliesInline }: {
    org: { id: string; name: string; address: string; memberId: string }
    space: spaces.Space
    spaceTitle: string
    isDirect: boolean
    isSelf: boolean
    directOtherId: string
    members: readonly spaces.Member[]
    /** How many members are here now. */
    online: number
    selfName: string
    canAdminSpace: boolean
    /** Whether you are a member (Mark all as read). */
    member: boolean
    writable: boolean
    streamView: 'inline' | 'threads'
    topics: Parameters<typeof BookmarksPanel>[0]['topics']
    titleRef: RefObject<HTMLButtonElement | null>
    onNavigate: Parameters<typeof BookmarksPanel>[0]['onNavigate']
    onOpenSettings: () => void
    onOpenScheduled: () => void
    onMarkAllRead: () => void
    onToggleRepliesInline: () => void
}) {
    const [titleMenuOpen, setTitleMenuOpen] = useState(false)
    // Pinned & saved swaps in for the menu, as a panel.
    const [titleMenuView, setTitleMenuView] = useState<'menu' | 'bookmarks'>('menu')
    const panelOpening = useRef(false)
    const navigateToMessage = onNavigate
    return <>
            {/* The space's menu (2026-12-12, "controls" in rowboat): the kit's DropdownMenu, so the arrow
                keys, type-to-jump and a screen reader's "menu" come with it; it was a popover of buttons.
                Pinned & saved opens as a panel in its place, with a way back to the menu. */}
            <Popover open={titleMenuView === 'bookmarks'} onOpenChange={(open) => { if (!open) setTitleMenuView('menu') }}>
            <DropdownMenu open={titleMenuOpen} onOpenChange={setTitleMenuOpen}>
                <PopoverAnchor asChild>
                <DropdownMenuTrigger asChild>
                        <Button
                            ref={titleRef}
                            type="button"
                            variant="ghost"
                            aria-label={isDirect ? 'Conversation menu' : 'Space menu'}
                            className="group min-w-0 max-w-[320px] shrink"
                        >
                            <span className={cn('flex min-w-0 items-center', isDirect ? 'gap-1.5' : 'gap-0.5')}>
                                {isDirect
                                    ? <MemberAvatar id={directOtherId} name={spaceTitle} size="sm" />
                                    : space.visibility === 'open' ? <Hash className="size-4 shrink-0 text-muted-foreground" /> : <Lock aria-label="Private space" className="size-4 shrink-0 text-muted-foreground" />}
                                {/* Exception (kit/page): the space's name, drawn inside the Spaces header bar at chrome size. */}
                                <h1 className="truncate text-base font-semibold text-foreground">{spaceTitle}</h1>
                            </span>
                            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
                        </Button>
                </DropdownMenuTrigger>
                </PopoverAnchor>
                <DropdownMenuContent align="start" sideOffset={6} className="w-[300px]"
                    // Opening Pinned & saved: focus goes to the panel, not back to the title.
                    onCloseAutoFocus={(event) => { if (panelOpening.current) { panelOpening.current = false; event.preventDefault() } }}>
                    <div className="px-2.5 pb-3 pt-2">
                            <div className={cn('flex items-center text-base font-semibold', isDirect ? 'gap-1.5' : 'gap-0.5')}>
                                {isDirect
                                    ? <MemberAvatar id={directOtherId} name={spaceTitle} size="sm" />
                                        : space.visibility === 'open' ? <Hash className="size-3.5 text-muted-foreground" /> : <Lock aria-label="Private space" className="size-3.5 text-muted-foreground" />}
                                <span className="truncate">{spaceTitle}</span>
                            </div>
                            <div className="mt-1 text-sm leading-relaxed text-muted-foreground">
                                {isSelf
                                    ? `Your notes in ${org.name} — just you and your agent`
                                    : isDirect ? `A direct message in ${org.name} — just the two of you` : `${space.visibility === 'open' ? 'An open' : 'A private'} ${space.autonomous ? 'autonomous ' : ''}space in ${org.name}`}
                                {/* Who runs an autonomous space (2026-12-02): its DRI, named for everyone, since settings are an admin's. */}
                                {!isDirect && space.autonomous && <span data-space-dri className="block">{space.dri ? `Run by ${members.find((m) => m.id === space.dri)?.displayName ?? 'its DRI'}, its DRI` : 'Its DRI left: no agent runs it'}</span>}
                            </div>
                            <div className="mt-2 text-sm text-muted-foreground">
                                {members.length} {members.length === 1 ? 'member' : 'members'}
                                {online > 0 && ` · ${online} online`}
                            </div>
                        </div>
                    {canAdminSpace && <DropdownMenuItem onSelect={() => onOpenSettings()}><Settings aria-hidden="true" /> Space settings</DropdownMenuItem>}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => { panelOpening.current = true; setTitleMenuView('bookmarks') }}>
                        <Bookmark /> Pinned & saved <ChevronRight className="ml-auto" />
                    </DropdownMenuItem>
                    {LOCAL_RUNTIME && (
                        <DropdownMenuItem disabled={!writable} onSelect={() => onOpenScheduled()}>
                            <Clock /> Scheduled messages
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem disabled={!member} onSelect={() => onMarkAllRead()}>
                        <Check /> Mark all as read
                    </DropdownMenuItem>
                    {/* Replies inline or in threads (2026-10-25): this space's choice, kept on this device. */}
                    <DropdownMenuItem onSelect={() => onToggleRepliesInline()}>
                        {streamView === 'inline' ? <><MessagesSquare /> Show replies in threads</> : <><Rows3 /> Show replies inline</>}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void copySpacesLink(spaces.spaceUrl(org.address, space.id))}>
                        <LinkIcon /> {isDirect ? 'Copy conversation link' : 'Copy space link'}
                    </DropdownMenuItem>
                    {isDirect && (
                        <DropdownMenuItem onSelect={() => void copySpacesLink(spaces.memberUrl(org.address, directOtherId))}>
                            <LinkIcon /> Copy member link
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    {/* Who you are here; choosing it copies your member id. */}
                    <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(org.memberId).then(() => toast.success('Member id copied'), () => toast.error('Could not copy'))}
                        className="text-muted-foreground">
                        <span className="shrink-0">You are</span>
                        <span className="min-w-0 truncate rounded-xs bg-[var(--stream-you-wash)] px-[3px] py-px font-medium text-[var(--stream-you-ink)]">@{selfName}</span>
                        <span className="ml-auto min-w-0 truncate font-mono text-xs">{org.memberId}</span>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
                <PopoverContent align="start" sideOffset={6} className="w-[300px] p-1.5">
                    <div className="spaces-subview">
                        <RowButton type="button" className={cn(MENU_ROW, 'font-medium')} onClick={() => { setTitleMenuView('menu'); setTitleMenuOpen(true) }}>
                            <ChevronLeft /> Pinned & saved
                        </RowButton>
                        <div className="spaces-menu-sep" />
                        <BookmarksPanel orgId={org.id} spaceId={space.id} streamKey={STREAM_READ_KEY} topics={topics}
                            onNavigate={navigateToMessage} onClose={() => setTitleMenuView('menu')} />
                    </div>
                </PopoverContent>
            </Popover>
    </>
}

export function SpacePeopleMenu({ org, space, title, members, hereSet, isDirect, writable, mayInvite, mayAdd = true, onAddMembers, onCopyInvite }: {
    /** False for a guest, who adds nobody (harbor spec §4 Guests, 2026-12-10). */
    mayAdd?: boolean
    org: { id: string; name: string; memberId: string }
    space: spaces.Space
    /** The dialog's heading: the space's name, or a DM's other member. */
    title: string
    members: readonly spaces.Member[]
    hereSet: ReadonlySet<string>
    isDirect: boolean
    writable: boolean
    mayInvite: boolean
    onAddMembers: (kind: 'people' | 'agents') => void
    onCopyInvite: () => Promise<void>
}) {
    // Which tab the dialog is open on, or null while it is closed.
    const [openTab, setOpenTab] = useState<DirectoryTab | null>(null)
    // Invite swaps in for the roster, in place.
    const [view, setView] = useState<'list' | 'invite'>('list')
    const [query, setQuery] = useState('')
    const open = (tab: DirectoryTab) => { setView('list'); setQuery(''); setOpenTab(tab) }
    const close = () => setOpenTab(null)
    const { people, agents } = directoryGroups(members, hereSet)
    const canAdd = writable && !isDirect && mayAdd
    const pill = 'gap-1.5 px-2 tabular-nums [&_svg]:size-3.5'
    const actions = (tab: DirectoryTab) => canAdd && !query.trim() && (
        <div className="flex flex-col gap-0.5 pb-1">
            {tab === 'people' ? <>
                <RowButton data-row type="button" className={MENU_ROW_LG} onClick={() => { close(); onAddMembers('people') }}>
                    <span className={ADD_TILE}><UserPlus /></span> Add people from {org.name}
                </RowButton>
                {mayInvite && <>
                    <RowButton data-row type="button" className={MENU_ROW_LG} onClick={() => setView('invite')}>
                        <span className={ADD_TILE}><Mail /></span> {`Invite to ${org.name}`}
                    </RowButton>
                    <RowButton data-row type="button" className={MENU_ROW_LG} onClick={() => void onCopyInvite()}>
                        <span className={ADD_TILE}><LinkIcon /></span> Copy invite link
                    </RowButton>
                </>}
            </> : (
                <RowButton data-row type="button" className={MENU_ROW_LG} onClick={() => { close(); onAddMembers('agents') }}>
                    <span className={ADD_TILE}><Plus /></span> Add agents from {org.name}
                </RowButton>
            )}
        </div>
    )
    return <>
            {/* Two counts, as Slack's channel header has (2026-12-22, Harsh): people,
                and agents & apps. Each opens the members dialog on its own tab, with
                adding and inviting on top (a DM's membership is fixed). It was one
                face pile opening a popover. */}
            <div className="flex items-center gap-0.5">
                <Button type="button" variant="ghost" size="sm" className={pill} onClick={() => open('people')}
                    aria-label={`People — ${people.length}${hereSet.size > 0 ? `, ${hereSet.size} online` : ''}`}
                    tooltip={hereSet.size > 0 ? `${people.length} people · ${hereSet.size} online` : `${people.length} people`}>
                    <Users aria-hidden="true" />
                    <span>{people.length}</span>
                    {hereSet.size > 0 && <span aria-hidden="true" className="-ml-0.5 size-1.5 rounded-full bg-success" />}
                </Button>
                <Button type="button" variant="ghost" size="sm" className={pill} onClick={() => open('agents')}
                    aria-label={`Agents & apps — ${agents.length}`} tooltip={`${agents.length} agents & apps`}>
                    <Bot aria-hidden="true" />
                    <span>{agents.length}</span>
                </Button>
            </div>
            <Dialog open={openTab !== null} onOpenChange={(o) => { if (!o) close() }}>
                <DialogContent size="lg" onKeyDown={moveBetweenRows} className="flex flex-col gap-3 overflow-hidden p-4 pt-3.5">
                    {view === 'invite' ? <>
                        <DialogTitle asChild>
                            <RowButton type="button" className={cn(MENU_ROW, 'mr-8 font-medium')} onClick={() => setView('list')}>
                                <ChevronLeft /> {`Invite to ${org.name}`}
                            </RowButton>
                        </DialogTitle>
                        <DialogDescription className="sr-only">Invite people to {title}</DialogDescription>
                        <InviteLinkPanel orgId={org.id} spaceIds={[space.id]} />
                    </> : <>
                        <DialogTitle className="mr-8 flex min-w-0 items-center gap-1 text-lg font-semibold">
                            {!isDirect && (space.visibility === 'open' ? <Hash className="size-4 shrink-0" /> : <Lock className="size-4 shrink-0" />)}
                            <span className="truncate">{title}</span>
                        </DialogTitle>
                        <DialogDescription className="sr-only">Who is in {title}</DialogDescription>
                        <MemberDirectory members={members} here={hereSet} selfId={org.memberId}
                            tab={openTab ?? 'people'} onTabChange={(t) => { setOpenTab(t); setQuery('') }}
                            query={query} actions={actions} listClassName="h-[min(24rem,55vh)] max-h-none pt-2"
                            search={(tab) => (
                                <SearchField value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} autoFocus
                                    placeholder={tab === 'people' ? 'Find members' : 'Find agents and apps'} aria-label={tab === 'people' ? 'Find members' : 'Find agents and apps'}
                                    className="mt-3" />
                            )} />
                    </>}
                </DialogContent>
            </Dialog>
    </>
}

/** An add row in the members dialog: a tile with its icon, then the label. */
const MENU_ROW_LG = 'flex min-h-10 items-center gap-3 px-2 py-1.5 text-base font-medium'
const ADD_TILE = 'flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-muted-foreground [&>svg]:size-4'
