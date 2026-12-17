import { vi } from 'vitest'

// The kit's toast in a test (2026-12-10, one toast): mock it with
//   vi.mock('@/components/kit/toast', () => import('@/test/toast'))
// and assert on toast.error, toast.success, toast (a plain notice), or on
// toastsShown(), every notice in the order it was shown.
const KINDS = ['success', 'error', 'info', 'warning', 'loading'] as const

export const toast = Object.assign(vi.fn(), {
    success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(),
    custom: vi.fn(), promise: vi.fn(), dismiss: vi.fn(),
})
export const Toaster = () => null
export const StandaloneToaster = () => null

export type Shown = { kind: 'message' | (typeof KINDS)[number]; message: unknown; data?: unknown }

/** Every notice shown, of any kind, in order. */
export function toastsShown(): Shown[] {
    const all: (Shown & { order: number })[] = []
    const take = (kind: Shown['kind'], fn: ReturnType<typeof vi.fn>) => fn.mock.calls.forEach((call, i) =>
        all.push({ kind, message: call[0], ...(call[1] !== undefined ? { data: call[1] } : {}), order: fn.mock.invocationCallOrder[i]! }))
    take('message', toast)
    for (const kind of KINDS) take(kind, toast[kind])
    return all.sort((a, b) => a.order - b.order).map((shown) => { const { kind, message, data } = shown; return data === undefined ? { kind, message } : { kind, message, data } })
}

/** Forget the notices shown so far. */
export function clearToasts(): void {
    toast.mockClear()
    for (const kind of KINDS) toast[kind].mockClear()
}
