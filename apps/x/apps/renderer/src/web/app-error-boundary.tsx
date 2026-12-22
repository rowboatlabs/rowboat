import { Component, type ErrorInfo, type ReactNode } from 'react'
import { ErrorState, LoadingState } from '@/components/kit/page'
import { canReloadForNewBuild, isChunkLoadError, isReloadingForNewBuild, reloadForNewBuild } from './stale-build'

// The web app's one error boundary (2026-12-11, "thread goes blank" in rowboat).
// Without it a render that throws unmounts the whole tree and leaves an empty
// page. A chunk left behind by a deploy reloads the page once (stale-build.ts);
// anything else, or a chunk still missing after that reload, is said here with
// a Reload button.

export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
    state: { error: unknown } = { error: null }

    static getDerivedStateFromError(error: unknown) {
        return { error }
    }

    componentDidCatch(error: unknown, info: ErrorInfo) {
        console.error('[web] render failed', error, info.componentStack)
        if (isChunkLoadError(error)) reloadForNewBuild()
    }

    render() {
        const { error } = this.state
        if (error === null) return this.props.children
        // A reload under way, or about to start (componentDidCatch runs after this render).
        if (isReloadingForNewBuild() || (isChunkLoadError(error) && canReloadForNewBuild())) {
            return <LoadingState align="center" label="Loading the latest version…" className="h-svh" />
        }
        return (
            <ErrorState
                align="center"
                className="h-svh"
                title="Something went wrong"
                retryLabel="Reload"
                onRetry={() => window.location.reload()}
            >
                {error instanceof Error ? error.message : String(error)}
            </ErrorState>
        )
    }
}
