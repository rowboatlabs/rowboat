"use client"

import * as React from "react"
import { Calendar } from "lucide-react"
import { ChatsCircle } from "@phosphor-icons/react"
import { FirefliesIcon, GoogleIcon, OutlookIcon, SlackIcon } from "@/components/onboarding/provider-icons"
import { Button, TextButton } from "@/components/kit/button"
import { Switch } from "@/components/kit/switch"
import { Checkbox } from "@/components/kit/input"
import { Textarea } from "@/components/kit/textarea"
import { GoogleClientIdModal } from "@/components/google-client-id-modal"
import { ComposioApiKeyModal } from "@/components/composio-api-key-modal"
import { useConnectors, actionableSlackError } from "@/hooks/useConnectors"
import { LoadingState, Spinner } from '@/components/kit/page'
import { toast } from "@/components/kit/toast"

interface ConnectedAccountsSettingsProps {
  dialogOpen: boolean
}

function relativeTime(iso?: string): string {
  if (!iso) return "never"
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return "never"
  const diffSec = Math.round((Date.now() - then) / 1000)
  if (diffSec < 60) return "just now"
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.round(diffHr / 24)}d ago`
}

// Spaces → brain (2026-12-15): the built-in 'spaces' knowledge source (core
// knowledge/sources/repo.ts) starts off; this switch is the only way on.
const SPACES_SOURCE = {
  id: 'spaces',
  provider: 'spaces',
  artifactDir: 'knowledge_sources/spaces',
  syncMode: 'poll',
  intervalMs: 5 * 60 * 1000,
  scopes: [],
} as const

function SpacesKnowledgeRow({ dialogOpen }: { dialogOpen: boolean }) {
  const [enabled, setEnabled] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (!dialogOpen) return
    let cancelled = false
    window.ipc.invoke('knowledgeSources:getConfig', null)
      .then(result => {
        if (!cancelled) setEnabled(Boolean(result.sources.find(source => source.id === SPACES_SOURCE.id)?.enabled))
      })
      .catch(error => console.error('Failed to load knowledge sources:', error))
    return () => { cancelled = true }
  }, [dialogOpen])

  const toggle = async (next: boolean) => {
    setSaving(true)
    try {
      await window.ipc.invoke('knowledgeSources:upsert', { ...SPACES_SOURCE, scopes: [], enabled: next })
      setEnabled(next)
      toast.success(next ? 'Spaces will be added to your knowledge' : 'Spaces knowledge sync turned off')
    } catch (error) {
      console.error('Failed to save Spaces knowledge source:', error)
      toast.error('Failed to save Spaces knowledge source')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-md px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <ChatsCircle className="size-5 shrink-0" />
          <div className="flex flex-col min-w-0">
            <span className="text-base font-medium truncate">Spaces to knowledge</span>
            <span className="text-sm text-muted-foreground truncate">
              Add threads from the shared spaces you're in to the knowledge graph (DMs stay out)
            </span>
          </div>
        </div>
        <Switch aria-label="Spaces to knowledge" checked={enabled} onCheckedChange={toggle} disabled={saving} />
      </div>
    </div>
  )
}

export function ConnectedAccountsSettings({ dialogOpen }: ConnectedAccountsSettingsProps) {
  const c = useConnectors(dialogOpen)
  // Windows exclusively locks Slack's Cookies DB while it runs, so we offer a
  // "quit Slack first" one-click import there. mac/Linux import with Slack open.
  const isWindows = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('win')

  const renderOAuthProvider = (provider: string, displayName: string, icon: React.ReactNode, description: string, disabledReason?: string) => {
    const state = c.providerStates[provider] || {
      isConnected: false,
      isLoading: true,
      isConnecting: false,
    }
    const needsReconnect = Boolean(c.providerStatus[provider]?.error)
    const connectDisabled = !state.isConnected && !needsReconnect && Boolean(disabledReason)

    return (
      <div
        key={provider}
        className="flex items-center justify-between gap-2 rounded-md px-3 py-2"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {icon}
          <div className="flex flex-col min-w-0">
            <span className="text-base font-medium truncate">{displayName}</span>
            {state.isLoading ? (
              <span className="text-sm text-muted-foreground">Checking...</span>
            ) : needsReconnect ? (
              <span className="text-sm text-warning">Needs reconnect</span>
            ) : state.isConnected ? (
              <span className="text-sm text-success">Connected</span>
            ) : connectDisabled ? (
              <span className="text-sm text-muted-foreground truncate">{disabledReason}</span>
            ) : (
              <span className="text-sm text-muted-foreground truncate">{description}</span>
            )}
          </div>
        </div>
        <div className="shrink-0">
          {state.isLoading ? (
            <Spinner size="md" className="text-muted-foreground" />
          ) : needsReconnect ? (
            <Button
              variant="default"
              size="sm"
              onClick={() => c.handleReconnect(provider)}
            >
              Reconnect
            </Button>
          ) : state.isConnected ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => c.handleDisconnect(provider)}
            >
              Disconnect
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              onClick={() => c.handleConnect(provider)}
              disabled={state.isConnecting || connectDisabled}
              tooltip={connectDisabled ? disabledReason : undefined}
            >
              {state.isConnecting ? (
                <Spinner size="xs" />
              ) : (
                "Connect"
              )}
            </Button>
          )}
        </div>
      </div>
    )
  }

  if (c.providersLoading) {
    return (
      <LoadingState align="center" />
    )
  }

  return (
    <>
      <GoogleClientIdModal
        open={c.googleClientIdOpen}
        onOpenChange={(nextOpen) => {
          c.setGoogleClientIdOpen(nextOpen)
          if (!nextOpen) {
            c.setGoogleClientIdDescription(undefined)
          }
        }}
        onSubmit={c.handleGoogleClientIdSubmit}
        isSubmitting={c.providerStates.google?.isConnecting ?? false}
        description={c.googleClientIdDescription}
      />
      <ComposioApiKeyModal
        open={c.composioApiKeyOpen}
        onOpenChange={c.setComposioApiKeyOpen}
        onSubmit={c.handleComposioApiKeySubmit}
        isSubmitting={c.gmailConnecting}
      />

      <div className="space-y-1">
        {/* Email & Calendar Section */}
        {(c.useComposioForGoogle || c.useComposioForGoogleCalendar || c.providers.includes('google') || c.providers.includes('microsoft')) && (
          <>
            <div className="px-3 pt-1 pb-0.5">
              <span className="text-sm text-muted-foreground">
                Email & Calendar
              </span>
            </div>
            {c.useComposioForGoogle ? (
              <div className="flex items-center justify-between gap-2 rounded-md px-3 py-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <GoogleIcon className="size-5 shrink-0" />
                  <div className="flex flex-col min-w-0">
                    <span className="text-base font-medium truncate">Gmail</span>
                    {c.gmailLoading ? (
                      <span className="text-sm text-muted-foreground">Checking...</span>
                    ) : c.gmailConnected ? (
                      <span className="text-sm text-success">Connected</span>
                    ) : (
                      <span className="text-sm text-muted-foreground truncate">Sync emails</span>
                    )}
                  </div>
                </div>
                <div className="shrink-0">
                  {c.gmailLoading ? (
                    <Spinner size="md" className="text-muted-foreground" />
                  ) : c.gmailConnected ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={c.handleDisconnectGmail}
                    >
                      Disconnect
                    </Button>
                  ) : (
                    <Button
                      variant="default"
                      size="sm"
                      onClick={c.handleConnectGmail}
                      disabled={c.gmailConnecting}
                    >
                      {c.gmailConnecting ? (
                        <Spinner size="xs" />
                      ) : (
                        "Connect"
                      )}
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              c.providers.includes('google') && renderOAuthProvider(
                'google',
                'Google',
                <GoogleIcon className="size-5" />,
                'Sync emails and calendar',
                // Only one email provider at a time — the main process
                // enforces this too; the disabled button just explains it.
                c.providerStates.microsoft?.isConnected ? 'Disconnect Microsoft Outlook first' : undefined,
              )
            )}
            {c.providers.includes('microsoft') && renderOAuthProvider(
              'microsoft',
              'Microsoft Outlook',
              <OutlookIcon className="size-5" />,
              'Sync email and calendar',
              c.providerStates.google?.isConnected ? 'Disconnect Google first' : undefined,
            )}
            {c.useComposioForGoogleCalendar && (
              <div className="flex items-center justify-between gap-2 rounded-md px-3 py-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Calendar className="size-5 shrink-0" />
                  <div className="flex flex-col min-w-0">
                    <span className="text-base font-medium truncate">Google Calendar</span>
                    {c.googleCalendarLoading ? (
                      <span className="text-sm text-muted-foreground">Checking...</span>
                    ) : c.googleCalendarConnected ? (
                      <span className="text-sm text-success">Connected</span>
                    ) : (
                      <span className="text-sm text-muted-foreground truncate">Sync calendar events</span>
                    )}
                  </div>
                </div>
                <div className="shrink-0">
                  {c.googleCalendarLoading ? (
                    <Spinner size="md" className="text-muted-foreground" />
                  ) : c.googleCalendarConnected ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={c.handleDisconnectGoogleCalendar}
                    >
                      Disconnect
                    </Button>
                  ) : (
                    <Button
                      variant="default"
                      size="sm"
                      onClick={c.handleConnectGoogleCalendar}
                      disabled={c.googleCalendarConnecting}
                    >
                      {c.googleCalendarConnecting ? (
                        <Spinner size="xs" />
                      ) : (
                        "Connect"
                      )}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {/* Meeting Notes Section */}
        {c.providers.includes('fireflies-ai') && (
          <>
            <div className="px-3 pt-1 pb-0.5">
              <span className="text-sm text-muted-foreground">
                Meeting Notes
              </span>
            </div>

            {/* Fireflies */}
            {renderOAuthProvider('fireflies-ai', 'Fireflies', <FirefliesIcon className="size-5" />, 'AI meeting transcripts')}
          </>
        )}

        {/* Team Communication Section */}
        <>
          <div className="px-3 pt-3 pb-0.5">
            <span className="text-sm text-muted-foreground">
              Team Communication
            </span>
          </div>
          <div className="rounded-md px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <SlackIcon className="size-5 shrink-0" />
                <div className="flex flex-col min-w-0">
                  <span className="text-base font-medium truncate">Slack</span>
                  {c.slackLoading ? (
                    <span className="text-sm text-muted-foreground">Checking...</span>
                  ) : c.slackEnabled && c.slackWorkspaces.length > 0 ? (
                    <span className="text-sm text-success truncate">
                      {c.slackWorkspaces.map(workspace => workspace.name).join(', ')}
                    </span>
                  ) : (
                    <span className="text-sm text-muted-foreground truncate">Send messages and view channels</span>
                  )}
                </div>
              </div>
              <div className="shrink-0">
                {c.slackLoading || c.slackDiscovering ? (
                  <Spinner size="md" className="text-muted-foreground" />
                ) : c.slackEnabled ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={c.handleSlackDisable}
                  >
                    Disable
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={c.handleSlackEnable}
                  >
                    Enable
                  </Button>
                )}
              </div>
            </div>
            {c.slackPickerOpen && (
              <div className="mt-2 ml-10 space-y-2">
                {c.slackNeedsAuth ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      {c.slackDiscoverError ?? 'Connect your signed-in Slack desktop app to continue.'}
                    </p>
                    <div className="flex flex-wrap items-center gap-2.5 text-sm">
                      <Button
                        size="sm"
                        onClick={c.handleSlackImportDesktop}
                        disabled={c.slackAuthImporting}
                      >
                        {c.slackAuthImporting ? <Spinner size="xs" /> : "Connect Slack"}
                      </Button>
                      {isWindows && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={c.handleSlackQuitAndImport}
                          disabled={c.slackAuthImporting}
                          tooltip="Closes Slack so its data unlocks, then connects"
                        >
                          Quit Slack &amp; connect
                        </Button>
                      )}
                      <TextButton
                        type="button"
                        onClick={() => c.setSlackCurlOpen(!c.slackCurlOpen)}
                      >
                        Paste from browser instead
                      </TextButton>
                    </div>
                    {c.slackCurlOpen && (
                      <div className="space-y-1.5">
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          In a browser signed in to Slack, open DevTools → Network, click any
                          request to <code>app.slack.com</code>, right-click → Copy → Copy as cURL,
                          then paste it below.
                        </p>
                        <Textarea
                          value={c.slackCurlValue}
                          onChange={(event) => c.setSlackCurlValue(event.target.value)}
                          placeholder="curl 'https://your-team.slack.com/api/...' -H 'Cookie: d=xoxd-...' ..."
                          size="sm"
                          className="min-h-20 font-mono"
                          disabled={c.slackCurlSubmitting}
                        />
                        <Button
                          size="sm"
                          onClick={c.handleSlackParseCurl}
                          disabled={c.slackCurlSubmitting || c.slackCurlValue.trim().length === 0}
                        >
                          {c.slackCurlSubmitting ? <Spinner size="xs" /> : "Connect with cURL"}
                        </Button>
                      </div>
                    )}
                  </>
                ) : c.slackDiscoverError ? (
                  <p className="text-sm text-muted-foreground">{c.slackDiscoverError}</p>
                ) : (
                  <>
                    {c.slackAvailableWorkspaces.map(workspace => (
                      <label key={workspace.url} className="flex items-center gap-2 text-base cursor-pointer">
                        <Checkbox
                          checked={c.slackSelectedUrls.has(workspace.url)}
                          onChange={(event) => {
                            c.setSlackSelectedUrls(prev => {
                              const next = new Set(prev)
                              if (event.target.checked) next.add(workspace.url)
                              else next.delete(workspace.url)
                              return next
                            })
                          }}
                        />
                        <span className="truncate">{workspace.name}</span>
                      </label>
                    ))}
                    <Button
                      size="sm"
                      onClick={c.handleSlackSaveWorkspaces}
                      disabled={c.slackSelectedUrls.size === 0 || c.slackLoading}
                    >
                      Save
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        </>

        {/* Knowledge Sources Section */}
        <div className="px-3 pt-3 pb-0.5">
          <span className="text-sm text-muted-foreground">
            Knowledge Sources
          </span>
        </div>
        <SpacesKnowledgeRow dialogOpen={dialogOpen} />
        {c.slackEnabled && (
          <>
            <div className="rounded-md px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <SlackIcon className="size-5 shrink-0" />
                  <div className="flex flex-col min-w-0">
                    <span className="text-base font-medium truncate">Slack to knowledge</span>
                    <span className="text-sm text-muted-foreground truncate">
                      Sync selected channels into the knowledge graph
                    </span>
                  </div>
                </div>
                <Switch aria-label="Slack to knowledge"
                  checked={c.slackKnowledgeEnabled}
                  onCheckedChange={c.setSlackKnowledgeEnabled}
                  disabled={c.slackKnowledgeSaving}
                />
              </div>
              <div className="mt-2 space-y-2">
                <Textarea
                  value={c.slackKnowledgeChannels}
                  onChange={(event) => c.setSlackKnowledgeChannels(event.target.value)}
                  placeholder={c.slackWorkspaces.length > 1 ? "https://team.slack.com #engineering" : "#engineering"}
                  size="sm"
                  className="min-h-20"
                  disabled={!c.slackKnowledgeEnabled || c.slackKnowledgeSaving}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">
                    One channel per line. Use channel names or IDs.
                  </span>
                  {(c.slackKnowledgeDirty || c.slackKnowledgeSaving) && (
                    <Button
                      size="sm"
                      onClick={c.handleSlackKnowledgeSave}
                      disabled={c.slackKnowledgeSaving || (c.slackKnowledgeEnabled && c.slackKnowledgeChannels.trim().length === 0)}
                    >
                      {c.slackKnowledgeSaving ? <Spinner size="xs" /> : "Save"}
                    </Button>
                  )}
                </div>
                {c.slackKnowledgeEnabled && c.slackSyncStatuses.filter(s => s.enabled).map(status => (
                  <div key={status.id} className="flex items-center gap-1.5 text-sm">
                    {status.lastStatus === 'error' ? (
                      <span className="text-warning truncate">
                        Sync failing — {actionableSlackError(status.lastError?.kind, status.lastError?.message)}
                      </span>
                    ) : status.lastSyncAt ? (
                      <span className="text-muted-foreground">Last synced {relativeTime(status.lastSyncAt)}</span>
                    ) : (
                      <span className="text-muted-foreground">Not synced yet — first sync runs shortly</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  )
}
