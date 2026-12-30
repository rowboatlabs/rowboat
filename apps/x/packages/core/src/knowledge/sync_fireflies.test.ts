import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  callTool: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("../config/config.js", () => ({
  get WorkDir() {
    return mocks.root;
  },
}));
vi.mock("./fireflies-client-factory.js", () => ({
  FirefliesClientFactory: {
    hasValidCredentials: async () => true,
    getClient: async () => ({ callTool: mocks.callTool }),
    clearCache: async () => {},
  },
}));
vi.mock("../services/service_logger.js", () => ({
  serviceLogger: {
    startRun: async () => ({ service: "fireflies", runId: "run-1", startedAt: Date.now() }),
    log: async () => {},
  },
}));
vi.mock("./meeting-events.js", () => ({ publishMeetingNotesReadyEvent: mocks.publish }));

type Reply = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const MINUTE_MS = 60 * 1000;
const reply = (data: unknown): Reply => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const transcript = reply({ sentences: [{ speaker_name: "Ada", text: "Ship it on Friday", start_time: 0 }] });
const timeout = (): Reply => {
  throw new Error("Request timed out");
};
const rateLimited = (): Reply => {
  throw new Error("429 Too Many Requests");
};
const toolError = (): Reply => ({ ...reply("Internal error"), isError: true });

let meetings: Array<{ id: string; title: string; dateString: string }>;
/** What each fireflies_get_transcript call does, per meeting; the last entry repeats. */
let transcripts: Record<string, Array<() => Reply>>;
let listReply: () => Reply;

const stateFile = () => path.join(mocks.root, "fireflies_sync_state.json");
const readState = () => JSON.parse(fs.readFileSync(stateFile(), "utf-8"));

/** The saved note for a meeting, or null when there is none. */
function note(title: string): string | null {
  const files = fs.readdirSync(mocks.root, { recursive: true }) as string[];
  const file = files.find((f) => path.basename(f) === `${title}.md`);
  return file ? fs.readFileSync(path.join(mocks.root, file), "utf-8") : null;
}

function transcriptCalls(id: string): number {
  return mocks.callTool.mock.calls.filter(([call]) => call.arguments.transcriptId === id).length;
}

/** Starts the loop and lets the first sync finish. */
async function firstSync(): Promise<void> {
  const { init } = await import("./sync_fireflies.js");
  void init();
  await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
}

const nextSync = () => vi.advanceTimersByTimeAsync(30 * MINUTE_MS);

beforeEach(() => {
  mocks.root = fs.mkdtempSync(path.join(os.tmpdir(), "rowboat-fireflies-"));
  vi.resetModules();
  vi.useFakeTimers({ now: new Date("2026-12-29T12:00:00Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  meetings = [{ id: "m1", title: "Standup", dateString: "2026-12-29T09:00:00Z" }];
  transcripts = {};
  listReply = () => reply(meetings);
  mocks.callTool.mockImplementation(async ({ name, arguments: args }) => {
    if (name === "fireflies_get_transcripts") return listReply();
    const steps = transcripts[args.transcriptId] ?? [() => transcript];
    return (steps.length > 1 ? steps.shift()! : steps[0])();
  });
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(mocks.root, { recursive: true, force: true });
});

describe("Fireflies sync when a transcript cannot be fetched", () => {
  it.each([
    { failure: "throws", failures: [timeout] },
    { failure: "stays rate limited", failures: [rateLimited, rateLimited, rateLimited] },
    { failure: "returns a tool error", failures: [toolError] },
  ])("fetches it again on the next sync when the call $failure", async ({ failures }) => {
    transcripts.m1 = [...failures, () => transcript];

    await firstSync();
    await nextSync();
    expect(note("Standup")).toContain("Ship it on Friday");
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(readState()).toMatchObject({ syncedIds: ["m1"], transcriptAttempts: {} });
  });

  it("saves the note without the transcript after three syncs and stops asking", async () => {
    transcripts.m1 = [timeout];

    await firstSync();
    await nextSync();
    expect(note("Standup")).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();

    await nextSync();
    expect(note("Standup")).toContain("**Meeting ID:** m1");
    expect(note("Standup")).not.toContain("## Transcript");
    expect(readState()).toMatchObject({ syncedIds: ["m1"], transcriptAttempts: {} });

    await nextSync();
    expect(transcriptCalls("m1")).toBe(3);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("still syncs the other meetings", async () => {
    meetings.push({ id: "m2", title: "Planning", dateString: "2026-12-29T10:00:00Z" });
    transcripts.m1 = [timeout];

    await firstSync();
    expect(note("Standup")).toBeNull();
    expect(note("Planning")).toContain("Ship it on Friday");
    expect(readState()).toMatchObject({ syncedIds: ["m2"], transcriptAttempts: { m1: 1 } });
  });

  it.each([
    { problem: "is empty", brokenList: () => reply([]) },
    { problem: "is rate limited", brokenList: rateLimited },
  ])("keeps the attempt count when the meeting list $problem", async ({ brokenList }) => {
    transcripts.m1 = [timeout];
    await firstSync();

    listReply = brokenList;
    await nextSync();
    expect(readState().transcriptAttempts).toEqual({ m1: 1 });
  });
});

it("saves a meeting whose transcript is empty on the first sync", async () => {
  transcripts.m1 = [() => reply({ sentences: [] })];

  await firstSync();
  expect(note("Standup")).toContain("**Meeting ID:** m1");
  expect(readState().syncedIds).toEqual(["m1"]);
});

it("reads a state file written before attempts were counted", async () => {
  fs.writeFileSync(stateFile(), JSON.stringify({ lastSyncDate: "2026-12-28", syncedIds: ["m1"] }));
  meetings.push({ id: "m2", title: "Planning", dateString: "2026-12-29T10:00:00Z" });

  await firstSync();
  expect(transcriptCalls("m1")).toBe(0);
  expect(note("Planning")).toContain("Ship it on Friday");
  expect(readState().syncedIds).toEqual(["m1", "m2"]);
});

describe("Fireflies sync when the note's file name is taken", () => {
  it("keeps both notes when two meetings share a title and a day", async () => {
    meetings = [
      { id: "01KDMEETINGAAAAAAA1", title: "Standup", dateString: "2026-12-29T09:00:00Z" },
      { id: "01KDMEETINGBBBBBBB2", title: "Standup", dateString: "2026-12-29T10:00:00Z" },
    ];

    await firstSync();
    expect(note("Standup")).toContain("**Meeting ID:** 01KDMEETINGAAAAAAA1");
    expect(note("Standup-BBBBBBB2")).toContain("**Meeting ID:** 01KDMEETINGBBBBBBB2");
    expect(mocks.publish.mock.calls.map(([event]) => path.basename(event.filePath))).toEqual([
      "Standup.md",
      "Standup-BBBBBBB2.md",
    ]);
  });

  it("writes to the same files when the state file is lost", async () => {
    meetings.push({ id: "m2", title: "Standup", dateString: "2026-12-29T10:00:00Z" });
    await firstSync();

    fs.rmSync(stateFile());
    meetings.reverse();
    await nextSync();
    expect(readState().syncedIds).toEqual(["m2", "m1"]);
    expect(note("Standup")).toContain("**Meeting ID:** m1");
    expect(note("Standup-m2")).toContain("**Meeting ID:** m2");
    expect(note("Standup-m1")).toBeNull();
  });
});
