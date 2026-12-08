import { useState, useCallback, useRef } from 'react'
import type { Editor } from '@tiptap/react'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/kit/popover'
import {
  BoldIcon,
  ItalicIcon,
  StrikethroughIcon,
  CodeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  QuoteIcon,
  MinusIcon,
  LinkIcon,
  CodeSquareIcon,
  ExternalLinkIcon,
  Trash2Icon,
  ImageIcon,
  DownloadIcon,
  ChevronDownIcon,
  FileTextIcon,
  FileIcon,
  FileTypeIcon,
  CloudDownloadIcon,
  LoaderIcon,
  UploadCloudIcon,
  RadioIcon,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { GoogleDocsIcon, GoogleDriveIcon } from "@/components/onboarding/provider-icons"
import { formatRelativeTime } from '@/lib/relative-time'

interface EditorToolbarProps {
  editor: Editor | null
  onSelectionHighlight?: (range: { from: number; to: number } | null) => void
  onImageUpload?: (file: File) => Promise<void> | void
  onExport?: (format: 'md' | 'pdf' | 'docx') => void
  onOpenLiveNote?: () => void
  liveState?: LivePillState
  googleDoc?: GoogleDocToolbarState
}

export interface GoogleDocToolbarState {
  title: string
  isSyncing?: 'up' | 'down' | null
  lastSyncedAt?: string
  onOpen: () => void
  onSyncDown: () => void
  onSyncUp: () => void
}

export type LivePillVariant = 'passive' | 'idle' | 'running' | 'error'
export interface LivePillState {
  variant: LivePillVariant
  label: string
}

export function EditorToolbar({
  editor,
  onSelectionHighlight,
  onImageUpload,
  onExport,
  onOpenLiveNote,
  liveState,
  googleDoc,
}: EditorToolbarProps) {
  const [linkUrl, setLinkUrl] = useState('')
  const [isLinkPopoverOpen, setIsLinkPopoverOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const openLinkPopover = useCallback(() => {
    if (!editor) return
    const previousUrl = editor.getAttributes('link').href || ''
    setLinkUrl(previousUrl)

    // Highlight the current selection while popover is open
    const { from, to } = editor.state.selection
    if (from !== to && onSelectionHighlight) {
      onSelectionHighlight({ from, to })
    }

    setIsLinkPopoverOpen(true)
  }, [editor, onSelectionHighlight])

  const closeLinkPopover = useCallback(() => {
    setIsLinkPopoverOpen(false)
    setLinkUrl('')
    onSelectionHighlight?.(null)
  }, [onSelectionHighlight])

  const applyLink = useCallback(() => {
    if (!editor) return

    if (linkUrl === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
    } else {
      // Ensure URL has protocol
      let url = linkUrl.trim()
      if (url && !url.match(/^https?:\/\//i) && !url.startsWith('mailto:')) {
        url = 'https://' + url
      }
      editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    }
    closeLinkPopover()
  }, [editor, linkUrl, closeLinkPopover])

  const removeLink = useCallback(() => {
    if (!editor) return
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    closeLinkPopover()
  }, [editor, closeLinkPopover])

  const handleImageUpload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file || !onImageUpload) return

    // Reset file input immediately
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }

    // Call the upload handler (which handles placeholder insertion)
    try {
      await onImageUpload(file)
    } catch (error) {
      console.error('Failed to upload image:', error)
    }
  }, [onImageUpload])

  if (!editor) return null

  const isLinkActive = editor.isActive('link')

  return (
    <div className="editor-toolbar">
      {/* Text formatting */}
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleBold().run()}
        data-active={editor.isActive('bold') || undefined}
        aria-pressed={editor.isActive('bold')}
        label="Bold (Ctrl+B)"
        title="Bold (Ctrl+B)"
      >
        <BoldIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleItalic().run()}
        data-active={editor.isActive('italic') || undefined}
        aria-pressed={editor.isActive('italic')}
        label="Italic (Ctrl+I)"
        title="Italic (Ctrl+I)"
      >
        <ItalicIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleStrike().run()}
        data-active={editor.isActive('strike') || undefined}
        aria-pressed={editor.isActive('strike')}
        label="Strikethrough"
        title="Strikethrough"
      >
        <StrikethroughIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleCode().run()}
        data-active={editor.isActive('code') || undefined}
        aria-pressed={editor.isActive('code')}
        label="Inline Code"
        title="Inline Code"
      >
        <CodeIcon />
      </IconButton>

      <div className="separator" />

      {/* Headings */}
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        data-active={editor.isActive('heading', { level: 1 }) || undefined}
        aria-pressed={editor.isActive('heading', { level: 1 })}
        label="Heading 1"
        title="Heading 1"
      >
        <Heading1Icon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        data-active={editor.isActive('heading', { level: 2 }) || undefined}
        aria-pressed={editor.isActive('heading', { level: 2 })}
        label="Heading 2"
        title="Heading 2"
      >
        <Heading2Icon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        data-active={editor.isActive('heading', { level: 3 }) || undefined}
        aria-pressed={editor.isActive('heading', { level: 3 })}
        label="Heading 3"
        title="Heading 3"
      >
        <Heading3Icon />
      </IconButton>

      <div className="separator" />

      {/* Lists */}
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        data-active={editor.isActive('bulletList') || undefined}
        aria-pressed={editor.isActive('bulletList')}
        label="Bullet List"
        title="Bullet List"
      >
        <ListIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        data-active={editor.isActive('orderedList') || undefined}
        aria-pressed={editor.isActive('orderedList')}
        label="Ordered List"
        title="Ordered List"
      >
        <ListOrderedIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleTaskList().run()}
        data-active={editor.isActive('taskList') || undefined}
        aria-pressed={editor.isActive('taskList')}
        label="Task List"
        title="Task List"
      >
        <ListTodoIcon />
      </IconButton>

      <div className="separator" />

      {/* Blocks */}
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
        data-active={editor.isActive('blockquote') || undefined}
        aria-pressed={editor.isActive('blockquote')}
        label="Blockquote"
        title="Blockquote"
      >
        <QuoteIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        data-active={editor.isActive('codeBlock') || undefined}
        aria-pressed={editor.isActive('codeBlock')}
        label="Code Block"
        title="Code Block"
      >
        <CodeSquareIcon />
      </IconButton>
      <IconButton
        variant="ghost"
        size="lg"
        onClick={() => editor.chain().focus().setHorizontalRule().run()}
        label="Horizontal Rule"
        title="Horizontal Rule"
      >
        <MinusIcon />
      </IconButton>

      {/* Link with popover */}
      <Popover
        open={isLinkPopoverOpen}
        onOpenChange={(open) => {
          if (!open) {
            closeLinkPopover()
          }
        }}
      >
        <PopoverTrigger asChild>
          <IconButton
            variant="ghost"
            size="lg"
            onClick={openLinkPopover}
            data-active={isLinkActive || undefined}
            aria-pressed={isLinkActive}
            label="Link"
            title="Link"
          >
            <LinkIcon />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-3" align="start">
          <div className="flex flex-col gap-3">
            <div className="text-base font-medium">
              {isLinkActive ? 'Edit Link' : 'Add Link'}
            </div>
            <Input
              placeholder="https://example.com"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  applyLink()
                }
                if (e.key === 'Escape') {
                  setIsLinkPopoverOpen(false)
                }
              }}
              autoFocus
            />
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={applyLink} className="flex-1">
                {isLinkActive ? 'Update' : 'Apply'}
              </Button>
              {isLinkActive && (
                <>
                  <IconButton
                    size="md"
                    variant="outline"
                    onClick={() => {
                      window.open(linkUrl, '_blank')
                    }}
                    label="Open link"
                    title="Open link"
                  >
                    <ExternalLinkIcon />
                  </IconButton>
                  <IconButton
                    size="md"
                    variant="outline"
                    onClick={removeLink}
                    label="Remove link"
                    title="Remove link"
                  >
                    <Trash2Icon />
                  </IconButton>
                </>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>

      {/* Image upload */}
      {onImageUpload && (
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageUpload}
            className="hidden"
          />
          <IconButton
            variant="ghost"
            size="lg"
            onClick={() => fileInputRef.current?.click()}
            label="Insert Image"
            title="Insert Image"
          >
            <ImageIcon />
          </IconButton>
        </>
      )}

      {/* Export */}
      {onExport && (
        <>
          <div className="separator" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                variant="ghost"
                size="lg"
                label="Export"
                title="Export"
              >
                <DownloadIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onExport('md')}>
                <FileTextIcon className="size-4 mr-2" />
                Markdown (.md)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExport('pdf')}>
                <FileIcon className="size-4 mr-2" />
                PDF (.pdf)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExport('docx')}>
                <FileTypeIcon className="size-4 mr-2" />
                Word (.docx)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {googleDoc && (
        <>
          <div className="separator" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                title={`Google Doc: ${googleDoc.title}`}
                disabled={Boolean(googleDoc.isSyncing)}
              >
                {googleDoc.isSyncing ? (
                  <LoaderIcon className="size-4 animate-spin" />
                ) : (
                  <GoogleDocsIcon className="size-4" />
                )}
                <ChevronDownIcon className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="font-normal text-muted-foreground">
                {googleDoc.lastSyncedAt
                  ? `Last synced ${formatRelativeTime(googleDoc.lastSyncedAt)}`
                  : 'Not synced yet'}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={googleDoc.onOpen}>
                <GoogleDriveIcon className="size-4 mr-2" />
                Open Google Doc
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={googleDoc.onSyncDown} disabled={Boolean(googleDoc.isSyncing)}>
                <CloudDownloadIcon className="size-4 mr-2" />
                Sync down
              </DropdownMenuItem>
              <DropdownMenuItem onClick={googleDoc.onSyncUp} disabled={Boolean(googleDoc.isSyncing)}>
                <UploadCloudIcon className="size-4 mr-2" />
                Sync up
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {/* Live Note pill — pushed to far right */}
      {onOpenLiveNote && liveState && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenLiveNote}
          title={liveState.variant === 'passive' ? 'Make this note live' : 'Live note'}
          className={liveState.variant === 'running' ? 'ml-auto animate-pulse' : 'ml-auto'}
        >
          {/* A failed run shows on the icon; the button keeps the toolbar's look (2026-12-08, kit buttons). */}
          <RadioIcon className={liveState.variant === 'error' ? 'text-warning' : undefined} />
          <span className="truncate max-w-[160px]">{liveState.label}</span>
        </Button>
      )}
    </div>
  )
}
