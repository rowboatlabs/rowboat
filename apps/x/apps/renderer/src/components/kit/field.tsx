import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { ChevronDown } from 'lucide-react'
import { Select as SelectPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'

// The app's form fields (2026-12-08, "standardised components" in rowboat):
// one look for every place you type or pick, so a field of a kind looks and
// behaves the same wherever it is. A field is recessed at rest (the `muted`
// fill, no border), shows a hairline on hover, and turns to paper with a
// `ring` border while you type: the search field's look, which the text field
// in DESIGN_LANGUAGE.md already described. Sizes match the buttons', so a field
// and a button of a size sit flush. className carries layout only (width,
// margins, flex); kit.test.ts enforces it.
//
//   Input         a line of text. `inline` for a name or title edited in place
//                 (it reads as the text until hovered or focused); `bare` inside
//                 a frame that draws the field (the chips of a To line, a composer)
//   Textarea      lines of text, the same variants
//   NativeSelect  the platform's own picker, drawn as a field
//   SelectTrigger the kit Select's button, drawn as a field
//   Checkbox, Radio, Slider   the platform's own controls in the theme's accent

const field = cva(
    'w-full min-w-0 border font-normal text-foreground outline-none transition-colors placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive',
    {
        variants: {
            variant: {
                default: 'rounded-md border-transparent bg-field hover:border-input focus-visible:border-ring focus-visible:bg-background',
                inline: 'rounded-md border-transparent bg-transparent hover:border-input focus-visible:border-ring focus-visible:bg-background',
                bare: 'border-0 bg-transparent p-0',
            },
            size: {
                xs: 'h-6 px-1.5 text-sm',
                sm: 'h-7 px-2 text-sm',
                md: 'h-8 px-2.5 text-base',
                lg: 'h-9 px-3 text-base',
            },
        },
        compoundVariants: [{ variant: 'bare', class: 'h-auto px-0' }],
        defaultVariants: { variant: 'default', size: 'md' },
    },
)

type FieldProps = VariantProps<typeof field>

export function Input({ className, variant, size, type, ...props }: Omit<ComponentProps<'input'>, 'size'> & FieldProps) {
    return <input data-slot="input" type={type} className={cn(field({ variant, size }), className)} {...props} />
}

// A textarea's height is its rows, or its content (field-sizing-content), so its size sets only text and padding.
const textareaSize = { xs: 'h-auto px-1.5 py-1 text-sm', sm: 'h-auto px-2 py-1.5 text-sm', md: 'h-auto px-2.5 py-2 text-base', lg: 'h-auto px-3 py-2 text-base' }

export function Textarea({ className, variant, size, ...props }: ComponentProps<'textarea'> & FieldProps) {
    return (
        <textarea
            data-slot="textarea"
            className={cn(field({ variant, size }), variant !== 'bare' && textareaSize[size ?? 'md'], 'block', className)}
            {...props}
        />
    )
}

/** The platform's own picker, drawn as a field; className sizes the field (width, margins). */
export function NativeSelect({ className, size, children, ...props }: Omit<ComponentProps<'select'>, 'size'> & { size?: FieldProps['size'] }) {
    return (
        <span data-slot="native-select" className={cn('relative inline-flex min-w-0', className)}>
            <select className={cn(field({ size }), 'appearance-none pr-7')} {...props}>
                {children}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        </span>
    )
}

/** The kit Select's button, drawn as a field. */
export function SelectTrigger({ className, size, children, ...props }: ComponentProps<typeof SelectPrimitive.Trigger> & { size?: FieldProps['size'] }) {
    return (
        <SelectPrimitive.Trigger
            data-slot="select-trigger"
            className={cn(
                field({ size }),
                'flex w-fit items-center justify-between gap-2 whitespace-nowrap data-[placeholder]:text-muted-foreground data-[state=open]:border-ring data-[state=open]:bg-background',
                '*:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2',
                "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
                className,
            )}
            {...props}
        >
            {children}
            <SelectPrimitive.Icon asChild>
                <ChevronDown className="size-3.5" />
            </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
    )
}

// The platform's own controls keep their behaviour (a change event, a form
// value, the keyboard); the theme gives them its accent and the focus ring.
const control = 'shrink-0 cursor-pointer accent-primary outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'

export function Checkbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
    return <input type="checkbox" data-slot="checkbox" className={cn(control, 'size-4', className)} {...props} />
}

export function Radio({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
    return <input type="radio" data-slot="radio" className={cn(control, 'size-4', className)} {...props} />
}

export function Slider({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
    return <input type="range" data-slot="slider" className={cn(control, 'w-full', className)} {...props} />
}
