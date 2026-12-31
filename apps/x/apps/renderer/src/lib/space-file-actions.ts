import type { spaces } from '@x/shared'
import { blobAppUrl } from './spaces-presentation'
import { toast } from '@/components/kit/toast'
import { invokeSpace } from './spaces-invoke'
import { t } from '@/i18n'

type FileInfo = Pick<spaces.SpacesAssetEntry, 'path' | 'blob'>
type FileRef = { orgId: string; spaceId: string; assetId: string }

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'mdx', 'txt', 'text', 'log', 'csv', 'tsv',
  'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm', 'css', 'scss',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java',
  'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'sql',
  'ini', 'cfg', 'conf', 'env', 'excalidraw',
])

/** Inline documents are text; uploaded files need a text MIME type or a known extension. */
export function spaceFileCopyLabel(file: FileInfo): string | null {
  const name = file.path.split('/').pop()?.toLowerCase() ?? ''
  const ext = name.split('.').pop() ?? ''
  const mime = file.blob?.mime.split(';')[0].trim().toLowerCase()
  // SVG is source text, but is presented as an image alongside the other binary previews.
  if (mime?.startsWith('image/') || mime?.startsWith('audio/') || mime?.startsWith('video/')) return null
  const textMime = mime?.startsWith('text/') || mime === 'application/json' || mime === 'application/xml'
    || mime === 'application/javascript' || mime === 'application/x-yaml'
    || mime?.endsWith('+json') || mime?.endsWith('+xml')
  const genericMime = !mime || mime === 'application/octet-stream'
  const knownText = TEXT_EXTENSIONS.has(ext) || /^(readme|license|dockerfile|makefile)$/.test(name)
  if (file.blob && !textMime && !(genericMime && knownText)) return null
  return ext === 'md' || ext === 'markdown' || ext === 'mdx' || mime === 'text/markdown'
    ? t('files.copyMarkdown') : t('files.copyContent')
}

export async function copySpaceFile(ref: FileRef): Promise<void> {
  try {
    const asset = await window.ipc.invoke('spaces:readAsset', ref)
    const label = spaceFileCopyLabel(asset)
    if (!label) throw new Error(t('files.cannotCopyText'))
    let content = asset.content
    if (asset.blob) {
      const response = await fetch(blobAppUrl(ref, asset.blob.hash))
      if (!response.ok) throw new Error(t('files.couldNotLoadContents'))
      content = await response.text()
    }
    await navigator.clipboard.writeText(content)
    toast.success(label === t('files.copyMarkdown') ? t('files.markdownCopied') : t('files.contentCopied'))
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('files.couldNotCopyContents'))
  }
}

export async function downloadSpaceFile(ref: FileRef): Promise<void> {
  try {
    const result = await window.ipc.invoke('spaces:saveAsset', ref)
    if (result.saved) toast.success(t('files.saved'))
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('files.couldNotDownload'))
  }
}

/** What a dragged file row carries: its asset id. The tree, the Files list and the gallery share it. */
export const ASSET_DRAG_MIME = 'application/x-rowboat-asset-id'

/**
 * Move or rename a space file by giving it a new full path (folders are path
 * prefixes). The file keeps its id, so whatever has it open stays open. Shared
 * by the tree, the Files list and the gallery (2026-12-17).
 */
export async function moveSpaceFile(ref: { orgId: string; spaceId: string }, entry: Pick<spaces.SpacesAssetEntry, 'id' | 'path' | 'version'>, toPath: string): Promise<void> {
  if (!toPath || toPath === entry.path) return
  try {
    const res = await invokeSpace('spaces:moveAsset', { orgId: ref.orgId, spaceId: ref.spaceId, assetId: entry.id, toPath, baseVersion: entry.version })
    if (res.outcome === 'conflict') toast.error(t('files.changedMeanwhile', { path: entry.path }))
    else toast.success(t('files.movedTo', { path: toPath }))
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('files.couldNotMove'))
  }
}
