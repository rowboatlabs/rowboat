import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Lightbulb } from 'lucide-react'
import { SuggestedTopicBlockSchema, type SuggestedTopicBlock } from '@x/shared/dist/blocks.js'
import { Badge } from '@/components/kit/badge'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { EmptyState, PageHeader, SectionTitle, Spinner } from '@/components/kit/page'

const SUGGESTED_TOPICS_PATH = 'suggested-topics.md'
const LEGACY_SUGGESTED_TOPICS_PATHS = [
  'config/suggested-topics.md',
  'knowledge/Notes/Suggested Topics.md',
]

/** Parse suggestedtopic code-fence blocks from the markdown file content. */
function parseTopics(content: string): SuggestedTopicBlock[] {
  const topics: SuggestedTopicBlock[] = []
  const regex = /```suggestedtopic\s*\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim())
      const topic = SuggestedTopicBlockSchema.parse(parsed)
      topics.push(topic)
    } catch {
      // Skip malformed blocks
    }
  }

  if (topics.length > 0) return topics

  const lines = content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      const topic = SuggestedTopicBlockSchema.parse(parsed)
      topics.push(topic)
    } catch {
      // Skip malformed lines
    }
  }

  return topics
}

function serializeTopics(topics: SuggestedTopicBlock[]): string {
  const blocks = topics.map((topic) => [
    '```suggestedtopic',
    JSON.stringify(topic),
    '```',
  ].join('\n'))

  return ['# Suggested Topics', ...blocks].join('\n\n') + '\n'
}

interface TopicCardProps {
  topic: SuggestedTopicBlock
  onTrack: () => void
  isRemoving: boolean
}

function TopicCard({ topic, onTrack, isRemoving }: TopicCardProps) {
  return (
    <Card size="lg" className="group flex flex-col gap-3 transition-all">
      <div className="flex items-start justify-between gap-3">
        <SectionTitle as="h3" size="sm">
          {topic.title}
        </SectionTitle>
        {topic.category && (
          <Badge pill>
            {topic.category}
          </Badge>
        )}
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {topic.description}
      </p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onTrack}
        disabled={isRemoving}
        className="mt-auto w-fit"
      >
        {isRemoving ? (
          <>
            <Spinner size="sm" />
            Tracking…
          </>
        ) : (
          <>
            Track
            <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
          </>
        )}
      </Button>
    </Card>
  )
}

interface SuggestedTopicsViewProps {
  onExploreTopic: (topic: SuggestedTopicBlock) => void
}

export function SuggestedTopicsView({ onExploreTopic }: SuggestedTopicsViewProps) {
  const [topics, setTopics] = useState<SuggestedTopicBlock[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [removingIndex, setRemovingIndex] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        let result
        try {
          result = await window.ipc.invoke('workspace:readFile', {
            path: SUGGESTED_TOPICS_PATH,
          })
        } catch {
          let legacyResult: { data?: string } | null = null
          let legacyPath: string | null = null
          for (const path of LEGACY_SUGGESTED_TOPICS_PATHS) {
            try {
              legacyResult = await window.ipc.invoke('workspace:readFile', { path })
              legacyPath = path
              break
            } catch {
              // Try next legacy location.
            }
          }
          if (!legacyResult || !legacyPath || legacyResult.data === undefined) {
            throw new Error('Suggested topics file not found')
          }
          await window.ipc.invoke('workspace:writeFile', {
            path: SUGGESTED_TOPICS_PATH,
            data: legacyResult.data,
            opts: { encoding: 'utf8' },
          })
          await window.ipc.invoke('workspace:remove', {
            path: legacyPath,
            opts: { trash: true },
          })
          result = legacyResult
        }
        if (cancelled) return
        if (result.data) {
          setTopics(parseTopics(result.data))
        }
      } catch {
        // No file yet means no topics yet: the empty state below says so, in its title and hint (2026-12-08, kit EmptyState).
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [])

  const handleTrack = useCallback(
    async (topic: SuggestedTopicBlock, topicIndex: number) => {
      if (removingIndex !== null) return
      const nextTopics = topics.filter((_, idx) => idx !== topicIndex)
      setRemovingIndex(topicIndex)
      setError(null)
      try {
        await window.ipc.invoke('workspace:writeFile', {
          path: SUGGESTED_TOPICS_PATH,
          data: serializeTopics(nextTopics),
          opts: { encoding: 'utf8' },
        })
        setTopics(nextTopics)
      } catch (err) {
        console.error('Failed to remove suggested topic:', err)
        setError('Failed to update suggested topics. Please try again.')
        return
      } finally {
        setRemovingIndex(null)
      }

      onExploreTopic(topic)
    },
    [onExploreTopic, removingIndex, topics],
  )

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="lg" className="text-muted-foreground" />
      </div>
    )
  }

  if (error || topics.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState align="center" icon={<Lightbulb />} title={error || 'No suggested topics yet'}>
          {!error && 'Check back once your knowledge graph has more data.'}
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 border-b border-border px-6 py-5">
        <PageHeader
          title="Suggested Topics"
          description="Suggested notes surfaced from your knowledge graph. Track one to start a tracking note."
        />
      </div>
      <div className="flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {topics.map((topic, i) => (
            <TopicCard
              key={`${topic.title}-${i}`}
              topic={topic}
              onTrack={() => { void handleTrack(topic, i) }}
              isRemoving={removingIndex === i}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
