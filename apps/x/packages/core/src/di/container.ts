import { projectSessionComposition } from '../code-mode/sessions/composition.js';
import { markWorkspaceStarted } from '../code-mode/sessions/workspace-started.js';
import path from "node:path";
import { asClass, asFunction, asValue, createContainer, InjectionMode } from "awilix";
import { WorkDir } from "../config/config.js";
import { FSModelConfigRepo, IModelConfigRepo } from "../models/repo.js";
import { FSMcpConfigRepo, IMcpConfigRepo } from "../mcp/repo.js";
import { FSAgentsRepo, IAgentsRepo } from "../runtime/assembly/repo.js";
import { FSRunsRepo, IRunsRepo } from "../runtime/legacy/repo.js";
import { IMonotonicallyIncreasingIdGenerator, IdGen } from "../application/lib/id-gen.js";
import { IMessageQueue, InMemoryMessageQueue } from "../application/lib/message-queue.js";
import { IBus, InMemoryBus } from "../application/lib/bus.js";
import { IRunsLock, InMemoryRunsLock } from "../runtime/legacy/lock.js";
import { IAgentRuntime, AgentRuntime } from "../runtime/legacy/engine.js";
import { FSOAuthRepo, IOAuthRepo } from "../auth/repo.js";
import { FSClientRegistrationRepo, IClientRegistrationRepo } from "../auth/client-repo.js";
import { FSGranolaConfigRepo, IGranolaConfigRepo } from "../knowledge/granola/repo.js";
import { FSCodeModeConfigRepo, ICodeModeConfigRepo } from "../code-mode/repo.js";
import { IAbortRegistry, InMemoryAbortRegistry } from "../runtime/turns/abort-registry.js";
import { FSAgentScheduleRepo, IAgentScheduleRepo } from "../agent-schedule/repo.js";
import { FSAgentScheduleStateRepo, IAgentScheduleStateRepo } from "../agent-schedule/state-repo.js";
import { FSSlackConfigRepo, ISlackConfigRepo } from "../slack/repo.js";
import { FSChannelsConfigRepo, IChannelsConfigRepo } from "../channels/repo.js";
import { CodeModeManager } from "../code-mode/acp/manager.js";
import { CodePermissionRegistry } from "../code-mode/acp/permission-registry.js";
import { CodeRunFeed } from "../code-mode/feed.js";
import { FSCodeProjectsRepo, ICodeProjectsRepo } from "../code-mode/projects/repo.js";
import { FSCodeSessionsRepo, ICodeSessionsRepo } from "../code-mode/sessions/repo.js";
import { CodeSessionService } from "../code-mode/sessions/service.js";
import { CodeSessionStatusTracker } from "../code-mode/sessions/status-tracker.js";
import { HomeThreadsTracker } from "../home/threads.js";
import { getCommandCenterSessionId } from "../home/command-center.js";
import type { IBrowserControlService } from "../application/browser-control/service.js";
import type { INotificationService } from "../application/notification/service.js";
import type { IScreenPointerService } from "../application/screen-pointer/service.js";
import type { ITextInsertService } from "../application/text-insert/service.js";
import { SystemClock, type IClock } from "../runtime/turns/clock.js";
import { FSTurnRepo } from "../runtime/turns/fs-repo.js";
import type { ITurnRepo } from "../runtime/turns/repo.js";
import type { IContextResolver } from "../runtime/turns/context-resolver.js";
import { createContextResolver } from "../runtime/turns/context-elision.js";
import { EmitterTurnLifecycleBus, type ITurnLifecycleBus } from "../runtime/turns/bus.js";
import { TurnEventHub, type ITurnEventBus } from "../runtime/turns/event-hub.js";
import { RealUsageReporter } from "../runtime/turns/bridges/real-usage-reporter.js";
import type { IUsageReporter } from "../runtime/turns/usage-reporter.js";
import { TurnRuntime } from "../runtime/turns/runtime.js";
import type { ITurnRuntime } from "../runtime/turns/api.js";
import type { IAgentResolver } from "../runtime/turns/agent-resolver.js";
import type { IModelRegistry } from "../runtime/turns/model-registry.js";
import type { IToolRegistry } from "../runtime/turns/tool-registry.js";
import type { IPermissionChecker, IPermissionClassifier } from "../runtime/turns/permission.js";
import { RealAgentResolver } from "../runtime/turns/bridges/real-agent-resolver.js";
import { InlineAgentResolver } from "../runtime/turns/bridges/inline-agent-resolver.js";
import { DispatchingAgentResolver } from "../runtime/turns/bridges/agent-resolver-dispatch.js";
import { RealModelRegistry } from "../runtime/turns/bridges/real-model-registry.js";
import { RealToolRegistry } from "../runtime/turns/bridges/real-tool-registry.js";
import { RealPermissionChecker } from "../runtime/turns/bridges/real-permission-checker.js";
import { RealPermissionClassifier } from "../runtime/turns/bridges/real-permission-classifier.js";
import { FSSessionRepo } from "../runtime/sessions/fs-repo.js";
import type { ISessionRepo } from "../runtime/sessions/repo.js";
import { EmitterSessionBus, type ISessionBus } from "../runtime/sessions/bus.js";
import { SessionsImpl } from "../runtime/sessions/sessions.js";
import type { ISessions } from "../runtime/sessions/api.js";
import type { JsonValue } from "@x/shared/dist/turns.js";
import {
    DefaultModelResolver,
    type IDefaultModelResolver,
} from "../models/default-model-resolver.js";
import {
    HeadlessAgentRunner,
    type IHeadlessAgentRunner,
} from "../runtime/assembly/headless.js";

