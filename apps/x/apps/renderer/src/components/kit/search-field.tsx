import type { ComponentProps, KeyboardEvent, ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// The app's one search field (2026-12-08, "standardised components" in
// rowboat): a magnifier, the query, and what trails it. It is the Spaces
// header's look, the field that started "consistent-ui": the recessed fill,
// a hairline on hover, paper while you type. `sm` sits in toolbars, pickers
// and headers; `md` on pages and in dialogs. `onClear` adds the clear button,
// and Escape then clears the query before it leaves the field.

type SearchFieldProps = Omit<ComponentProps<'input'>, 'size' | 'type' | 'value'> & {
    value: string
    size?: 'sm' | 'md'
    /** Clears the query: shows an × while there is one, and Escape clears before it blurs. */
    onClear?: () => void
    /** After the query: a shortcut hint, a match count. */
    trailing?: ReactNode
    /** The field's box (width, margins), not the input. */
    className?: string
}

export function SearchField({ value, size = 'md', onClear, trailing, className, placeholder, onKeyDown, ...input }: SearchFieldProps) {
    const { t } = useI18n()
    const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event)
        if (event.defaultPrevented || event.key !== 'Escape' || !onClear) return
        if (value) {
            event.preventDefault()
            event.stopPropagation()
            onClear()
        } else {
            event.currentTarget.blur()
        }
    }
    return (
        <label
            className={cn(
                'flex w-full min-w-0 items-center rounded-md border border-transparent bg-field text-muted-foreground transition-colors',
                'hover:border-input focus-within:border-ring focus-within:bg-background',
                size === 'sm' ? 'h-7 gap-1.5 px-2 text-sm' : 'h-8 gap-2 px-2.5 text-base',
                className,
            )}
        >
            <Search aria-hidden className={cn('shrink-0', size === 'sm' ? 'size-3.5' : 'size-4')} />
            <input
                {...input}
                type="text"
                value={value}
                placeholder={placeholder}
                aria-label={input['aria-label'] ?? placeholder}
                onKeyDown={keyDown}
                className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
            />
            {trailing}
            {onClear && value && (
                <button
                    type="button"
                    aria-label={t('common.clearSearch')}
                    title={t('common.clearSearch')}
                    onClick={onClear}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs hover:bg-accent hover:text-foreground"
                >
                    <X aria-hidden className="size-3.5" />
                </button>
            )}
        </label>
    )
}
