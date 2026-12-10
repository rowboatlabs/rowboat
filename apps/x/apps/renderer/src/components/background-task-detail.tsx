import { Bot, Calendar, Clock, AlertCircle, CheckCircle } from "lucide-react"
import { Switch } from "@/components/kit/switch"
import { Card } from "@/components/kit/card"
import { PageHeader, SectionTitle } from "@/components/kit/page"

interface BackgroundTaskSchedule {
  type: "cron" | "window" | "once"
  expression?: string
  cron?: string
  startTime?: string
  endTime?: string
  runAt?: string
}

interface BackgroundTaskDetailProps {
  name: string
  description?: string
  schedule: BackgroundTaskSchedule
  enabled: boolean
  status?: "scheduled" | "running" | "finished" | "failed" | "triggered"
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastError?: string | null
  runCount?: number
  onToggleEnabled: (enabled: boolean) => void
}

function formatScheduleDescription(schedule: BackgroundTaskSchedule): string {
  switch (schedule.type) {
    case "cron":
      return `Runs on cron schedule: ${schedule.expression}`
    case "window":
      return `Runs once between ${schedule.startTime} and ${schedule.endTime} based on: ${schedule.cron}`
    case "once":
      return `Runs once at ${schedule.runAt}`
    default:
      return "Unknown schedule type"
  }
}

function formatDateTime(isoString: string | null | undefined): string {
  if (!isoString) return "Never"
  try {
    const date = new Date(isoString)
    return date.toLocaleString()
  } catch {
    return isoString
  }
}

export function BackgroundTaskDetail({
  name,
  description,
  schedule,
  enabled,
  status,
  nextRunAt,
  lastRunAt,
  lastError,
  runCount = 0,
  onToggleEnabled,
}: BackgroundTaskDetailProps) {
  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center size-10 rounded-lg bg-muted">
            <Bot className="size-5 text-primary" />
          </div>
          <PageHeader className="flex-1 min-w-0" title={<span className="truncate">{name}</span>} description="Background Agent" />
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* Description */}
        {description && (
          <section>
            <SectionTitle size="sm" className="mb-2">Description</SectionTitle>
            <p className="text-base">{description}</p>
          </section>
        )}

        {/* Schedule */}
        <section>
          <SectionTitle size="sm" className="mb-2">Schedule</SectionTitle>
          <Card variant="soft" className="space-y-2">
            <div className="flex items-center gap-2">
              <Calendar className="size-4 text-muted-foreground" />
              <span className="text-base font-medium capitalize">{schedule.type} Schedule</span>
            </div>
            <p className="text-base text-muted-foreground">
              {formatScheduleDescription(schedule)}
            </p>
          </Card>
        </section>

        {/* Enabled Toggle - hide for completed one-time schedules */}
        {status === "triggered" ? (
          <section>
            <SectionTitle size="sm" className="mb-2">Status</SectionTitle>
            <Card variant="soft">
              <div className="flex items-center gap-2">
                <CheckCircle className="size-4 text-success" />
                <p className="text-base font-medium">Completed</p>
              </div>
              <p className="text-sm text-muted-foreground mt-1">
                This one-time agent has finished running and will not run again.
              </p>
            </Card>
          </section>
        ) : (
          <section>
            <SectionTitle size="sm" className="mb-2">Status</SectionTitle>
            <Card variant="soft" className="flex items-center justify-between">
              <div>
                <p className="text-base font-medium">{enabled ? "Enabled" : "Disabled"}</p>
                <p className="text-sm text-muted-foreground">
                  {enabled ? "This agent will run according to its schedule" : "This agent is paused and will not run"}
                </p>
              </div>
              <Switch aria-label="Enabled"
                checked={enabled}
                onCheckedChange={onToggleEnabled}
              />
            </Card>
          </section>
        )}

        {/* Run Statistics */}
        <section>
          <SectionTitle size="sm" className="mb-2">Run History</SectionTitle>
          <div className="grid grid-cols-2 gap-4">
            <Card variant="soft">
              <p className="text-3xl font-semibold">{runCount}</p>
              <p className="text-sm text-muted-foreground">Total Runs</p>
            </Card>
            <Card variant="soft">
              <p className="text-base font-medium">{formatDateTime(lastRunAt)}</p>
              <p className="text-sm text-muted-foreground">Last Run</p>
            </Card>
          </div>
        </section>

        {/* Next Run */}
        {nextRunAt && schedule.type !== "once" && (
          <section>
            <SectionTitle size="sm" className="mb-2">Next Scheduled Run</SectionTitle>
            <Card variant="soft">
              <div className="flex items-center gap-2">
                <Clock className="size-4 text-muted-foreground" />
                <span className="text-base">{formatDateTime(nextRunAt)}</span>
              </div>
            </Card>
          </section>
        )}

        {/* Last Error */}
        {lastError && (
          <section>
            <SectionTitle size="sm" tone="destructive" className="mb-2">Last Error</SectionTitle>
            <Card tone="danger">
              <div className="flex items-start gap-2">
                <AlertCircle className="size-4 text-destructive mt-0.5 shrink-0" />
                <p className="text-base text-destructive">{lastError}</p>
              </div>
            </Card>
          </section>
        )}
      </div>
    </div>
  )
}