const container = createContainer({
    injectionMode: InjectionMode.PROXY,
    strict: true,
});

container.register({
    idGenerator: asClass<IMonotonicallyIncreasingIdGenerator>(IdGen).singleton(),
    messageQueue: asClass<IMessageQueue>(InMemoryMessageQueue).singleton(),
    bus: asClass<IBus>(InMemoryBus).singleton(),
    runsLock: asClass<IRunsLock>(InMemoryRunsLock).singleton(),
    abortRegistry: asClass<IAbortRegistry>(InMemoryAbortRegistry).singleton(),
    // Lazy: agents/runtime.js participates in an import cycle with this
    // module (and is now also reachable via the turn-runtime bridges), so the
    // class binding may not be initialized yet when this body runs.
    agentRuntime: asFunction<IAgentRuntime>(
        (cradle) =>
            new AgentRuntime(
                cradle as unknown as ConstructorParameters<typeof AgentRuntime>[0],
            ),
    ).singleton(),

    mcpConfigRepo: asClass<IMcpConfigRepo>(FSMcpConfigRepo).singleton(),
    modelConfigRepo: asClass<IModelConfigRepo>(FSModelConfigRepo).singleton(),
    agentsRepo: asClass<IAgentsRepo>(FSAgentsRepo).singleton(),
    runsRepo: asClass<IRunsRepo>(FSRunsRepo).singleton(),
    oauthRepo: asClass<IOAuthRepo>(FSOAuthRepo).singleton(),
    clientRegistrationRepo: asClass<IClientRegistrationRepo>(FSClientRegistrationRepo).singleton(),
    granolaConfigRepo: asClass<IGranolaConfigRepo>(FSGranolaConfigRepo).singleton(),
    codeModeConfigRepo: asClass<ICodeModeConfigRepo>(FSCodeModeConfigRepo).singleton(),
    agentScheduleRepo: asClass<IAgentScheduleRepo>(FSAgentScheduleRepo).singleton(),
    agentScheduleStateRepo: asClass<IAgentScheduleStateRepo>(FSAgentScheduleStateRepo).singleton(),
    slackConfigRepo: asClass<ISlackConfigRepo>(FSSlackConfigRepo).singleton(),
    channelsConfigRepo: asClass<IChannelsConfigRepo>(FSChannelsConfigRepo).singleton(),

    // ACP code-mode engine: the manager holds a live agent connection per chat only
    // around an active turn (torn down after a short idle grace; resumed via
    // session/load); the registry brokers mid-run approvals.
    codeModeManager: asClass(CodeModeManager).singleton(),
    codePermissionRegistry: asClass(CodePermissionRegistry).singleton(),
    // Ephemeral live stream for code_agent_run (renderer side-channel; the
    // durable record is the settle-time code-run-events-batch).
    codeRunFeed: asClass(CodeRunFeed).singleton(),

    // Code section: project registry, session metadata, the session service
    // (meta + workspace lifecycle; the conversation is an ordinary chat
    // session), and the live status tracker.
    codeProjectsRepo: asClass<ICodeProjectsRepo>(FSCodeProjectsRepo).singleton(),
    codeSessionsRepo: asClass<ICodeSessionsRepo>(FSCodeSessionsRepo).singleton(),
    codeSessionService: asClass(CodeSessionService).singleton(),
    codeSessionStatusTracker: asClass(CodeSessionStatusTracker).singleton(),

    // Home's thread registry (the Deck): live per-session status from the
    // turn event spine + composition over sessions/todo/code-session state.
    homeThreadsTracker: asClass(HomeThreadsTracker).singleton(),

    // New turn/session runtime (turn-runtime-design.md / session-design.md).
    // Bridges are constructed via asFunction so their optional test seams
    // don't collide with strict PROXY cradle resolution.
    clock: asClass<IClock>(SystemClock).singleton(),
    turnsRootDir: asValue(path.join(WorkDir, "storage", "turns")),
    sessionsRootDir: asValue(path.join(WorkDir, "storage", "sessions")),
    turnRepo: asClass<ITurnRepo>(FSTurnRepo).singleton(),
    contextResolver: asFunction<IContextResolver>(({ turnRepo }) =>
        createContextResolver({ turnRepo }),
    ).singleton(),
    lifecycleBus: asClass<ITurnLifecycleBus>(EmitterTurnLifecycleBus).singleton(),
    // Process-wide turn event spine: every turn's events, tagged with
    // sessionId and durable file offsets, regardless of who started the turn.
    turnEventBus: asClass<ITurnEventBus>(TurnEventHub).singleton(),
    usageReporter: asFunction<IUsageReporter>(
        () => new RealUsageReporter(),
    ).singleton(),
    agentResolver: asFunction<IAgentResolver>(
        () =>
            new DispatchingAgentResolver(
                new RealAgentResolver(),
                new InlineAgentResolver(),
            ),
    ).singleton(),
    modelRegistry: asFunction<IModelRegistry>(() => new RealModelRegistry()).singleton(),
    toolRegistry: asFunction<IToolRegistry>(() => new RealToolRegistry()).singleton(),
    permissionChecker: asFunction<IPermissionChecker>(() => new RealPermissionChecker()).singleton(),
    permissionClassifier: asFunction<IPermissionClassifier>(() => new RealPermissionClassifier()).singleton(),
    // The default model-call budget is the user's configured global limit
    // (config/turn_limits.json). Imported lazily so the container doesn't
    // statically pull in the fs-backed config; the loop falls back to the
    // built-in default on any load problem.
    defaultMaxModelCalls: asValue(async (): Promise<number> => {
        const { loadTurnLimitsSettings } = await import("../config/turn_limits.js");
        return (await loadTurnLimitsSettings()).maxModelCalls;
    }),
    turnRuntime: asClass<ITurnRuntime>(TurnRuntime).singleton(),
    sessionRepo: asClass<ISessionRepo>(FSSessionRepo).singleton(),
    sessionBus: asClass<ISessionBus>(EmitterSessionBus).singleton(),
    sessions: asClass<ISessions>(SessionsImpl).singleton(),
    // Session-identity composition pins, applied server-side so no surface
    // (voice/quick-ask/composer) has to know what a session IS:
    // - Code sessions pin their coding agent + working directory.
    // - The Command Center session pins the operator frame — directives on
    //   that one conversation are operations on Home (to-dos, dispatch,
    //   status), never "just chat".
    // Null for ordinary chats.
    beforeSessionStart: asFunction(
        ({ codeSessionsRepo }: { codeSessionsRepo: ICodeSessionsRepo }) => async (sessionId: string) => {
            const meta = await codeSessionsRepo.get(sessionId);
            if (meta) await markWorkspaceStarted(meta);
        },
    ).singleton(),
    sessionCompositionPins: asFunction(
        ({ codeSessionsRepo }: { codeSessionsRepo: ICodeSessionsRepo }) =>
            async (sessionId: string): Promise<Record<string, JsonValue> | null> => {
                const pins: Record<string, JsonValue> = {};
                const meta = await codeSessionsRepo.get(sessionId).catch(() => null);
                if (meta) {
                    Object.assign(pins, projectSessionComposition(meta));
                }
                // Hot path (every turn) — the pointer is memory-cached in
                // the module, and the import is static so the edge shows in
                // the module graph.
                const commandCenterId = await getCommandCenterSessionId().catch(() => null);
                if (commandCenterId && commandCenterId === sessionId) {
                    pins.commandCenter = true;
                }
                return Object.keys(pins).length > 0 ? pins : null;
            },
    ).singleton(),
    defaultModelResolver:
        asClass<IDefaultModelResolver>(DefaultModelResolver).singleton(),
    headlessAgentRunner:
        asClass<IHeadlessAgentRunner>(HeadlessAgentRunner).singleton(),
});

export default container;

export function registerBrowserControlService(service: IBrowserControlService): void {
    container.register({
        browserControlService: asValue(service),
    });
}

export function registerNotificationService(service: INotificationService): void {
    container.register({
        notificationService: asValue(service),
    });
}

export function registerScreenPointerService(service: IScreenPointerService): void {
    container.register({
        screenPointerService: asValue(service),
    });
}

export function registerTextInsertService(service: ITextInsertService): void {
    container.register({
        textInsertService: asValue(service),
    });
}
