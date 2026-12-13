import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "@/components/kit/toast"
import * as analytics from "@/lib/analytics"
import { ArrowLeft, CheckCircle2, Plus, RefreshCw } from "lucide-react"
import { Button, Pressable } from "@/components/kit/button"
import { Card } from "@/components/kit/card"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/kit/dialog"
import { Input } from "@/components/kit/input"
import { Switch } from "@/components/kit/switch"
import { cn } from "@/lib/utils"
import { providerDisplayNames, type ModelRef } from "@/components/model-selector"
import { selectInitialModel, selectInitialTaskModels } from "@x/shared/dist/initial-selection.js"
import { normalizeModelRecommendation, type ModelRecommendations } from "@x/shared/dist/rowboat-account.js"
import { useModels } from "@/hooks/use-models"
import { useRowboatConfig } from "@/hooks/use-rowboat-config"
import { useChatGPT } from "@/hooks/useChatGPT"
import { useAntigravity } from "@/hooks/useAntigravity"
import {
  AnthropicIcon,
  GenericApiIcon,
  GoogleIcon,
  OllamaIcon,
  OpenAIIcon,
  OpenRouterIcon,
  VercelIcon,
} from "@/components/onboarding/provider-icons"
import { Spinner } from '@/components/kit/page'
import { SettingsRow } from '@/components/kit/settings'

// Provider lifecycle: connected-provider cards (status + model counts), the
// add-provider flow, per-provider manage (replace key / endpoint / refresh
// models / used-by), and disconnect with its consequences spelled out.
// Providers manage CREDENTIALS only — model choices live in
// ModelSelectionSection above this section.

type ByokFlavor = "openai" | "anthropic" | "google" | "openrouter" | "aigateway" | "ollama" | "openai-compatible"

interface ProviderMeta {
  id: string
  flavor: string
  baseURL?: string
  hasApiKey: boolean
}

interface Selections {
  assistantModel: ModelRef | null
  taskModels: Record<string, ModelRef | null>
}

const TASK_LABELS: Record<string, string> = {
  backgroundTask: "Background agents",
  subagent: "Subagents",
  knowledgeGraph: "Knowledge graph",
  meetingNotes: "Meeting notes",
  liveNoteAgent: "Live notes",
  autoPermissionDecision: "Permission checks",
  chatTitle: "Chat titles",
}

const BYOK_CATALOG: Array<{ flavor: ByokFlavor; name: string; tagline: string; icon: React.ElementType; needsKey: boolean; needsEndpoint: boolean; optionalKey?: boolean; manualModel?: boolean }> = [
  { flavor: "openai", name: "OpenAI", tagline: "GPT models", icon: OpenAIIcon, needsKey: true, needsEndpoint: false },
  { flavor: "anthropic", name: "Anthropic", tagline: "Claude models", icon: AnthropicIcon, needsKey: true, needsEndpoint: false },
  { flavor: "google", name: "Gemini", tagline: "Google AI Studio", icon: GoogleIcon, needsKey: true, needsEndpoint: false },
  { flavor: "ollama", name: "Ollama", tagline: "Run models locally", icon: OllamaIcon, needsKey: false, needsEndpoint: true },
  { flavor: "openrouter", name: "OpenRouter", tagline: "One key, many models", icon: OpenRouterIcon, needsKey: true, needsEndpoint: false },
  { flavor: "aigateway", name: "AI Gateway (Vercel)", tagline: "Vercel's AI Gateway", icon: VercelIcon, needsKey: true, needsEndpoint: false },
  { flavor: "openai-compatible", name: "OpenAI-Compatible", tagline: "Custom OpenAI-compatible endpoint", icon: GenericApiIcon, needsKey: true, optionalKey: true, needsEndpoint: true, manualModel: true },
]

const DEFAULT_BASE_URLS: Partial<Record<ByokFlavor, string>> = {
  ollama: "http://localhost:11434",
  "openai-compatible": "http://localhost:1234/v1",
  aigateway: "https://ai-gateway.vercel.sh/v1",
}

function flavorMeta(flavor: string) {
  return BYOK_CATALOG.find((c) => c.flavor === flavor)
}

