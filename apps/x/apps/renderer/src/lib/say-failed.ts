import { toast } from '@/components/kit/toast'
import { t } from '@/i18n'

// Failures that say so (2026-12-11, "behaviour" in rowboat, part 2): about 25
// things a person does on the Local screens (saving a note, sending, renaming or
// deleting a chat, restoring a version) caught their failure, logged it to the
// console and said nothing, so a failure looked like success. A write that fails
// says what failed, and why, in a toast; a write left quiet on purpose says so in
// a "Best effort" comment (src/kit.test.ts holds both). A write nobody caught at
// all (adding a to-do, running a background task) is said by the backstop below.

/** Verbs that change something: an ipc channel `ns:<verb>…` that fails should say so. */
export const WRITE_VERB = /^(save|write|delete|remove|rename|create|update|set|send|stop|move|archive|unarchive|restore|upload|add|run|pin|unpin|post|edit|apply|toggle|join|leave|invite|revoke|clear|reset|install|uninstall|publish|discard|cancel|end|start|mark|copy|duplicate|import|export|sync|connect|disconnect|approve|dismiss|retry|patch|put|push|take|assign|forward|react|vote|schedule)/i

// Electron wraps a handler's error on its way to the renderer:
// "Error invoking remote method 'todo:addItem': Error: ENOSPC …".
const REMOTE = /^Error invoking remote method '([\w-]+):(\w+)': (?:[A-Za-z]*Error: )?/

/** Why it failed, in the words the failure gave, without Electron's wrapper. */
export function reasonOf(err: unknown): string {
    const message = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
    return message.replace(REMOTE, '').trim()
}

/** A person's action failed: say what, and why, in a toast; keep the error in the console. */
export function sayFailed(what: string, err?: unknown): void {
    console.error(`${what}:`, err)
    const why = reasonOf(err)
    // The kit's toast keys a notice by its words: an autosave failing every few
    // seconds shows one notice, not a stack.
    toast.error(what, why && why !== what ? { description: why } : undefined)
}

/** The same, as a promise's catch: `.catch(failed('Could not save the note'))`. */
export const failed = (what: string) => (err: unknown): void => sayFailed(what, err)

/**
 * The backstop, installed once per window: a write over ipc that nobody caught
 * (`void window.ipc.invoke('todo:addItem', …)`) says so too. Only a write: a read
 * that fails leaves its own empty or error state, and anything else unhandled is
 * not a person's action. The console still logs it as unhandled.
 */
export function sayUncaughtWriteFailures(target: Window = window): () => void {
    const listener = (event: PromiseRejectionEvent) => {
        const message = event.reason instanceof Error ? event.reason.message : ''
        const call = REMOTE.exec(message)
        if (!call || !WRITE_VERB.test(call[2]!)) return
        const why = reasonOf(event.reason)
        toast.error(t('common.actionFailed'), why ? { description: why } : undefined)
    }
    target.addEventListener('unhandledrejection', listener)
    return () => target.removeEventListener('unhandledrejection', listener)
}
