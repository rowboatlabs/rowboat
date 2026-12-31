import * as os from "os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeRunEvent } from "@x/shared/dist/code-mode.js";
import container from "../../di/container.js";
import { InMemoryAbortRegistry } from "../turns/abort-registry.js";
import { BuiltinTools, coalesceCodeRunEvents } from "./catalog.js";
import type { ToolContext } from "./exec-tool.js";

// A real directory: code_agent_run validates the cwd exists before spawning.
const CWD = os.tmpdir();

function context(signal: AbortSignal, published: unknown[] = []): ToolContext {
    return {
        runId: "turn-1",
        toolCallId: "tool-1",
        signal,
        abortRegistry: new InMemoryAbortRegistry(),
        publish: async (event) => {
            published.push(event);
        },
        codePolicy: "ask",
    };
}

function mockCodeServices(
    runPrompt: (opts: { onEvent: (event: CodeRunEvent) => void }) => Promise<unknown>,
): { feedEvents: unknown[] } {
    const feedEvents: unknown[] = [];
    vi.spyOn(container, "resolve").mockImplementation(((name: string) => {
        if (name === "codeModeManager") return { runPrompt };
        if (name === "codePermissionRegistry") {
            return { cancelRun: vi.fn(), request: vi.fn() };
        }
        if (name === "codeRunFeed") {
            return { broadcast: (event: unknown) => feedEvents.push(event) };
        }
        throw new Error(`Unexpected dependency: ${name}`);
    }) as typeof container.resolve);
    return { feedEvents };
}

describe("code_agent_run", () => {
    afterEach(() => vi.restoreAllMocks());

    it("throws genuine coding-agent failures for the runtime to mark as errors", async () => {
        mockCodeServices(async () => {
            throw new Error("spawn Electron ENOENT");
        });

        await expect(BuiltinTools.code_agent_run.execute(
            { agent: "codex", cwd: CWD, prompt: "Fix it" },
            context(new AbortController().signal),
        )).rejects.toThrow("Coding agent failed: spawn Electron ENOENT");
    });

    it("rejects a working directory that does not exist with a clear error", async () => {
        mockCodeServices(async () => {
            throw new Error("unreachable");
        });

        await expect(BuiltinTools.code_agent_run.execute(
            { agent: "codex", cwd: "/nonexistent-dir-for-test", prompt: "Fix it" },
            context(new AbortController().signal),
        )).rejects.toThrow("working directory does not exist");
    });

    it("returns an ordinary cancellation result when the turn was aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        mockCodeServices(async () => {
            throw new Error("cancelled");
        });

        await expect(BuiltinTools.code_agent_run.execute(
            { agent: "codex", cwd: CWD, prompt: "Fix it" },
            context(controller.signal),
        )).resolves.toMatchObject({ success: false, stopReason: "cancelled" });
    });

    it("broadcasts events on the feed live and publishes ONE coalesced durable batch", async () => {
        const { feedEvents } = mockCodeServices(async ({ onEvent }) => {
            onEvent({ type: "message", role: "agent", text: "hel" });
            onEvent({ type: "message", role: "agent", text: "lo" });
            onEvent({ type: "tool_call", id: "x", title: "write file" });
            return { stopReason: "end_turn", sessionId: "s1" };
        });
        const published: unknown[] = [];

        const result = await BuiltinTools.code_agent_run.execute(
            { agent: "codex", cwd: CWD, prompt: "Fix it" },
            context(new AbortController().signal, published),
        );

        expect(result).toMatchObject({ success: true, summary: "hello" });
        // Live side-channel: every event, verbatim, keyed by the tool call.
        expect(feedEvents).toHaveLength(3);
        expect(feedEvents[0]).toMatchObject({
            toolCallId: "tool-1",
            event: { type: "message", text: "hel" },
        });
        // Durable: per-event publishes for the legacy bus + exactly one batch,
        // with consecutive same-role message chunks coalesced.
        const batches = published.filter(
            (e) => (e as { type?: string }).type === "code-run-events-batch",
        );
        expect(batches).toHaveLength(1);
        expect((batches[0] as { events: CodeRunEvent[] }).events).toEqual([
            { type: "message", role: "agent", text: "hello" },
            { type: "tool_call", id: "x", title: "write file" },
        ]);
    });

    it("publishes the partial batch even when the run fails", async () => {
        mockCodeServices(async ({ onEvent }) => {
            onEvent({ type: "message", role: "agent", text: "started..." });
            throw new Error("engine crashed");
        });
        const published: unknown[] = [];

        await expect(BuiltinTools.code_agent_run.execute(
            { agent: "codex", cwd: CWD, prompt: "Fix it" },
            context(new AbortController().signal, published),
        )).rejects.toThrow("Coding agent failed");
        const batches = published.filter(
            (e) => (e as { type?: string }).type === "code-run-events-batch",
        );
        expect(batches).toHaveLength(1);
    });
});