export function ProvidersSection({ dialogOpen, variant = "settings" }: {
  dialogOpen: boolean
  /**
   * "onboarding" renders the same connected-provider list + add flow but
   * without the settings-only chrome (Manage buttons, defer toggle) — the
   * onboarding step supplies its own framing and navigation.
   */
  variant?: "settings" | "onboarding"
}) {
  const { groups, isRowboatConnected, refresh } = useModels()
  const chatgpt = useChatGPT()
  const antigravity = useAntigravity()
  const modelRecommendations = useRowboatConfig()?.modelRecommendations

  const [providersMeta, setProvidersMeta] = useState<ProviderMeta[]>([])
  const [selections, setSelections] = useState<Selections>({ assistantModel: null, taskModels: {} })
  const [deferBackgroundTasks, setDeferBackgroundTasks] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [manageId, setManageId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const cfg = await window.ipc.invoke("models:getConfig", null)
      setProvidersMeta(cfg.providers)
      setSelections({ assistantModel: cfg.assistantModel, taskModels: cfg.taskModels })
      setDeferBackgroundTasks(cfg.deferBackgroundTasks)
    } catch { /* fresh install */ }
  }, [])

  useEffect(() => {
    if (dialogOpen) void load()
  }, [dialogOpen, load])
  useEffect(() => {
    const handler = () => void load()
    window.addEventListener("models-config-changed", handler)
    // Main-side config writes (Rowboat sign-in seeding the assistant,
    // sign-out clearing selections, ChatGPT state) announce themselves on
    // the auth broadcasts, not the window event — reload on those too.
    const cleanups = [
      window.ipc.on("oauth:didConnect", handler),
      window.ipc.on("chatgpt:statusChanged", handler),
      window.ipc.on("antigravity:statusChanged", handler),
    ]
    return () => {
      window.removeEventListener("models-config-changed", handler)
      for (const cleanup of cleanups) cleanup()
    }
  }, [load])

  // One card per connected provider, in catalog order (assistant's first).
  const cards = useMemo(() => {
    return groups.map((g) => {
      const meta = providersMeta.find((p) => p.id === g.id)
      return {
        id: g.id,
        flavor: g.flavor,
        name: providerDisplayNames[g.flavor] || g.flavor,
        status: g.status,
        error: g.error,
        modelCount: g.models.length,
        meta,
      }
    })
  }, [groups, providersMeta])

  const usedBy = useCallback((providerId: string): Array<{ label: string; model: string }> => {
    const rows: Array<{ label: string; model: string }> = []
    if (selections.assistantModel?.provider === providerId) {
      rows.push({ label: "Assistant model", model: selections.assistantModel.model })
    }
    for (const [key, ref] of Object.entries(selections.taskModels)) {
      if (ref?.provider === providerId) {
        rows.push({ label: TASK_LABELS[key] ?? key, model: ref.model })
      }
    }
    return rows
  }, [selections])

  const handleDeferToggle = useCallback(async (value: boolean) => {
    setDeferBackgroundTasks(value)
    try {
      await window.ipc.invoke("models:updateConfig", { deferBackgroundTasks: value })
      window.dispatchEvent(new Event("models-config-changed"))
    } catch {
      toast.error("Failed to save setting")
    }
  }, [])

  const manageCard = manageId ? cards.find((c) => c.id === manageId) ?? null : null

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {cards.length === 0 && (
          // Exception (kit/card): the empty list's dashed placeholder, where the providers will be.
          <div className="rounded-md border border-dashed px-4 py-6 text-center text-base text-muted-foreground">
            Connect Rowboat, use your own API key, or choose a local provider to start using the Assistant.
          </div>
        )}
        {cards.map((c) => (
          <Card key={c.id} size="sm" className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-medium">{c.name}</span>
              </div>
              <div className="flex items-center gap-1.5 text-sm text-muted-foreground mt-0.5">
                <span
                  className={cn(
                    "size-2 rounded-full shrink-0",
                    c.status === "ok" ? "bg-success" : "bg-destructive",
                  )}
                />
                {c.status === "ok"
                  ? `Connected · ${c.modelCount} model${c.modelCount === 1 ? "" : "s"} available`
                  : (c.error || "Could not load models")}
              </div>
            </div>
            {c.status === "error" && (
              <Button variant="ghost" size="sm" onClick={() => refresh(c.id)}>
                Retry
              </Button>
            )}
            {variant === "settings" && (
              <Button variant="outline" size="sm" onClick={() => setManageId(c.id)}>
                Manage
              </Button>
            )}
          </Card>
        ))}
      </div>

      <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
        <Plus className="size-4 mr-1" />
        Add provider
      </Button>

      {/* Defer background tasks while chatting */}
      {variant === "settings" && (
        <SettingsRow label="Defer background tasks while chatting"
          description="Background agents wait until no chat is running. Recommended for local models."
          control={<Switch aria-label="Defer background tasks while chatting" checked={deferBackgroundTasks} onCheckedChange={handleDeferToggle} />} />
      )}

      <AddProviderDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        connectedIds={cards.map((c) => c.id)}
        isRowboatConnected={isRowboatConnected}
        chatgptSignedIn={chatgpt.status.signedIn}
        onChatGPTSignIn={chatgpt.signIn}
        antigravitySignedIn={antigravity.status.signedIn}
        onAntigravitySignIn={antigravity.signIn}
        hadAssistant={selections.assistantModel !== null}
        modelRecommendations={modelRecommendations}
        analyticsSource={variant === "onboarding" ? "onboarding" : "connect"}
      />

      {manageCard && (
        <ManageProviderDialog
          card={manageCard}
          usedBy={usedBy(manageCard.id)}
          onClose={() => setManageId(null)}
          onRefreshModels={async () => { await refresh(manageCard.id) }}
        />
      )}
    </div>
  )
}

