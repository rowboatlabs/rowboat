import { useEffect, useMemo, useState } from 'react'
import { fetchBlob } from '@/lib/spaces-presentation'

import { DocumentFileViewer } from '@/components/document-file-viewer'
import { FileViewerSourceContext } from '@/components/file-viewer-source'
import { createSpaceAttachmentSource } from '@/lib/space-attachment-source'
import { getViewerType } from '@/lib/file-types'
import { EmptyState, ErrorState, LoadingState } from '@/components/kit/page'
import { useI18n } from '@/i18n'

/** Preview the original attachment, independently of any entry in space files. */
export function BlobPreview({ src, name }: { src: string; name: string }) {
    const source = useMemo(() => createSpaceAttachmentSource(src, name), [src, name])
    if (getViewerType(name)) return (
        <FileViewerSourceContext.Provider value={source}>
            <div className="h-full min-h-0 flex-1 overflow-hidden"><DocumentFileViewer key={src} path={name} /></div>
        </FileViewerSourceContext.Provider>
    )
    return <TextAttachmentPreview src={src} />
}

function TextAttachmentPreview({ src }: { src: string }) {
    const { t } = useI18n()
    const [content, setContent] = useState<{ text?: string; truncated: boolean } | null>(null)
    const [error, setError] = useState(false)
    useEffect(() => {
        const controller = new AbortController()
        setContent(null)
        setError(false)
        void (async () => {
            try {
                const response = await fetchBlob(src, { signal: controller.signal })
                if (!response.ok) throw new Error(t('blobPreview.loadError'))
                const blob = await response.blob()
                const mime = blob.type.split(';')[0] ?? ''
                const isText = mime.startsWith('text/') || ['application/json', 'application/xml', 'application/javascript'].includes(mime)
                const text = isText ? await blob.slice(0, 1_000_000).text() : undefined
                if (controller.signal.aborted) return
                setContent({ text, truncated: isText && blob.size > 1_000_000 })
            } catch {
                if (!controller.signal.aborted) setError(true)
            }
        })()
        return () => controller.abort()
    }, [src])
    if (error) return <ErrorState align="center" title={t('blobPreview.failedTitle')}>{t('blobPreview.failedBody')}</ErrorState>
    if (!content) return <LoadingState align="center" label={t('blobPreview.loading')} />
    if (content.text !== undefined) return <div>{content.truncated && <p className="px-4 text-sm text-muted-foreground">{t('blobPreview.truncated')}</p>}<pre className="overflow-auto whitespace-pre-wrap break-words p-4 text-sm">{content.text}</pre></div>
    return <EmptyState align="center" title={t('blobPreview.unsupportedTitle')}>{t('blobPreview.unsupportedBody')}</EmptyState>
}
