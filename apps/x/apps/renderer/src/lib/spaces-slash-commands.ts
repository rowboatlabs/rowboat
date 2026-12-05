// Slash command arguments (2026-12-05, /task in spaces-ux plans/message-to-task.md).
// A command that declares an argument used to always need it: picking it
// completed to "/name " and a bare "/name" only showed its usage. /task opens
// a form whose title the argument only prefills, so its argument is optional:
// picking runs it at once, and a bare "/task" opens the form empty.

interface CommandArgs {
    name?: string
    args?: string
    argsOptional?: boolean
}

/** Picking from the menu completes to "/name " for an argument to be typed; otherwise it runs at once. */
export function completesOnPick(c: CommandArgs): boolean {
    return !!c.args && !c.argsOptional
}

/** The usage hint a command draft shows instead of running, or null when it runs. */
export function commandUsage(c: CommandArgs, args: string): string | null {
    return !args && completesOnPick(c) ? `Usage: /${c.name} ${c.args}` : null
}