// ---------- Add provider ----------

type AddStep =
  | { kind: "choose" }
  | { kind: "creds"; flavor: ByokFlavor }
  | { kind: "authwait"; which: "rowboat" | "chatgpt" | "antigravity" }
  | { kind: "loading"; flavor: ByokFlavor }
  | { kind: "result"; name: string; first: boolean; pickedModel: string | null; modelCount: number | null }
  | { kind: "error"; flavor: ByokFlavor; message: string }

function AddProviderDialog({ open, onOpenChange, connectedIds, isRowboatConnected, chatgptSignedIn, onChatGPTSignIn, antigravitySignedIn, onAntigravitySignIn, hadAssistant, modelRecommendations, analyticsSource }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connectedIds: string[]
  isRowboatConnected: boolean
  chatgptSignedIn: boolean
  onChatGPTSignIn: () => Promise<unknown> | void
  antigravitySignedIn: boolean
  onAntigravitySignIn: () => Promise<unknown> | void
  hadAssistant: boolean
  modelRecommendations: ModelRecommendations | undefined
  analyticsSource: 'connect' | 'onboarding'
}) {
  const [step, setStep] = useState<AddStep>({ kind: "choose" })
  const [apiKey, setApiKey] = useState("")
  const [baseURL, setBaseURL] = useState("")
  const [manualModel, setManualModel] = useState("")

  useEffect(() => {
    if (open) {
      setStep({ kind: "choose" })
      setApiKey("")
      setBaseURL("")
      setManualModel("")
    }
  }, [open])

  // Rowboat / ChatGPT sign-in completes out-of-band (browser); the shared
  // store refreshes on the auth broadcasts, so the provider appearing in
  // connectedIds is the completion signal.
  useEffect(() => {
    if (step.kind !== "authwait") return
    const id = step.which === "rowboat" ? "rowboat" : step.which === "antigravity" ? "antigravity" : "codex"
    if (connectedIds.includes(id)) {
      setStep({
        kind: "result",
        name: providerDisplayNames[id] || id,
        // Both sign-ins seed the assistant when none was set (main-side
        // initial selection) — first-provider copy applies to either.
        first: !hadAssistant,
        pickedModel: null,
        modelCount: null,
      })
    }
  }, [step, connectedIds, hadAssistant])

  const chooseEntries = useMemo(() => {
    const entries: Array<{ id: string; name: string; tagline: string; icon: React.ElementType | null; onChoose: () => void }> = []
    if (!isRowboatConnected) {
      entries.push({
        id: "rowboat",
        name: "Rowboat",
        tagline: "Included with your plan",
        icon: null,
        onChoose: () => {
          setStep({ kind: "authwait", which: "rowboat" })
          void window.ipc.invoke("oauth:connect", { provider: "rowboat" }).catch(() => {
            setStep({ kind: "choose" })
            toast.error("Sign-in failed to start")
          })
        },
      })
    }
    if (!chatgptSignedIn) {
      entries.push({
        id: "codex",
        name: "ChatGPT",
        tagline: "Use your Plus/Pro subscription",
        icon: OpenAIIcon,
        onChoose: () => {
          setStep({ kind: "authwait", which: "chatgpt" })
          void Promise.resolve(onChatGPTSignIn()).catch(() => {
            setStep({ kind: "choose" })
            toast.error("Sign-in failed to start")
          })
        },
      })
    }
    if (!antigravitySignedIn) {
      entries.push({
        id: "antigravity",
        name: "Antigravity",
        tagline: "Use your Google account",
        icon: null,
        onChoose: () => {
          setStep({ kind: "authwait", which: "antigravity" })
          void Promise.resolve(onAntigravitySignIn()).catch(() => {
            setStep({ kind: "choose" })
            toast.error("Sign-in failed to start")
          })
        },
      })
    }
    for (const c of BYOK_CATALOG) {
      if (connectedIds.includes(c.flavor)) continue
      entries.push({
        id: c.flavor,
        name: c.name,
        tagline: c.tagline,
        icon: c.icon,
        onChoose: () => {
          setApiKey("")
          setBaseURL(DEFAULT_BASE_URLS[c.flavor] ?? "")
          setManualModel("")
          setStep({ kind: "creds", flavor: c.flavor })
        },
      })
    }
    return entries
  }, [isRowboatConnected, chatgptSignedIn, antigravitySignedIn, connectedIds, onChatGPTSignIn, onAntigravitySignIn])

  const connect = useCallback(async (flavor: ByokFlavor) => {
    const meta = flavorMeta(flavor)
    if (!meta) return
    const key = apiKey.trim()
    const url = baseURL.trim()
    if (meta.needsKey && !meta.optionalKey && !key) {
      toast.error("Enter an API key")
      return
    }
    if (meta.needsEndpoint && !url) {
      toast.error("Enter the endpoint URL")
      return
    }
    setStep({ kind: "loading", flavor })
    const providerEntry = {
      flavor,
      apiKey: key || undefined,
      baseURL: url || undefined,
    }
    try {
      const listRes = await window.ipc.invoke("models:listForProvider", { provider: providerEntry })
      const list = listRes.success ? listRes.models ?? [] : []
      const typed = manualModel.trim()
      // A hand-typed id is a bare choice (effort Auto); the recommendation
      // path may carry a recommended effort alongside the model.
      const choice = typed ? { model: typed } : selectInitialModel(flavor, list, modelRecommendations)
      const model = choice?.model ?? ""
      if (!listRes.success && !model) {
        setStep({ kind: "error", flavor, message: listRes.error || "Could not load the provider's model list." })
        return
      }
      if (!model) {
        setStep({ kind: "error", flavor, message: "The provider reported no models. Enter a model id manually and retry." })
        return
      }
      const testRes = await window.ipc.invoke("models:test", { provider: providerEntry, model })
      if (!testRes.success) {
        setStep({ kind: "error", flavor, message: testRes.error || "Connection test failed" })
        return
      }
      await window.ipc.invoke("models:setProvider", { id: flavor, provider: providerEntry })
      // Initial selection only — a saved assistant is never replaced. The
      // prop can be stale (a Rowboat sign-in moments ago seeds the
      // assistant MAIN-side), so re-read the authoritative config at the
      // moment of decision instead of trusting render-time state.
      const cfgNow = await window.ipc.invoke("models:getConfig", null).catch(() => null)
      const hasAssistantNow = cfgNow ? cfgNow.assistantModel !== null : hadAssistant
      if (!hasAssistantNow) {
        // Task recommendations ride along the seeding moment as visible
        // overrides (validated against the live list; only differences).
        const taskModels = selectInitialTaskModels(flavor, flavor, list, modelRecommendations, choice ?? { model })
        await window.ipc.invoke("models:updateConfig", {
          assistantModel: {
            provider: flavor,
            model,
            ...(choice?.effort ? { effort: choice.effort } : {}),
          },
          ...(Object.keys(taskModels).length > 0 ? { taskModels } : {}),
        })
        analytics.llmInitialModelSelected({
          flavor,
          model,
          recommended: model === normalizeModelRecommendation(modelRecommendations, flavor)?.assistantModel.model,
          taskOverridesSeeded: Object.keys(taskModels).length,
          source: analyticsSource,
        })
        // The user has now been offered this version of the recommendation:
        // the update prompt waits for the next one. Awaited BEFORE the
        // config-changed event so a re-check can't race ahead of the marker.
        await window.ipc.invoke("models:markRecommendationSeen", { flavor }).catch(() => { /* Best effort: the recommendation may show once more */ })
      }
      for (const warning of testRes.warnings ?? []) {
        toast.warning(warning, { duration: 12000 })
      }
      window.dispatchEvent(new Event("models-config-changed"))
      setStep({
        kind: "result",
        name: meta.name,
        first: !hasAssistantNow,
        pickedModel: !hasAssistantNow ? model : null,
        modelCount: list.length > 0 ? list.length : null,
      })
    } catch {
      setStep({ kind: "error", flavor, message: "Connection failed" })
    }
  }, [apiKey, baseURL, manualModel, modelRecommendations, hadAssistant])

  const credsMeta = step.kind === "creds" || step.kind === "error" ? flavorMeta(step.flavor) : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {step.kind === "creds" && credsMeta ? `Connect ${credsMeta.name}` : "Add provider"}
          </DialogTitle>
        </DialogHeader>

        {step.kind === "choose" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Connect Rowboat, add your own API key, or run models locally. Each provider&apos;s models appear alongside the others in every picker.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {chooseEntries.map((e) => (
                // Exception (kit/button): a card in a two-column picker grid, its border is the card's design.
                <Pressable
                  key={e.id}
                  type="button"
                  onClick={e.onChoose}
                  className="rounded-md border px-3 py-2.5 text-left transition-colors hover:bg-accent"
                >
                  <div className="flex items-center gap-2">
                    {e.icon && <e.icon className="size-4 shrink-0" />}
                    <span className="text-base font-medium">{e.name}</span>
                  </div>
                  <div className="text-sm text-muted-foreground mt-0.5">{e.tagline}</div>
                </Pressable>
              ))}
            </div>
          </div>
        )}

        {step.kind === "creds" && credsMeta && (
          <div className="space-y-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setStep({ kind: "choose" })}
            >
              <ArrowLeft />
              All providers
            </Button>
            {credsMeta.needsKey && (
              <div className="space-y-1.5">
                <span className="text-sm text-muted-foreground">
                  API key{credsMeta.optionalKey ? " (optional)" : ""}
                </span>
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Paste your API key"
                />
              </div>
            )}
            {credsMeta.needsEndpoint && (
              <div className="space-y-1.5">
                <span className="text-sm text-muted-foreground">Endpoint URL</span>
                <Input
                  value={baseURL}
                  onChange={(e) => setBaseURL(e.target.value)}
                  placeholder={DEFAULT_BASE_URLS[credsMeta.flavor] ?? "https://api.example.com/v1"}
                />
              </div>
            )}
            {credsMeta.manualModel && (
              <div className="space-y-1.5">
                <span className="text-sm text-muted-foreground">Model id (optional)</span>
                <Input
                  value={manualModel}
                  onChange={(e) => setManualModel(e.target.value)}
                  placeholder="Leave empty to auto-select"
                />
              </div>
            )}
            <Button className="w-full" onClick={() => void connect(credsMeta.flavor)}>
              Connect
            </Button>
          </div>
        )}

        {step.kind === "authwait" && (
          // Exception (kit/page): a step of adding a provider, waiting on the browser, with its own headline and Cancel.
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <Spinner size="xl" className="text-muted-foreground" />
            <div className="text-base font-medium">Complete sign-in in your browser…</div>
            <Button variant="outline" size="sm" onClick={() => setStep({ kind: "choose" })}>
              Cancel
            </Button>
          </div>
        )}

        {step.kind === "loading" && (
          // Exception (kit/page): a step of adding a provider, with its own headline and what it is doing.
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <Spinner size="xl" className="text-muted-foreground" />
            <div className="text-base font-medium">Loading available models…</div>
            <div className="text-sm text-muted-foreground">Validating the connection and fetching the model list.</div>
          </div>
        )}

        {step.kind === "result" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-base font-medium text-success">
              <CheckCircle2 className="size-4" />
              {step.name} connected
            </div>
            {step.first && step.pickedModel && (
              <p className="text-sm text-muted-foreground">
                We selected <span className="font-medium text-foreground">{step.pickedModel}</span> as your Assistant model to get you started. You can change it any time above.
              </p>
            )}
            {step.first && !step.pickedModel && (
              <p className="text-sm text-muted-foreground">Your Assistant model has been set. You can change it any time above.</p>
            )}
            {!step.first && (
              <p className="text-sm text-muted-foreground">
                {step.modelCount ? `${step.modelCount} models are now available. ` : ""}Your Assistant model is unchanged — pick a model from {step.name} for any task whenever you like.
              </p>
            )}
            <div className="flex justify-end">
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          </div>
        )}

        {step.kind === "error" && credsMeta && (
          <div className="space-y-3">
            <div className="text-base font-medium text-destructive">Couldn&apos;t connect</div>
            <p className="text-sm text-muted-foreground break-words">{step.message}</p>
            {credsMeta.manualModel && (
              <div className="space-y-1.5">
                <span className="text-sm text-muted-foreground">Model id</span>
                <Input
                  value={manualModel}
                  onChange={(e) => setManualModel(e.target.value)}
                  placeholder="Enter a model id to connect anyway"
                />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setStep({ kind: "creds", flavor: step.flavor })}>
                Review connection
              </Button>
              <Button onClick={() => void connect(step.flavor)}>Retry</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ---------- Manage provider ----------

function ManageProviderDialog({ card, usedBy, onClose, onRefreshModels }: {
  card: { id: string; flavor: string; name: string; status: "ok" | "error"; error?: string; modelCount: number; meta?: ProviderMeta }
  usedBy: Array<{ label: string; model: string }>
  onClose: () => void
  onRefreshModels: () => Promise<void>
}) {
  const isAuthDerived = card.flavor === "rowboat" || card.flavor === "codex" || card.flavor === "antigravity"
  const meta = flavorMeta(card.flavor)
  const chatgpt = useChatGPT()
  const antigravity = useAntigravity()
  const [replacingKey, setReplacingKey] = useState(false)
  const [newKey, setNewKey] = useState("")
  const [endpoint, setEndpoint] = useState(card.meta?.baseURL ?? "")
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const handleRefreshModels = useCallback(async () => {
    setRefreshing(true)
    try {
      await onRefreshModels()
      toast.success("Models refreshed")
    } finally {
      setRefreshing(false)
    }
  }, [onRefreshModels])

  const saveCredentials = useCallback(async (updates: { apiKey?: string; baseURL?: string }) => {
    try {
      await window.ipc.invoke("models:setProvider", {
        id: card.id,
        provider: {
          flavor: card.flavor as ByokFlavor,
          ...(updates.apiKey !== undefined ? { apiKey: updates.apiKey } : {}),
          ...(updates.baseURL !== undefined ? { baseURL: updates.baseURL } : {}),
        },
      })
      window.dispatchEvent(new Event("models-config-changed"))
      toast.success("Provider updated")
      setReplacingKey(false)
      setNewKey("")
    } catch {
      toast.error("Failed to update provider")
    }
  }, [card.id, card.flavor])

  const disconnect = useCallback(async () => {
    try {
      if (card.flavor === "rowboat") {
        await window.ipc.invoke("oauth:disconnect", { provider: "rowboat" })
      } else if (card.flavor === "codex") {
        await chatgpt.signOut()
      } else if (card.flavor === "antigravity") {
        await antigravity.signOut()
      } else {
        await window.ipc.invoke("models:removeProvider", { id: card.id })
      }
      window.dispatchEvent(new Event("models-config-changed"))
      toast.success(`${card.name} disconnected`)
      onClose()
    } catch {
      toast.error("Failed to disconnect")
    }
  }, [card, chatgpt, antigravity, onClose])

  const assistantAffected = usedBy.some((u) => u.label === "Assistant model")

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{card.name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <span className={cn("size-2 rounded-full shrink-0", card.status === "ok" ? "bg-success" : "bg-destructive")} />
            {card.status === "ok"
              ? `Connected · ${card.modelCount} model${card.modelCount === 1 ? "" : "s"} available`
              : (card.error || "Could not load models")}
          </div>

          {!isAuthDerived && meta?.needsKey && (
            <div className="space-y-1.5">
              <span className="text-sm text-muted-foreground">API key</span>
              {replacingKey ? (
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={newKey}
                    onChange={(e) => setNewKey(e.target.value)}
                    placeholder="Paste the new API key"
                  />
                  <Button size="sm" disabled={!newKey.trim()} onClick={() => void saveCredentials({ apiKey: newKey.trim() })}>
                    Save
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Input readOnly value={card.meta?.hasApiKey ? "••••••••••••••••" : "No key saved"} className="font-mono" />
                  <Button variant="outline" size="sm" onClick={() => setReplacingKey(true)}>
                    Replace
                  </Button>
                </div>
              )}
            </div>
          )}

          {!isAuthDerived && meta?.needsEndpoint && (
            <div className="space-y-1.5">
              <span className="text-sm text-muted-foreground">Endpoint URL</span>
              <div className="flex gap-2">
                <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!endpoint.trim() || endpoint.trim() === (card.meta?.baseURL ?? "")}
                  onClick={() => void saveCredentials({ baseURL: endpoint.trim() })}
                >
                  Save
                </Button>
              </div>
            </div>
          )}

          <Card size="sm" className="flex items-center justify-between gap-3">
            <div className="text-sm text-muted-foreground">Refresh to pull the latest models from {card.name}.</div>
            <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void handleRefreshModels()}>
              <RefreshCw className={cn("size-3.5 mr-1", refreshing && "animate-spin")} />
              {refreshing ? "Refreshing…" : "Refresh models"}
            </Button>
          </Card>

          <div className="space-y-1.5">
            <span className="text-sm text-muted-foreground">Used by</span>
            {usedBy.length === 0 ? (
              <div className="text-sm text-muted-foreground">No model selections currently use this provider.</div>
            ) : (
              <div className="space-y-1">
                {usedBy.map((u) => (
                  <div key={u.label} className="flex items-center justify-between text-sm">
                    <span className="font-medium">{u.label}</span>
                    <span className="text-muted-foreground truncate ml-3">{u.model}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border-t pt-3">
            {!confirmDisconnect ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-muted-foreground">
                  {card.flavor === "rowboat"
                    ? "Sign out of your Rowboat account."
                    : `Remove ${card.name} and its models from Rowboat.`}
                </span>
                <Button variant="destructive-ghost" size="sm" onClick={() => setConfirmDisconnect(true)}>
                  Disconnect
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="text-base font-medium">Disconnect {card.name}?</div>
                <p className="text-sm text-muted-foreground">
                  {usedBy.length > 0
                    ? `${usedBy.length} model selection${usedBy.length === 1 ? "" : "s"} use${usedBy.length === 1 ? "s" : ""} this provider. Task overrides will reset to the Assistant model${assistantAffected ? ", and you'll need to pick a new Assistant model" : ""}.`
                    : "Its models will no longer be available in Rowboat."}
                </p>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setConfirmDisconnect(false)}>
                    Cancel
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => void disconnect()}>
                    Disconnect
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
