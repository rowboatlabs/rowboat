import { useEffect, useState } from 'react'
import { currentStatus, notificationsPaused, NotificationSchedule, type Availability } from '@x/shared/dist/spaces.js'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { applyProfileUpdate, useOrgRosters, usePeopleOnline } from '@/hooks/use-space-members'
import { useAvailabilityClock } from '@/hooks/use-availability-clock'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Bell, Clock, MessageCircle, Settings, Smile, X } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/kit/dropdown-menu'
import { NotificationMenu } from './notification-menu'
import { Checkbox, Input, NativeSelect } from '@/components/kit/input'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import type { spaces } from '@x/shared'
import { useI18n, type MessageKey } from '@/i18n'

const ROW = 'flex items-center gap-2.5 px-3 py-2 text-base'

export function AvailabilityMenu() {
    const { t } = useI18n()
    const { orgs } = useSpacesOrgs()
    const rosters = useOrgRosters(orgs.map(org => ({ id: org.id, spaceIds: org.spaces.map(s => s.id) })))
    const [selected, setSelected] = useState('')
    const org = orgs.find(org => org.id === selected) ?? orgs[0]
    const member = org && rosters.get(org.id)?.find(member => member.id === org.memberId)
    if (!org || !member || member.kind !== 'human') return null
    return <div className="border-t border-border p-1">
        {orgs.length > 1 && <label className="block px-2 text-sm">{t('availability.availabilityOn')}<NativeSelect className="w-full" value={org.id} onChange={e => setSelected(e.target.value)}>{orgs.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</NativeSelect></label>}
        <MemberAvailability key={org.id} orgId={org.id} member={member} />
    </div>
}

function MemberAvailability({ orgId, member }: { orgId: string; member: spaces.Member }) {
    const { t } = useI18n()
    const now = useAvailabilityClock()
    const online = usePeopleOnline(orgId).has(member.id)
    const [dialog, setDialog] = useState<'status' | 'schedule' | 'pause' | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const value = member.availability
    const status = currentStatus(value, now)
    const paused = notificationsPaused(value, now)
    async function save(patch: Availability) {
        setBusy(true); setError('')
        try {
            const { member: updated } = await window.ipc.invoke('spaces:updateProfile', { orgId, availability: patch })
            applyProfileUpdate(orgId, updated)
            if (patch.manualAway === false) await window.ipc.invoke('spaces:activity', { orgId, active: true })
            setDialog(null)
        } catch (error) { setError(error instanceof Error ? error.message : t('availability.saveFailed')) }
        finally { setBusy(false) }
    }
    return <>
        <div className="flex items-center justify-between px-3 py-2 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className={`size-2 rounded-full ${online ? 'bg-success' : 'border border-muted-foreground'}`} />{online ? t('status.online') : t('status.away')}</span>
            <span role="status">{busy ? t('common.saving') : paused ? t('availability.notificationsPaused') : ''}</span>
        </div>
        {error && <p role="alert" className="px-3 py-1 text-sm text-destructive">{error}</p>}
        <div className="mx-2 mb-2 flex items-center rounded-lg border border-border bg-background">
            <RowButton type="button" className={`${ROW} min-w-0 flex-1`} onClick={() => setDialog('status')}>
                {status ? <span className="text-xl">{status.emoji || '💬'}</span> : <Smile className="size-4 shrink-0 text-muted-foreground" />}
                <span className="truncate">{status?.text || t('availability.updateStatus')}</span>
            </RowButton>
            {status && <IconButton type="button" label={t('availability.clearStatus')} disabled={busy} className="mr-1" onClick={() => void save({ status: null })}><X className="size-3.5" /></IconButton>}
        </div>
        <RowButton type="button" className={ROW} disabled={busy} onClick={() => void save({ manualAway: online ? true : false })}><span className={`mx-0.5 size-3 rounded-full ${online ? 'border border-muted-foreground' : 'bg-success'}`} />{online ? t('availability.setAway') : t('availability.setOnline')}</RowButton>
        <NotificationMenu paused={paused}>
                <DropdownMenuLabel>{t('availability.pauseNotifications')}</DropdownMenuLabel>
                {[30, 60, 120, 240, 1440].map(minutes => <DropdownMenuItem key={minutes} disabled={busy} onSelect={() => void save({ pausedUntil: new Date(Date.now() + minutes * 60_000).toISOString(), resumedUntil: null })}>{minutes < 60 ? t('availability.minutes', { n: minutes }) : minutes === 60 ? t('availability.oneHour') : t('availability.hours', { n: minutes / 60 })}</DropdownMenuItem>)}
                <DropdownMenuItem onSelect={() => setDialog('pause')}>{t('availability.custom')}</DropdownMenuItem>
                {paused && <DropdownMenuItem disabled={busy} onSelect={() => void save({ pausedUntil: null, resumedUntil: new Date(Date.now() + 60 * 60_000).toISOString() })}>{t('availability.resumeForOneHour')}</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setDialog('schedule')}>{t('availability.setSchedule')}</DropdownMenuItem>
        </NotificationMenu>
        <RowButton type="button" className={ROW} onClick={() => setDialog('schedule')}><Settings className="size-4 text-muted-foreground" />{t('availability.preferences')}</RowButton>
        {dialog && <AvailabilityEditor mode={dialog} value={value} busy={busy} error={error} onSave={save} onClose={() => setDialog(null)} />}
    </>
}

const DAY_KEYS: MessageKey[] = ['availability.daySun', 'availability.dayMon', 'availability.dayTue', 'availability.dayWed', 'availability.dayThu', 'availability.dayFri', 'availability.daySat']

export function AvailabilityEditor({ mode, value, busy, error, onSave, onClose }: {
    mode: 'status' | 'schedule' | 'pause'; value?: Availability; busy: boolean; error: string;
    onSave: (patch: Availability) => Promise<void>; onClose: () => void;
}) {
    const { t } = useI18n()
    const status = currentStatus(value)
    const [text, setText] = useState(status?.text ?? '')
    const [emoji, setEmoji] = useState(status?.emoji ?? '')
    const [expiry, setExpiry] = useState('60')
    const [pause, setPause] = useState(status?.pauseNotifications ?? false)
    const [until, setUntil] = useState('')
    const [enabled, setEnabled] = useState(!!value?.schedule)
    const [schedule, setSchedule] = useState(value?.schedule ?? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' })
    const [dayPreset, setDayPreset] = useState(value?.schedule?.days.length === 7 ? 'every' : !value?.schedule || value.schedule.days.length === 5 && [1, 2, 3, 4, 5].every(day => value.schedule!.days.includes(day)) ? 'weekdays' : 'custom')
    const [validation, setValidation] = useState('')
    useEffect(() => { setValidation('') }, [schedule])
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto duration-100">
        <DialogHeader><div className="mb-1 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">{mode === 'status' ? <Smile className="size-5" /> : mode === 'pause' ? <Clock className="size-5" /> : <Bell className="size-5" />}</div><DialogTitle>{mode === 'status' ? t('availability.updateStatus') : mode === 'pause' ? t('availability.pauseNotifications') : t('availability.preferences')}</DialogTitle><DialogDescription>{mode === 'status' ? t('availability.statusDesc') : mode === 'pause' ? t('availability.pauseDesc') : t('availability.scheduleDesc')}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={event => {
            event.preventDefault()
            if (mode === 'pause') {
                const timestamp = new Date(until).getTime()
                if (!Number.isFinite(timestamp) || timestamp <= Date.now()) { setValidation(t('availability.futureDateError')); return }
                void onSave({ pausedUntil: new Date(timestamp).toISOString(), resumedUntil: null })
            } else if (mode === 'schedule') {
                if (enabled && !NotificationSchedule.safeParse(schedule).success) { setValidation(t('availability.validHoursError')); return }
                void onSave({ schedule: enabled ? schedule : null, resumedUntil: null })
            } else {
                const expiresAt = expiry === 'never' ? null : new Date(Date.now() + Number(expiry) * 60_000).toISOString()
                void onSave({ status: text.trim() || emoji ? { text: text.trim(), emoji, expiresAt, pauseNotifications: pause } : null, ...(pause ? { resumedUntil: null } : {}) })
            }
        }}>
            <fieldset disabled={busy} className="space-y-3">
            {mode === 'status' ? <>
                <div className="flex gap-3"><label className="block w-20 shrink-0 text-base">{t('availability.emoji')}<span className="relative block"><Input value={emoji} maxLength={32} placeholder="" onChange={e => setEmoji(e.target.value)} />{!emoji && <MessageCircle aria-hidden="true" className="pointer-events-none absolute top-1/2 left-1/2 size-4 -translate-x-1/2 -translate-y-1/2 text-ink-secondary" />}</span></label>
                <label className="block min-w-0 flex-1 text-base">{t('availability.status')}<Input value={text} maxLength={100} placeholder={t('availability.statusPlaceholder')} onChange={e => setText(e.target.value)} /></label></div>
                <label className="block text-base">{t('availability.clearAfter')}<NativeSelect className="w-full" value={expiry} onChange={e => setExpiry(e.target.value)}><option value="30">{t('availability.minutes', { n: 30 })}</option><option value="60">{t('availability.oneHour')}</option><option value="240">{t('availability.hours', { n: 4 })}</option><option value="1440">{t('availability.hours', { n: 24 })}</option><option value="never">{t('availability.dontClear')}</option></NativeSelect></label>
                <label className="flex gap-2 text-base"><Checkbox checked={pause} onChange={e => setPause(e.target.checked)} />{t('availability.pauseUntilClear')}</label>
            </> : mode === 'pause' ? <label className="block text-base">{t('availability.untilLocalTime')}<Input type="datetime-local" required value={until} onChange={e => setUntil(e.target.value)} /></label> : <>
                <Card>
                    <label className="flex cursor-pointer items-center justify-between gap-3 text-base font-medium"><span>{t('availability.workingHours')}<span className="mt-1 block text-sm font-normal text-muted-foreground">{t('availability.workingHoursDesc')}</span></span><Checkbox aria-label={t('availability.useScheduleAria')} checked={enabled} onChange={e => setEnabled(e.target.checked)} /></label>
                </Card>
                {enabled && <>
                    <label className="block text-base">{t('availability.allowNotifications')}<NativeSelect className="w-full" value={dayPreset} onChange={event => { const preset = event.target.value; setDayPreset(preset); if (preset !== 'custom') setSchedule({ ...schedule, days: preset === 'every' ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5] }) }}><option value="every">{t('availability.everyDay')}</option><option value="weekdays">{t('availability.weekdays')}</option><option value="custom">{t('availability.customOption')}</option></NativeSelect></label>
                    {/* Exception (kit/card): each day is a checkbox's label drawn as a toggle chip, a control, not a card. */}
                    {dayPreset === 'custom' && <div className="flex flex-wrap gap-2">{DAY_KEYS.map((dayKey, index) => <label key={dayKey} className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-2 text-sm has-checked:border-primary has-checked:bg-accent"><Checkbox checked={schedule.days.includes(index)} onChange={e => setSchedule({ ...schedule, days: e.target.checked ? [...schedule.days, index] : schedule.days.filter(d => d !== index) })} />{t(dayKey)}</label>)}</div>}
                    <div className="grid grid-cols-2 gap-3"><label className="block text-base">{t('availability.from')}<Input type="time" required value={schedule.start} onChange={e => setSchedule({ ...schedule, start: e.target.value })} /></label>
                    <label className="block text-base">{t('availability.until')}<Input type="time" required value={schedule.end} onChange={e => setSchedule({ ...schedule, end: e.target.value })} /></label></div>
                    <label className="block text-base">{t('availability.timeZone')}<Input required value={schedule.timeZone} placeholder="Asia/Kolkata" onChange={e => setSchedule({ ...schedule, timeZone: e.target.value })} /></label>
                    <p className="text-sm text-muted-foreground">{t('availability.onlineIndicatorNote')}</p>
                </>}
            </>}
            </fieldset>
            {(validation || error) && <p role="alert" className="text-base text-destructive">{validation || error}</p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" disabled={busy}>{busy ? t('common.saving') : t('common.save')}</Button></div>
        </form>
    </DialogContent></Dialog>
}

export function AvailabilitySettings({ onClose }: { onClose: () => void }) {
    const { t } = useI18n()
    return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent size="lg"><DialogHeader><div className="mb-1 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Bell className="size-5" /></div><DialogTitle>{t('availability.statusAndAvailability')}</DialogTitle><DialogDescription>{t('availability.manageStatusDesc')}</DialogDescription></DialogHeader><AvailabilityMenu /></DialogContent></Dialog>
}