describe("coalesceCodeRunEvents", () => {
    it("merges consecutive same-role message chunks and keeps everything else in order", () => {
        const events: CodeRunEvent[] = [
            { type: "message", role: "agent", text: "a" },
            { type: "message", role: "agent", text: "b" },
            { type: "tool_call", id: "t1", title: "run" },
            { type: "message", role: "agent", text: "c" },
            { type: "message", role: "user", text: "d" },
            { type: "message", role: "user", text: "e" },
        ];
        expect(coalesceCodeRunEvents(events)).toEqual([
            { type: "message", role: "agent", text: "ab" },
            { type: "tool_call", id: "t1", title: "run" },
            { type: "message", role: "agent", text: "c" },
            { type: "message", role: "user", text: "de" },
        ]);
    });

    it("returns an empty list unchanged", () => {
        expect(coalesceCodeRunEvents([])).toEqual([]);
    });
});


// THE golden test for the tool-catalog split: catalog key order is the
// order tools are declared to the model, i.e. provider-payload bytes inside
// the cached prompt prefix. The split into domain modules must reproduce
// the historical order verbatim — do not alphabetize, do not regroup.
// (spawn-agent registers dynamically after the literal, hence last.)
// An intentional addition belongs at the position its domain dictates and
// updates this list in the same commit.
const HISTORICAL_KEY_ORDER = [
    "loadSkill",
    "file-getRoot",
    "file-exists",
    "file-stat",
    "file-list",
    "file-readText",
    "file-writeText",
    "file-editText",
    "file-mkdir",
    "file-rename",
    "file-copy",
    "file-remove",
    "file-glob",
    "file-grep",
    "parseFile",
    "LLMParse",
    "analyzeAgent",
    "addMcpServer",
    "listMcpServers",
    "listMcpTools",
    "executeMcpTool",
    "executeCommand",
    "code_agent_run",
    "load-browser-skill",
    "browser-control",
    "app-navigation",
    "web-search",
    "save-to-memory",
    "composio-list-toolkits",
    "composio-search-tools",
    "composio-execute-tool",
    "composio-connect-toolkit",
    "app-read-data",
    "app-set-data",
    "list-models",
    "fetch-url",
    "run-live-note-agent",
    "create-background-task",
    "patch-background-task",
    "run-background-task-agent",
    "launch-code-task",
    "notify-user",
    "todo-add",
    "todo-propose",
    "todo-report",
    "deck-create",
    "deck-add-slide",
    "deck-edit-slide",
    "deck-restructure",
    "deck-restyle",
    "deck-review",
    "screen-pointer",
    "text-to-speech",
    "transcribe-audio",
    "home-status",
    "paste-at-cursor",
    "spreadsheet-create",
    "spreadsheet-edit",
    "generate-image",
    "get_slack_profile",
    "link_slack_profile",
    "preview_slack_people",
    "start_slack_import",
    "list_slack_suggestions",
    "review_slack_suggestion",
    "list_slack_imports",
    "get_slack_import",
    "retry_slack_import",
    "preview_slack_import",
    "whoami",
    "update_profile",
    "list_members",
    "list_spaces",
    "browse_spaces",
    "list_assets",
    "join_space",
    "open_direct",
    "create_space",
    "rename_space",
    "archive_space",
    "unarchive_space",
    "set_default_space",
    "delete_space",
    "set_space_visibility",
    "add_members",
    "remove_member",
    "leave_space",
    "remove_org_member",
    "set_member_role",
    "get_org_settings",
    "set_invite_policy",
    "set_member_guest",
    "create_invite",
    "read_stream",
    "read_thread",
    "read_activity",
    "mark_all_read",
    "search_space",
    "post_message",
    "get_invocations",
    "stop_invocation",
    "edit_message",
    "delete_message",
    "react",
    "vote_poll",
    "end_poll",
    "list_calendar_entries",
    "create_calendar_entry",
    "update_calendar_entry",
    "delete_calendar_entry",
    "list_tasks",
    "list_my_tasks",
    "read_task",
    "create_task",
    "update_task",
    "take_task",
    "set_autonomy",
    "set_reports_to",
    "read_reporting",
    "read_chart",
    "propose_chart",
    "list_topics",
    "create_topic",
    "manage_topic",
    "archive_thread",
    "list_archived_threads",
    "set_session",
    "list_my_threads",
    "create_asset",
    "read_asset",
    "propose_change",
    "move_asset",
    "delete_asset",
    "restore_asset",
    "pin_asset",
    "asset_history",
    "diff",
    "set_space_graph",
    "set_space_agent",
    "read_graph",
    "list_connections",
    "list_connection_apps",
    "list_connection_triggers",
    "create_connection",
    "authorize_connection",
    "update_connection",
    "delete_connection",
    "get_slack_mirror",
    "list_slack_channels",
    "set_slack_mirror",
    "remove_slack_mirror",
    "list_connection_events",
    "list_connection_tools",
    "call_connection_tool",
    "list_connection_calls",
    "list_apps",
    "read_app",
    "create_app",
    "update_app",
    "delete_app",
    "read_app_data",
    "write_app_data",
    "spaces-upload-blob",
    "spaces-download-blob",
    "schedule_message",
    "list_scheduled",
    "cancel_scheduled",
    "whiteboard-read",
    "whiteboard-draw",
    "spawn-agent",
];

