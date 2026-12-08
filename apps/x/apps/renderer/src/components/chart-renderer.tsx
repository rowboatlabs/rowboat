import { useMemo } from 'react'
import { BarChart3 } from 'lucide-react'
import { blocks } from '@x/shared'
import {
  LineChart, Line,
  BarChart, Bar,
  PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import { CHART_SERIES } from '@/lib/chart-series'
import { Card } from '@/components/kit/card'


const TOOLTIP_STYLE = {
  backgroundColor: 'var(--popover)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-sm)',
  fontSize: 'var(--text-sm)',
}

interface ChartRendererProps {
  /** Raw contents of a ```chart fence: ChartBlockSchema JSON. */
  source: string
}

/**
 * Parse a chart fence body. Distinguishes the three states the renderer
 * shows: `streaming` (JSON incomplete — the model is still writing),
 * `invalid` (complete JSON that fails the schema), and a parsed config.
 * Models occasionally reach for pie-flavored field names despite the
 * skill's schema; the predictable label/value aliases map to x/y.
 */
export function parseChartSource(
  source: string,
): { config: blocks.ChartBlock | null; invalid: boolean } {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    return { config: null, invalid: false }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>
    if (obj.x === undefined && typeof obj.label === 'string') obj.x = obj.label
    if (obj.y === undefined && typeof obj.value === 'string') obj.y = obj.value
  }
  const result = blocks.ChartBlockSchema.safeParse(parsed)
  return result.success
    ? { config: result.data, invalid: false }
    : { config: null, invalid: true }
}

/**
 * Inline chart for chat messages: renders a ```chart fenced block (same
 * ChartBlockSchema the notes chart block uses) via recharts. Invalid or
 * still-streaming JSON renders as a quiet placeholder rather than an error —
 * the fence body arrives token by token while the model writes it.
 */
export function ChartRenderer({ source }: ChartRendererProps) {
  const { config, invalid } = useMemo(() => parseChartSource(source), [source])

  // Complete JSON that fails the schema is a real error — say so instead of
  // showing the streaming placeholder forever.
  if (invalid || (config && (!config.data || config.data.length === 0))) {
    return (
      <Card variant="soft" size="none" className="my-2 flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
        <BarChart3 className="size-3.5" />
        {invalid ? 'Chart config invalid — ask me to redraw it' : 'Chart has no data'}
      </Card>
    )
  }
  if (!config) {
    return (
      <Card variant="soft" size="none" className="my-2 flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
        <BarChart3 className="size-3.5" />
        Preparing chart…
      </Card>
    )
  }

  const data = config.data ?? []
  const series = blocks.chartSeries(config)
  const axisProps = {
    stroke: 'var(--ink-secondary)',
    tick: { fill: 'var(--ink-secondary)', fontSize: 'var(--text-xs)' },
    tickLine: false,
  }

  return (
    <Card size="sm" className="my-2">
      {config.title && (
        <div className="mb-2 text-base font-medium text-foreground">{config.title}</div>
      )}
      <ResponsiveContainer width="100%" height={260}>
        {config.chart === 'line' ? (
          <LineChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis dataKey={config.x} {...axisProps} />
            <YAxis {...axisProps} width={44} />
            <Tooltip contentStyle={TOOLTIP_STYLE} />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 'var(--text-sm)' }} />}
            {series.map((key, i) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                stroke={CHART_SERIES[i % CHART_SERIES.length]}
                strokeWidth={2}
                dot={{ r: 2.5 }}
              />
            ))}
          </LineChart>
        ) : config.chart === 'bar' ? (
          <BarChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis dataKey={config.x} {...axisProps} />
            <YAxis {...axisProps} width={44} />
            <Tooltip cursor={{ fill: 'var(--accent)' }} contentStyle={TOOLTIP_STYLE} />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 'var(--text-sm)' }} />}
            {series.map((key, i) => (
              <Bar
                key={key}
                dataKey={key}
                fill={CHART_SERIES[i % CHART_SERIES.length]}
                radius={[4, 4, 0, 0]}
                maxBarSize={48}
              />
            ))}
          </BarChart>
        ) : (
          <PieChart>
            <Tooltip contentStyle={TOOLTIP_STYLE} />
            <Legend wrapperStyle={{ fontSize: 'var(--text-sm)' }} />
            <Pie
              data={data}
              dataKey={series[0]}
              nameKey={config.x}
              cx="50%"
              cy="50%"
              outerRadius={90}
              // The gaps between slices are the card's own fill, bg-background since the frame became the kit's Card (2026-12-08).
              stroke="var(--card)"
              strokeWidth={2}
            >
              {data.map((_, i) => (
                <Cell key={i} fill={CHART_SERIES[i % CHART_SERIES.length]} />
              ))}
            </Pie>
          </PieChart>
        )}
      </ResponsiveContainer>
    </Card>
  )
}
