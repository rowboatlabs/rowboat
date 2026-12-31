import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ root: "", notify: vi.fn() }));

vi.mock("../config/config.js", () => ({
    get WorkDir() {
        return mocks.root;
    },
}));
vi.mock("../di/container.js", () => ({
    default: { resolve: () => ({ isSupported: () => true, notify: mocks.notify }) },
}));

const TICK_MS = 30_000;
const at = (time: string) => new Date(`2026-12-31T${time}:00Z`);

/** Saves the event as the calendar sync does: one file per event id. */
async function sync(start: string): Promise<void> {
    await fs.writeFile(
        path.join(mocks.root, "calendar_sync", "ev1.json"),
        JSON.stringify({ id: "ev1", summary: "Standup", start: { dateTime: start } }),
    );
}

/** A check reads real files, so it is over when the loop has set its next timer. */
async function checkDone(): Promise<void> {
    while (vi.getTimerCount() === 0) await new Promise((resolve) => setImmediate(resolve));
}

/** Starts the loop at 09:55. */
async function start(): Promise<void> {
    const { init } = await import("./notify_calendar_meetings.js");
    void init();
    await checkDone();
}

/** Lets the loop check every 30 seconds up to `time`; returns how many reminders were sent so far. */
async function remindersBy(time: string): Promise<number> {
    while (Date.now() < at(time).getTime()) {
        vi.advanceTimersByTime(TICK_MS);
        await checkDone();
    }
    return mocks.notify.mock.calls.length;
}

beforeEach(async () => {
    mocks.root = await fs.mkdtemp(path.join(os.tmpdir(), "rowboat-calendar-notify-"));
    await fs.mkdir(path.join(mocks.root, "calendar_sync"));
    vi.resetModules();
    vi.useFakeTimers({ now: at("09:55"), toFake: ["Date", "setTimeout"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(mocks.root, { recursive: true, force: true });
});

describe("upcoming meeting reminder", () => {
    it("is sent once for a meeting that keeps its time", async () => {
        await sync("2026-12-31T10:00:00Z");
        await start();

        expect(await remindersBy("09:58")).toBe(0);
        expect(await remindersBy("09:59")).toBe(1);
        expect(await remindersBy("10:05")).toBe(1);
    });

    it("is sent again when the meeting moves after its reminder", async () => {
        await sync("2026-12-31T10:00:00Z");
        await start();
        expect(await remindersBy("09:59")).toBe(1);

        await sync("2026-12-31T10:30:00Z");
        expect(await remindersBy("10:28")).toBe(1);
        expect(await remindersBy("10:35")).toBe(2);
    });

    it("is not repeated when the same start time is written in another time zone", async () => {
        await sync("2026-12-31T10:00:00Z");
        await start();
        expect(await remindersBy("09:59")).toBe(1);

        await sync("2026-12-31T15:30:00+05:30");
        expect(await remindersBy("10:05")).toBe(1);
    });
});
