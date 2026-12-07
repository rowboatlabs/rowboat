import { Message, MessageContent } from '@/components/ai-elements/message'
import type { BillingErrorMatch } from '@/lib/billing-error'

/**
 * Inline transcript notice for billing failures (out of credits, subscription
 * required/inactive). The BillingErrorDialog is the attention-grabber; this
 * stays in the conversation so the turn never ends silently blank if the
 * dialog is dismissed or missed.
 */
export function BillingErrorNotice({ id, match }: { id: string; match: BillingErrorMatch }) {
  return (
    <Message from="assistant" data-message-id={id}>
      <MessageContent className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-3">
        <p className="text-base font-medium text-foreground">{match.title}</p>
        <p className="mt-1 text-sm text-muted-foreground">{match.subtitle}</p>
      </MessageContent>
    </Message>
  )
}