// A skill's declared tool names are resolved against this catalog at
// loadSkill time, and an unknown name is only a console.warn — so a typo
// silently means "the model never gets that tool". Pin the bundled skills'
// declarations against the live catalog instead.
describe("bundled skills declare real builtin tools", () => {
    it("every tool name a bundled skill attaches exists in BuiltinTools", async () => {
        const { skillToolNames, availableSkills } = await import(
            "../assembly/skills/index.js"
        );
        const unknown: string[] = [];
        for (const skillId of availableSkills) {
            for (const name of skillToolNames(skillId)) {
                if (!BuiltinTools[name]) unknown.push(`${skillId} -> ${name}`);
            }
        }
        expect(unknown).toEqual([]);
    });

    it("the presentations skill attaches the deck tools", async () => {
        const { skillToolNames } = await import("../assembly/skills/index.js");
        expect(skillToolNames("create-presentations")).toEqual(
            expect.arrayContaining([
                "deck-create",
                "deck-review",
                "deck-add-slide",
                "deck-edit-slide",
                "deck-restructure",
                "deck-restyle",
            ]),
        );
    });
});

describe("BuiltinTools catalog key order", () => {
    it("preserves the historical key order byte-for-byte", () => {
        expect(Object.keys(BuiltinTools)).toEqual(HISTORICAL_KEY_ORDER);
    });
});

