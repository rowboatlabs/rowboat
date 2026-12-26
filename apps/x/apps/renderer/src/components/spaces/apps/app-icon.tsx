import { cn } from '@/lib/utils'

/** An app's mark: its own emoji, else the first letter of its name. */
export function AppIcon({ icon, name, size = 'md' }: { icon?: string | undefined; name: string; size?: 'sm' | 'md' }) {
    return (
        // Exception: an app's mark, a tile holding its emoji or initial as a space's does, not a badge.
        <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center bg-muted font-medium text-muted-foreground',
            size === 'sm' ? 'size-5 rounded-md text-xs' : 'size-9 rounded-lg text-lg')}>
            {icon || name.trim().charAt(0).toUpperCase() || '?'}
        </span>
    )
}
