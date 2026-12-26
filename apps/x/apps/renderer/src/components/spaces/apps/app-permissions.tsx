import { splitTools, toolLabel } from './app-tools'

/** What a version of an app may do as the person using it, in full: shown before a draft opens and before an admin turns one on. */
export function AppPermissions({ tools }: { tools: readonly string[] }) {
    const { reads, changes } = splitTools(tools)
    if (tools.length === 0) {
        return <p className="text-sm text-muted-foreground">It cannot read or change anything on this server. It only keeps its own data.</p>
    }
    return (
        <dl className="space-y-2 text-sm">
            {reads.length > 0 && <div>
                <dt className="font-medium text-foreground">Can read, as whoever uses it</dt>
                <dd className="mt-0.5 text-muted-foreground">{reads.map(toolLabel).join(', ')}</dd>
            </div>}
            {changes.length > 0 && <div>
                <dt className="font-medium text-foreground">Can change, as whoever uses it</dt>
                <dd className="mt-0.5 text-muted-foreground">{changes.map(toolLabel).join(', ')}</dd>
            </div>}
        </dl>
    )
}