describe("BuiltinTools permission audit", () => {
    // Pins the set of gated builtins so policy changes are always intentional:
    // adding a tool with anything other than "none" (or forgetting that a new
    // side-effecting tool should be gated) must show up in this diff. The
    // checker independently fails closed for undeclared tools.
    it("gates exactly the audited set of builtins", () => {
        const gated = Object.entries(BuiltinTools)
            .filter(([, tool]) => tool.permission !== "none")
            .map(([name, tool]) => [name, tool.permission]);
        expect(Object.fromEntries(gated)).toEqual({
            "file-readText": "file-boundary",
            "file-writeText": "file-boundary",
            "file-editText": "file-boundary",
            "file-list": "file-boundary",
            "file-glob": "file-boundary",
            "file-grep": "file-boundary",
            "file-exists": "file-boundary",
            "file-stat": "file-boundary",
            "file-copy": "file-boundary",
            "file-rename": "file-boundary",
            "file-remove": "file-boundary",
            "file-mkdir": "file-boundary",
            parseFile: "file-boundary",
            LLMParse: "file-boundary",
            "deck-create": "file-boundary",
            "deck-add-slide": "file-boundary",
            "deck-edit-slide": "file-boundary",
            "deck-restructure": "file-boundary",
            "deck-restyle": "file-boundary",
            "deck-review": "file-boundary",
            "spreadsheet-create": "file-boundary",
            "spreadsheet-edit": "file-boundary",
            executeCommand: "command-allowlist",
            addMcpServer: "prompt",
            executeMcpTool: "mcp-execute",
            "composio-execute-tool": "composio-execute",
            "text-to-speech": "file-boundary",
            "transcribe-audio": "file-boundary",
            // Ghostwriter: types into ANOTHER app at the user's cursor —
            // always gated (the auto judge keeps voice flow smooth).
            "paste-at-cursor": "prompt",
            // Spaces blob bridge: upload pushes local bytes toward a
            // team-visible org, so it's gated (the auto judge decides);
            // download is deliberately "none" — a member-readable fetch into
            // the app-owned cache.
            // The projected agent face: every org write is gated; reads
            // (whoami, list_*, read_*, search, history, diff) are "none".
            // How every teammate sees your person: gated like any org write.
            update_profile: "prompt",
            join_space: "prompt",
            open_direct: "prompt",
            link_slack_profile: "prompt",
            start_slack_import: "prompt",
            review_slack_suggestion: "prompt",
            retry_slack_import: "prompt",
            create_space: "prompt",
            rename_space: "prompt",
            archive_space: "prompt",
            // Turning a space's graph on sends its messages to Jev (2026-11-12): the person is asked.
            set_space_graph: "prompt",
            // A space's own agent bills to whoever turns it on (2026-12-02): the person is asked.
            set_space_agent: "prompt",
            // Space connections (2026-11-28): connecting an app shows a space what
            // the person's account can see there and bills them, so every change is asked.
            create_connection: "prompt",
            authorize_connection: "prompt",
            update_connection: "prompt",
            delete_connection: "prompt",
            // Slack channels (2026-12-10): mirroring sends a space's messages to a Slack channel
            // outside the org, so setting or removing a mirror is asked; reading which one is not.
            set_slack_mirror: "prompt",
            remove_slack_mirror: "prompt",
            // Tools (2026-12-01, spec §8 Space connections, tools): running an action acts as the
            // space's connected account and bills whoever connected it, so the person is asked.
            // The two lists (the app's actions, how they were used) only read.
            call_connection_tool: "prompt",
            unarchive_space: "prompt",
            set_default_space: "prompt",
            delete_space: "prompt",
            set_space_visibility: "prompt",
            add_members: "prompt",
            remove_member: "prompt",
            leave_space: "prompt",
            remove_org_member: "prompt",
            set_member_role: "prompt",
            set_invite_policy: "prompt",
            set_member_guest: "prompt",
            create_invite: "prompt",
            post_message: "prompt",
            stop_invocation: "prompt",
            edit_message: "prompt",
            delete_message: "prompt",
            react: "prompt",
            vote_poll: "prompt",
            end_poll: "prompt",
            // The space calendar (2026-11-28): a write can post in the space and invoke the agents it tags.
            create_calendar_entry: "prompt",
            update_calendar_entry: "prompt",
            delete_calendar_entry: "prompt",
            // Tasks (2026-12-01): a write can post in the space and invoke the agent it is given to.
            create_task: "prompt",
            update_task: "prompt",
            take_task: "prompt",
            // Autonomous spaces (2026-12-02): naming a DRI adds it to the space.
            set_autonomy: "prompt",
            // Naming the space a space reports to lets each space's agent read the other (harbor spec §5, 2026-12-18).
            set_reports_to: "prompt",
            // The org chart (2026-12-01): a proposal posts a card in the space; applying it is a person's act in the app.
            propose_chart: "prompt",
            create_topic: "prompt",
            manage_topic: "prompt",
            archive_thread: "prompt",
            set_session: "prompt",
            // Personal state, but irreversible (marks only advance) — gated like a write.
            mark_all_read: "prompt",
            create_asset: "prompt",
            propose_change: "prompt",
            move_asset: "prompt",
            delete_asset: "prompt",
            restore_asset: "prompt",
            // Pinning changes what the whole space sees at the top of Files (2026-12-21).
            pin_asset: "prompt",
            // Server apps (2026-12-26): a new version is a draft the whole server can open, and an
            // app's shared data is what everyone using it sees. Listing and reading only read.
            create_app: "prompt",
            update_app: "prompt",
            delete_app: "prompt",
            write_app_data: "prompt",
            "spaces-upload-blob": "prompt",
            // Local: a scheduled send still lands in front of the team.
            schedule_message: "prompt",
            // Whiteboards: a draw is a propose_change on a shared board;
            // the read is a member-readable snapshot summary.
            "whiteboard-draw": "prompt",
        });
    });
});
