import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ root: "", publish: vi.fn() }));

vi.mock("os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("os")>()),
  homedir: () => mocks.root,
}));
vi.mock("../../config/config.js", () => ({
  get WorkDir() {
    return mocks.root;
  },
}));
vi.mock("../../di/container.js", () => ({
  default: { resolve: () => ({ getConfig: async () => ({ enabled: true }) }) },
}));
vi.mock("../../services/service_logger.js", () => ({
  serviceLogger: {
    startRun: async () => ({ service: "granola", runId: "run-1", startedAt: Date.now() }),
    log: async () => {},
  },
}));
vi.mock("../meeting-events.js", () => ({ publishMeetingNotesReadyEvent: mocks.publish }));

const MINUTE_MS = 60 * 1000;
const A = "11111111-1111-4111-8111-1111aaaaaaaa";
const B = "22222222-2222-4222-8222-2222bbbbbbbb";
const DAY = "2026-12-29";

let docs: Array<{ id: string; title: string | null; created_at: string; updated_at: string; notes_markdown: string }>;

const doc = (id: string, text: string, title: string | null = "Standup") => ({
  id,
  title,
  created_at: `${DAY}T12:00:00Z`,
  updated_at: `${DAY}T12:00:00Z`,
  notes_markdown: text,
});

function edit(id: string, text: string): void {
  const edited = docs.find((d) => d.id === id)!;
  edited.notes_markdown = text;
  edited.updated_at = new Date().toISOString();
}

const noteDir = () => path.join(mocks.root, "knowledge", "Meetings", "granola", ...DAY.split("-"));
const read = (file: string) => fs.readFileSync(path.join(noteDir(), file), "utf-8");

/** Starts the loop, as an app start does, and lets the first sync finish. */
async function start(): Promise<void> {
  vi.resetModules();
  const { init } = await import("./sync.js");
  void init();
  await vi.advanceTimersByTimeAsync(MINUTE_MS);
}

const nextSync = () => vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

beforeEach(() => {
  mocks.root = fs.mkdtempSync(path.join(os.tmpdir(), "rowboat-granola-"));
  const granolaDir = path.join(mocks.root, "Library", "Application Support", "Granola");
  fs.mkdirSync(granolaDir, { recursive: true });
  fs.writeFileSync(
    path.join(granolaDir, "supabase.json"),
    JSON.stringify({ workos_tokens: JSON.stringify({ access_token: "token" }) }),
  );
  vi.useFakeTimers({ now: new Date(`${DAY}T13:00:00Z`) });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ docs, deleted: [] }) }));
  mocks.publish.mockClear();
  docs = [doc(A, "notes of A"), doc(B, "notes of B")];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fs.rmSync(mocks.root, { recursive: true, force: true });
});

describe("Granola sync when the note's file name is taken", () => {
  it.each([
    { title: "Standup", name: "Standup" },
    { title: null, name: "Untitled" },
  ])("keeps both notes of one day when the title is $title", async ({ title, name }) => {
    docs = [doc(A, "notes of A", title), doc(B, "notes of B", title)];

    await start();
    expect(read(`${name}.md`)).toContain("notes of A");
    expect(read(`${name}-bbbbbbbb.md`)).toContain("notes of B");
    expect(mocks.publish.mock.calls.map(([event]) => path.basename(event.filePath))).toEqual([
      `${name}.md`,
      `${name}-bbbbbbbb.md`,
    ]);
  });

  it("updates each note in its own file, also after a restart", async () => {
    await start();
    edit(A, "A edited");
    await nextSync();
    expect(read("Standup.md")).toContain("A edited");

    vi.clearAllTimers();
    edit(B, "B edited");
    await start();
    expect(read("Standup.md")).toContain("A edited");
    expect(read("Standup-bbbbbbbb.md")).toContain("B edited");
    expect(fs.readdirSync(noteDir())).toHaveLength(2);
    expect(mocks.publish).toHaveBeenCalledTimes(2);
  });

  it("stays with its own file when the plain name is free again", async () => {
    await start();
    fs.rmSync(path.join(noteDir(), "Standup.md"));
    edit(B, "B edited");

    await nextSync();
    expect(fs.readdirSync(noteDir())).toEqual(["Standup-bbbbbbbb.md"]);
    expect(read("Standup-bbbbbbbb.md")).toContain("B edited");
  });

  it("leaves files the user wrote alone", async () => {
    fs.mkdirSync(noteDir(), { recursive: true });
    fs.writeFileSync(path.join(noteDir(), "Standup.md"), "my own notes");
    fs.writeFileSync(path.join(noteDir(), "Standup-aaaaaaaa.md"), "more of my own notes");
    docs = [doc(A, "notes of A")];

    await start();
    expect(read("Standup.md")).toBe("my own notes");
    expect(read("Standup-aaaaaaaa.md")).toBe("more of my own notes");
    expect(read("Standup-aaaaaaaa-3.md")).toContain("notes of A");
  });
});
