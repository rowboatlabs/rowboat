import * as React from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"
import { useAllTabMeta } from "@/lib/tab-meta"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/kit/context-menu"
import { IconButton, Pressable } from "@/components/kit/button"
import { Reveal } from "@/components/kit/reveal"

export type ChatTab = {
  id: string
  runId: string | null
  // Identity of the CHAT this tab currently shows. Minted fresh on every
  // rebinding (new chat, opening a history item into this tab) and kept
  // stable when a draft chat's first send binds its runId — so components
  // keyed by it remount exactly when the tab starts showing a different
  // chat, never mid-send. Chat sessions behave like self-sufficient
  // component instances; tabs stay dumb containers.
  chatId: string
}

export type FileTab = {
  id: string
  path: string
}

interface TabBarProps<T> {
  tabs: T[]
  activeTabId: string
  getTabTitle: (tab: T) => string
  getTabId: (tab: T) => string
  isProcessing?: (tab: T) => boolean
  onSwitchTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  /** Close the supplied tabs in one parent state update, preserving a surviving active tab. */
  onCloseTabs: (tabIds: string[]) => void
  layout?: 'fill' | 'scroll'
  allowSingleTabClose?: boolean
}

export function TabBar<T>({
  tabs,
  activeTabId,
  getTabTitle,
  getTabId,
  isProcessing,
  onSwitchTab,
  onCloseTab,
  onCloseTabs,
  layout = 'fill',
  allowSingleTabClose = false,
}: TabBarProps<T>) {
  // Content-reported meta (see lib/tab-meta.ts): a tab whose content reports
  // its own title/busy wins over the strip's derivation props; the props stay
  // as the fallback for unmigrated content (file tabs, draft chats).
  const tabMeta = useAllTabMeta()
  return (
    <div
      className={cn(
        'rowboat-tabbar flex flex-1 self-stretch min-w-0',
        layout === 'scroll'
          ? 'overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
          : 'overflow-hidden'
      )}
    >
      {tabs.map((tab, index) => {
        const tabId = getTabId(tab)
        const isActive = tabId === activeTabId
        const meta = tabMeta.get(tabId)
        const title = meta?.title ?? getTabTitle(tab)
        // The strip currently renders no busy indicator (the green dot was
        // removed deliberately); the effective value is still resolved
        // content-first and exposed as data-busy for styling/tests.
        const busy = meta?.busy ?? isProcessing?.(tab) ?? false

        return (
          <React.Fragment key={tabId}>
            {index > 0 && (
              <div className="self-stretch w-px bg-border/70 shrink-0" aria-hidden="true" />
            )}
            <ContextMenu>
              <ContextMenuTrigger asChild>
                {/* The tab holds its button and its close button side by side (2026-12-10, "pages
                    look the same"): the close was a span with role="button" inside the tab's
                    button, out of the keyboard's reach. */}
                <div data-reveal-host=""
                  data-busy={busy || undefined}
                  data-active={isActive || undefined}
                  className={cn(
                    'rowboat-tab titlebar-no-drag group/tab relative flex items-center gap-1.5 px-3 self-stretch text-sm transition-colors',
                    layout === 'scroll' ? 'min-w-[140px] max-w-[240px]' : 'min-w-0 max-w-[220px]',
                    isActive
                      ? 'bg-raised text-foreground'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                  style={layout === 'scroll' ? { flex: '0 0 auto' } : { flex: '1 1 0px' }}
                >
                  {/* Exception (kit/button): a tab in the chat tab strip, whose raised active tab and its underline are one design in App.css (.rowboat-tab); stretched over the tab. */}
                  <Pressable type="button" onClick={() => onSwitchTab(tabId)} className="min-w-0 flex-1 truncate text-left after:absolute after:inset-0">
                    {title}
                  </Pressable>
                  {(allowSingleTabClose || tabs.length > 1) && (
                    <Reveal asChild>
                      <IconButton size="xs" label="Close tab" onClick={() => onCloseTab(tabId)}
                        className="relative z-10">
                        <X className="size-3" />
                      </IconButton>
                    </Reveal>
                  )}
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem
                  disabled={!allowSingleTabClose && tabs.length === 1}
                  onSelect={() => onCloseTab(tabId)}
                >
                  Close tab
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  disabled={tabs.length === 1}
                  onSelect={() => onCloseTabs(tabs.filter((item) => getTabId(item) !== tabId).map(getTabId))}
                >
                  Close other tabs
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={index === tabs.length - 1}
                  onSelect={() => onCloseTabs(tabs.slice(index + 1).map(getTabId))}
                >
                  Close tabs to the right
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
            {/* Right edge divider after last tab to close off the section */}
            {index === tabs.length - 1 && (
              <div className="self-stretch w-px bg-border/70 shrink-0" aria-hidden="true" />
            )}
          </React.Fragment>
        )
      })}
    </div>
  )
}
