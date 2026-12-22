import { useEffect, useState } from 'react'
import type { RecommendationUpdate } from '@/components/model-recommendation-update-modal'

// Two prompts checked at launch and again after a Rowboat sign-in (moved out of
// App.tsx, 2026-12-12, "splitting App.tsx" step 1): the one-time Composio →
// native Google migration, and "Rowboat now recommends…" for a newer model.

export function useStartupPrompts() {
  // One-time Composio→native Google migration modal
  const [showComposioGoogleMigration, setShowComposioGoogleMigration] = useState(false)
  // The pending "Rowboat now recommends…" prompt, if any (see the modal).
  const [recommendationUpdate, setRecommendationUpdate] = useState<RecommendationUpdate | null>(null)

  // One-time Composio→native Google migration check. Runs on mount and again
  // after the user signs in to Rowboat (so we catch users who weren't signed
  // in at startup). The IPC is idempotent — once `dismissed_at` is set on the
  // main side, every subsequent call returns `{shouldShow: false}`.
  useEffect(() => {
    const run = async () => {
      try {
        const result = await window.ipc.invoke('migration:check-composio-google', null)
        if (result.shouldShow) {
          setShowComposioGoogleMigration(true)
        }
      } catch (error) {
        console.error('[migration] check-composio-google failed:', error)
      }
    }
    void run()
    const cleanup = window.ipc.on('oauth:didConnect', (event) => {
      if (event.provider === 'rowboat' && event.success) {
        void run()
      }
    })
    return cleanup
  }, [])

  // Recommendation-update prompt: checked at launch and again after a
  // Rowboat sign-in (sign-in seeds the initial selection main-side and marks
  // that version seen, so this only fires for a genuinely newer one). The
  // check is idempotent — a version already answered returns shouldShow
  // false — and never throws.
  useEffect(() => {
    const run = async () => {
      try {
        const result = await window.ipc.invoke('models:checkRecommendationUpdate', null)
        if (result.shouldShow) setRecommendationUpdate(result)
      } catch (error) {
        console.error('[models] checkRecommendationUpdate failed:', error)
      }
    }
    void run()
    const cleanup = window.ipc.on('oauth:didConnect', (event) => {
      if (event.provider === 'rowboat' && event.success) {
        void run()
      }
    })
    return cleanup
  }, [])

  return { showComposioGoogleMigration, setShowComposioGoogleMigration, recommendationUpdate, setRecommendationUpdate }
}
