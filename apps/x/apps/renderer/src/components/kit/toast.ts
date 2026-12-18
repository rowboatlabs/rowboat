import { toast as sonner, type ExternalToast } from 'sonner'

// Short notices (DESIGN_LANGUAGE.md, "The kit"): sonner's toast, and the
// themed Toaster each window mounts once. A window outside the ThemeProvider
// (the quick-ask bar) mounts StandaloneToaster with its own theme.
export { Toaster as StandaloneToaster } from 'sonner'
export { Toaster } from '@/components/ui/sonner'

// One toast (2026-12-10, "pages look the same" in rowboat, part 3): the app
// had two, lib/toast (`toast(message, 'error')`, 76 files) and sonner's own
// (35 files). lib/toast replaced a notice with the same words instead of
// stacking a second, so a dialog that checks as you type says a thing once;
// sonner's stacked them. This is sonner's toast with that rule: a notice
// whose words are text, given no id, takes one from its kind and its words.
type Message = Parameters<typeof sonner>[0]
type Show = (message: Message, data?: ExternalToast) => string | number

const once = (kind: string, show: Show): Show => (message, data) =>
    show(message, data?.id !== undefined || typeof message !== 'string' ? data : { ...data, id: `${kind}:${message}` })

export const toast = Object.assign(once('message', sonner), {
    success: once('success', sonner.success),
    error: once('error', sonner.error),
    info: once('info', sonner.info),
    warning: once('warning', sonner.warning),
    loading: once('loading', sonner.loading),
    custom: sonner.custom,
    promise: sonner.promise,
    dismiss: sonner.dismiss,
})
