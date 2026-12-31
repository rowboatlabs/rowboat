import { CalendarDays, ListTodo, MessagesSquare } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger } from '@/components/kit/tabs'
import type { ActivitySection } from '@/lib/spaces-navigation'
import { useI18n, type MessageKey } from '@/i18n'

// The Activity page's tabs (2026-12-19, Arjun in rowboat, "common cal and
// tasks": "a common calendar and tasks view as well… tabs inside activity",
// and of the first tab, "could be messages right? thats what it is"). Three
// pages under one rail row, so the rail does not grow two more: what was said
// to you, what is planned, and what is owed, across every space you are in.
// Each tab is a page of its own (ActivityView, ActivityCalendar,
// ActivityTasks) that draws this row under the shared title.

const TABS: Array<{ value: ActivitySection; labelKey: MessageKey; icon: typeof ListTodo }> = [
    { value: 'activity', labelKey: 'tabs.messages', icon: MessagesSquare },
    { value: 'calendar', labelKey: 'tabs.calendar', icon: CalendarDays },
    { value: 'tasks', labelKey: 'tabs.tasks', icon: ListTodo },
]

export function ActivityTabs({ value, onChange }: { value: ActivitySection; onChange: (next: ActivitySection) => void }) {
    const { t } = useI18n()
    return (
        <Tabs value={value} onValueChange={(next) => onChange(next as ActivitySection)}>
            <TabsList aria-label={t('tabs.activity')} className="overflow-y-hidden">
                {TABS.map((tab) => <TabsTrigger key={tab.value} value={tab.value} icon={<tab.icon aria-hidden />}>{t(tab.labelKey)}</TabsTrigger>)}
            </TabsList>
        </Tabs>
    )
}
