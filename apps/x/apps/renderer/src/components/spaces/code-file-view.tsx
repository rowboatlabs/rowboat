import { useEffect, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import type { spaces } from '@x/shared'
import { useTheme } from '@/contexts/theme-context'
import { cmBaseExtensions, cmLanguageFor } from '@/components/code/cm'
import { ErrorState, LoadingState } from '@/components/kit/page'
import { blobAppUrl, fetchBlob } from '@/lib/spaces-presentation'
import { MAX_CODE_BYTES } from '@/lib/code-file'
import { useI18n } from '@/i18n'

/**
 * A code or plain-text space file, read-only and highlighted (2026-12-23). The Code section's
 * CodeMirror setup, so a file looks the same there and here. A text file's content comes with
 * its read; an uploaded one is a blob, fetched and decoded here.
 */
export function SpaceCodeFileView({ orgId, spaceId, path, content, blob }: {
    orgId: string
    spaceId: string
    path: string
    content: string
    blob: spaces.ReadAssetResult['blob'] | null
}) {
    const { t } = useI18n()
    const { resolvedTheme } = useTheme()
    const isDark = resolvedTheme === 'dark'
    const containerRef = useRef<HTMLDivElement>(null)
    const [fetched, setFetched] = useState<{ hash: string; text: string } | null>(null)
    const [error, setError] = useState<string | null>(null)
    const tooLarge = (blob?.size ?? content.length) > MAX_CODE_BYTES
    const text = blob ? (fetched?.hash === blob.hash ? fetched.text : null) : content

    useEffect(() => {
        if (!blob || tooLarge) return
        let cancelled = false
        fetchBlob(blobAppUrl({ orgId, spaceId }, blob.hash))
            .then(async (res) => {
                if (!res.ok) throw new Error(t('codeFile.loadStatusFailed', { status: res.status }))
                const decoded = new TextDecoder().decode(await res.arrayBuffer())
                if (!cancelled) setFetched({ hash: blob.hash, text: decoded })
            })
            .catch((err) => {
                if (!cancelled) setError(err instanceof Error ? err.message : t('codeFile.loadFailed'))
            })
        return () => { cancelled = true }
    }, [orgId, spaceId, blob, tooLarge])

    useEffect(() => {
        const parent = containerRef.current
        if (!parent || text === null || tooLarge) return
        let view: EditorView | null = null
        let cancelled = false
        void cmLanguageFor(path.split('/').pop() ?? path).then((language) => {
            if (cancelled) return
            view = new EditorView({ doc: text, extensions: [...cmBaseExtensions(isDark), ...(language ? [language] : [])], parent })
        })
        return () => {
            cancelled = true
            view?.destroy()
        }
    }, [text, isDark, path, tooLarge])

    if (tooLarge) return <ErrorState size="sm" align="center" title={t('codeFile.tooLargeTitle')}>{t('codeFile.tooLargeBody')}</ErrorState>
    if (error) return <ErrorState size="sm" align="center" title={t('codeFile.openFailedTitle')}>{error}</ErrorState>
    if (text === null) return <LoadingState align="center" />
    return <div ref={containerRef} data-testid="code-file-view" className="h-full min-h-0 [&_.cm-editor]:h-full" />
}
