import { Button } from '@/components/kit/button'
import { Spinner } from '@/components/kit/page'

// Waiting on a Slack sign-in (harbor spec §8 Slack channels, 2026-12-10;
// useSlackSignIn in hooks/use-slack.ts): the person finishes in their
// browser, and the app reads again when they come back, or on "Check again".

export function SlackSignInWaiting({ url, checking, onCheck }: { url: string; checking: boolean; onCheck: () => void }) {
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-3 py-2 text-base">
            <Spinner size="sm" className="text-muted-foreground" />
            <span>Finish in your browser, then come back.</span>
            <Button variant="outline" size="sm" disabled={checking} onClick={onCheck}>Check again</Button>
            {/* A browser may block a page opened after a request (Safari does); a link the person clicks is never blocked. */}
            <a href={url} target="_blank" rel="noreferrer" className="text-sm text-link hover:underline">The page did not open? Use this link.</a>
        </div>
    )
}
