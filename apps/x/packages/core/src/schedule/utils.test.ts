import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dueTimedTrigger } from "./utils.js";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 0, day, hour, minute);

function due(startTime: string, endTime: string, now: Date, lastRun: Date | null) {
    vi.setSystemTime(now);
    return dueTimedTrigger({ windows: [{ startTime, endTime }] }, lastRun?.toISOString() ?? null) === "window";
}

/** Checks every five minutes, as an app that is always open does, and returns the start of each run. */
function runs(startTime: string, endTime: string, from: Date, to: Date): string[] {
    const fired: Date[] = [];
    for (let t = from.getTime(); t < to.getTime(); t += 5 * 60_000) {
        const now = new Date(t);
        // The run is recorded when it completes, a minute after it starts.
        const last = fired.at(-1);
        if (due(startTime, endTime, now, last ? new Date(last.getTime() + 60_000) : null)) fired.push(now);
    }
    return fired.map(d => `${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("time windows", () => {
    it("runs an overnight window once per night", () => {
        expect(runs("22:00", "06:00", at(5, 12), at(8, 12))).toEqual(["5 22:00", "6 22:00", "7 22:00"]);
    });

    it("runs a window that ends at midnight", () => {
        expect(runs("18:00", "00:00", at(5, 12), at(7, 12))).toEqual(["5 18:00", "6 18:00"]);
    });

    it("runs a daytime window once per day", () => {
        expect(runs("09:00", "12:00", at(5, 0), at(7, 0))).toEqual(["5 09:00", "6 09:00"]);
    });

    it.each([
        ["before the start", at(6, 21, 59), false],
        ["at the start", at(6, 22), true],
        ["after midnight", at(6, 0, 30), true],
        ["at the end", at(6, 6), true],
        ["after the end", at(6, 6, 1), false],
    ])("overnight window, never ran, %s", (_, now, expected) => {
        expect(due("22:00", "06:00", now, null)).toBe(expected);
    });

    it("counts the hours after midnight as the evening before", () => {
        // Ran at 23:00: not again at 05:00.
        expect(due("22:00", "06:00", at(6, 5), at(5, 23))).toBe(false);
        // The app was closed all evening: still due at 05:00.
        expect(due("22:00", "06:00", at(6, 5), at(4, 23))).toBe(true);
        // Ran late, at 05:00: due again the same evening.
        expect(due("22:00", "06:00", at(6, 22), at(6, 5))).toBe(true);
    });

    it("lets two windows that share an endpoint both run", () => {
        expect(due("12:00", "15:00", at(5, 12), at(5, 12))).toBe(true);
        expect(due("08:00", "12:00", at(5, 12), at(5, 12))).toBe(false);
    });
});
