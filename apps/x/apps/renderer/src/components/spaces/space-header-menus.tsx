import { useRef, useState, type RefObject } from 'react'
import { Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Hash, Link as LinkIcon, Lock, MessagesSquare, Rows3, Settings, UserPlus, Users } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, RowButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { toast } from '@/components/kit/toast'
import { MemberAvatar } from '@/components/spaces/atoms'
import { BookmarksPanel } from '@/components/spaces/bookmarks'
import { InviteLinkPanel } from '@/components/spaces/invite-link'
import { MemberDirectory } from '@/components/spaces/member-directory'
import { STREAM_READ_KEY } from '@/hooks/use-space-chat'
import { moveBetweenRows } from '@/lib/arrow-keys'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// A space header's two menus (2026-12-12, "structure" in rowboat): they lived
// inside SpacePane (spaces-view.tsx), whose 28 pieces of state included their
// open and sub-view flags. Each now keeps its own, and takes what it shows.
//
//   SpaceTitleMenu   the space's name: what it is, its settings, Pinned & saved
//                    (a panel in the menu's place), and the stream's choices
//   SpacePeopleMenu  the face pile: the roster, and inviting people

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
    const { t } = useI18n()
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
                            aria-label={isDirect ? t('spaceHeader.conversationMenu') : t('spaceHeader.spaceMenu')}
                            className="group min-w-0 max-w-[320px] shrink"
                        >
                            <span className={cn('flex min-w-0 items-center', isDirect ? 'gap-1.5' : 'gap-0.5')}>
                                {isDirect
                                    ? <MemberAvatar id={directOtherId} name={spaceTitle} size="sm" />
                                    : space.visibility === 'open' ? <Hash className="size-4 shrink-0 text-muted-foreground" /> : <Lock aria-label={t('spaceHeader.privateSpace')} className="size-4 shrink-0 text-muted-foreground" />}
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
                                        : space.visibility === 'open' ? <Hash className="size-3.5 text-muted-foreground" /> : <Lock aria-label={t('spaceHeader.privateSpace')} className="size-3.5 text-muted-foreground" />}
                                <span className="truncate">{spaceTitle}</span>
                            </div>
                            <div className="mt-1 text-sm leading-relaxed text-muted-foreground">
                                {isSelf
                                    ? t('spaceHeader.selfNotesDesc', { org: org.name })
                                    : isDirect
                                        ? t('spaceHeader.directDesc', { org: org.name })
                                        : space.visibility === 'open'
                                            ? (space.autonomous ? t('spaceHeader.openAutoSpaceDesc', { org: org.name }) : t('spaceHeader.openSpaceDesc', { org: org.name }))
                                            : (space.autonomous ? t('spaceHeader.privateAutoSpaceDesc', { org: org.name }) : t('spaceHeader.privateSpaceDesc', { org: org.name }))}
                                {/* Who runs an autonomous space (2026-12-02): its DRI, named for everyone, since settings are an admin's. */}
                                {!isDirect && space.autonomous && <span data-space-dri className="block">{space.dri ? t('spaceHeader.runByDri', { name: members.find((m) => m.id === space.dri)?.displayName ?? t('spaceHeader.itsDri') }) : t('spaceHeader.driLeft')}</span>}
                            </div>
                            <div className="mt-2 text-sm text-muted-foreground">
                                {members.length === 1 ? t('spaceHeader.memberCountOne', { count: members.length }) : t('spaceHeader.memberCount', { count: members.length })}
                                {online > 0 && t('spaceHeader.onlineSuffix', { count: online })}
                            </div>
                        </div>
                    {canAdminSpace && <DropdownMenuItem onSelect={() => onOpenSettings()}><Settings aria-hidden="true" /> {t('spaceHeader.spaceSettings')}</DropdownMenuItem>}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => { panelOpening.current = true; setTitleMenuView('bookmarks') }}>
                        <Bookmark /> {t('spaceHeader.pinnedAndSaved')} <ChevronRight className="ml-auto" />
                    </DropdownMenuItem>
                    {LOCAL_RUNTIME && (
                        <DropdownMenuItem disabled={!writable} onSelect={() => onOpenScheduled()}>
                            <Clock /> {t('spaceHeader.scheduledMessages')}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem disabled={!member} onSelect={() => onMarkAllRead()}>
                        <Check /> {t('spaceHeader.markAllRead')}
                    </DropdownMenuItem>
                    {/* Replies inline or in threads (2026-10-25): this space's choice, kept on this device. */}
                    <DropdownMenuItem onSelect={() => onToggleRepliesInline()}>
                        {streamView === 'inline' ? <><MessagesSquare /> {t('spaceHeader.showRepliesInThreads')}</> : <><Rows3 /> {t('spaceHeader.showRepliesInline')}</>}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void copySpacesLink(spaces.spaceUrl(org.address, space.id))}>
                        <LinkIcon /> {isDirect ? t('spaceHeader.copyConversationLink') : t('spaceHeader.copySpaceLink')}
                    </DropdownMenuItem>
                    {isDirect && (
                        <DropdownMenuItem onSelect={() => void copySpacesLink(spaces.memberUrl(org.address, directOtherId))}>
                            <LinkIcon /> {t('spaceHeader.copyMemberLink')}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    {/* Who you are here; choosing it copies your member id. */}
                    <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(org.memberId).then(() => toast.success(t('spaceHeader.memberIdCopied')), () => toast.error(t('common.couldNotCopy')))}
                        className="text-muted-foreground">
                        <span className="shrink-0">{t('spaceHeader.youAre')}</span>
                        <span className="min-w-0 truncate rounded-xs bg-[var(--stream-you-wash)] px-[3px] py-px font-medium text-[var(--stream-you-ink)]">@{selfName}</span>
                        <span className="ml-auto min-w-0 truncate font-mono text-xs">{org.memberId}</span>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
                <PopoverContent align="start" sideOffset={6} className="w-[300px] p-1.5">
                    <div className="spaces-subview">
                        <RowButton type="button" className={cn(MENU_ROW, 'font-medium')} onClick={() => { setTitleMenuView('menu'); setTitleMenuOpen(true) }}>
                            <ChevronLeft /> {t('spaceHeader.pinnedAndSaved')}
                        </RowButton>
                        <div className="spaces-menu-sep" />
                        <BookmarksPanel orgId={org.id} spaceId={space.id} streamKey={STREAM_READ_KEY} topics={topics}
                            onNavigate={navigateToMessage} onClose={() => setTitleMenuView('menu')} />
                    </div>
                </PopoverContent>
            </Popover>
    </>
}

export function SpacePeopleMenu({ org, space, members, hereSet, facepile, isDirect, writable, mayInvite, mayAdd = true, onAddMembers, onCopyInvite }: {
    /** False for a guest, who adds nobody (harbor spec §4 Guests, 2026-12-10). */
    mayAdd?: boolean
    org: { id: string; name: string; memberId: string }
    space: spaces.Space
    members: readonly spaces.Member[]
    hereSet: ReadonlySet<string>
    /** The faces on the button, people first. */
    facepile: readonly spaces.Member[]
    isDirect: boolean
    writable: boolean
    mayInvite: boolean
    onAddMembers: () => void
    onCopyInvite: () => Promise<void>
}) {
    const { t } = useI18n()
    const [peopleOpen, setPeopleOpen] = useState(false)
    // Invite swaps in for the roster, in place.
    const [peopleView, setPeopleView] = useState<'list' | 'invite'>('list')
    return <>
            {/* Members and invites are one control: the face pile opens the
                roster with Invite on top (a DM's membership is fixed). */}
            <Popover open={peopleOpen} onOpenChange={(open) => { setPeopleOpen(open); if (!open) setPeopleView('list') }}>
                <PopoverTrigger asChild>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={hereSet.size > 0 ? t('spaceHeader.membersAriaOnline', { count: members.length, online: hereSet.size }) : t('spaceHeader.membersAria', { count: members.length })}
                        tooltip={hereSet.size > 0 ? t('spaceHeader.membersTooltipOnline', { count: members.length, online: hereSet.size }) : t('spaceHeader.membersTooltip', { count: members.length })}
                    >
                        <span className="spaces-facepile flex" aria-hidden="true">
                            {facepile.map((m) => <MemberAvatar key={m.id} id={m.id} name={m.displayName} size="sm" agent={m.kind === 'agent'} agentKind={m.agentKind} />)}
                        </span>
                        <span className="tabular-nums">{members.length}</span>
                        {hereSet.size > 0 && <span aria-hidden="true" className="-ml-0.5 size-1.5 rounded-full bg-success" />}
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="end" sideOffset={6} onKeyDown={moveBetweenRows} className={cn('max-w-[calc(100vw-24px)] p-1.5', peopleView === 'invite' ? 'w-96' : 'w-[400px]')}>
                    {peopleView === 'invite' ? (
                        <div className="spaces-subview">
                            <RowButton type="button" className={cn(MENU_ROW, 'font-medium')} onClick={() => setPeopleView('list')}>
                                <ChevronLeft /> {t('spaceHeader.inviteToOrg', { org: org.name })}
                            </RowButton>
                            <div className="spaces-menu-sep" />
                            <div className="p-1.5"><InviteLinkPanel orgId={org.id} spaceIds={[space.id]} /></div>
                        </div>
                    ) : <>
                        <div className="flex items-baseline justify-between px-2.5 pb-2 pt-1.5">
                            <span className="text-base font-semibold">{t('spaceHeader.membersHeading')}</span>
                            <span className="text-sm text-muted-foreground">{members.length}{hereSet.size > 0 && t('spaceHeader.onlineSuffix', { count: hereSet.size })}</span>
                        </div>
                        {writable && !isDirect && mayAdd && (
                            <div className="flex flex-col gap-0.5 px-1 pb-1">
                                {mayInvite && (
                                    <Button data-row size="sm" className="mb-1 w-full" onClick={() => setPeopleView('invite')}>
                                        <UserPlus className="size-3.5" /> {t('spaceHeader.inviteToOrg', { org: org.name })}
                                    </Button>
                                )}
                                <RowButton data-row type="button" className={MENU_ROW} onClick={() => { setPeopleOpen(false); onAddMembers() }}>
                                    <Users /> {t('spaceHeader.addMembersToSpace')}
                                </RowButton>
                                {mayInvite && (
                                    <RowButton data-row type="button" className={MENU_ROW} onClick={() => void onCopyInvite()}>
                                        <LinkIcon /> {t('spaceHeader.copyInviteLink')}
                                    </RowButton>
                                )}
                            </div>
                        )}
                        {writable && !isDirect && mayAdd && <div className="spaces-menu-sep" />}
                        <MemberDirectory members={members} here={hereSet} selfId={org.memberId} />
                    </>}
                </PopoverContent>
            </Popover>
    </>
}
