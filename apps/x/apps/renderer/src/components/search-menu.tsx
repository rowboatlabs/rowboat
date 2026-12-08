import { Globe } from 'lucide-react'
import { useOpenBrowser } from '@/contexts/browser-context'
import { cn } from '@/lib/utils'
import { Button } from '@/components/kit/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'

export function SearchMenuItems({
  searchAvailable,
  searchEnabled,
  onSearchEnabledChange,
}: {
  searchAvailable: boolean
  searchEnabled: boolean
  onSearchEnabledChange: (enabled: boolean) => void
}) {
  const openBrowser = useOpenBrowser()
  return (
    <>
      {searchAvailable && (
        <DropdownMenuCheckboxItem
          checked={searchEnabled}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={onSearchEnabledChange}
        >
          Web search
        </DropdownMenuCheckboxItem>
      )}
      {openBrowser && (
        <DropdownMenuItem onSelect={openBrowser}>
          <Globe className="size-4" />
          Open browser
        </DropdownMenuItem>
      )}
    </>
  )
}

export function SearchMenu({
  searchAvailable,
  searchEnabled,
  onSearchEnabledChange,
  showLabel = true,
}: {
  searchAvailable: boolean
  searchEnabled: boolean
  onSearchEnabledChange: (enabled: boolean) => void
  showLabel?: boolean
}) {
  const openBrowser = useOpenBrowser()
  if (!searchAvailable && !openBrowser) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          aria-label="Search"
          variant={searchAvailable && searchEnabled ? 'secondary' : 'ghost'}
          size="sm"
          pill
          className={cn('shrink-0', !(searchAvailable && searchEnabled && showLabel) && 'w-7')}
        >
          <Globe className="h-4 w-4 shrink-0" />
          {searchAvailable && searchEnabled && showLabel && (
            <span className="ml-1.5 whitespace-nowrap text-sm font-medium">Search</span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="min-w-44">
        <SearchMenuItems
          searchAvailable={searchAvailable}
          searchEnabled={searchEnabled}
          onSearchEnabledChange={onSearchEnabledChange}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
