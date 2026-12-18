import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-snooze-test-"));
// store.ts sits in an import cycle (store → notifier → … → sync_outlook →
// store); entering through sync_gmail, as the app does, resolves it.
await import("../sync_gmail.js");
const { snoozeThread, unsnoozeThread, readSnoozes, snoozeState, SNOOZE_FILE } = await import("./snooze.js");
const { CACHE_DIR, listInboxPage, listSnoozedThreads, listCategoryThreadIds } = await import("./store.js");

const HOUR = 3_600_000;

function writeThread(threadId: string, dateMs: number, extra: Record<string, unknown> = {}) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const date = new Date(dateMs).toISOString();
    const snapshot = {
        threadId, threadUrl: `https://mail.google.com/#inbox/${threadId}`, subject: threadId, date,
        importance: "important", messages: [{ id: `${threadId}-m`, date, body: "hi" }], ...extra,
    };
    fs.writeFileSync(path.join(CACHE_DIR, `${threadId}.json`), JSON.stringify({ historyId: "1", fetchedAt: date, snapshot }));
}

const ids = (section: "important" | "other" = "important") => listInboxPage({ section }).threads.map((t) => t.threadId);

beforeEach(() => {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(SNOOZE_FILE, { force: true });
});

describe("snoozeState", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const entry = { until: "2026-12-19T08:00:00Z", snoozedAt: "2026-12-18T11:00:00Z" };
    it("is none without an entry", () => expect(snoozeState(undefined, 0, now)).toEqual({ kind: "none" }));
    it("is snoozed before the wake time", () => {
        expect(snoozeState(entry, Date.parse("2026-12-18T09:00:00Z"), now)).toEqual({ kind: "snoozed", untilMs: Date.parse(entry.until) });
    });
    it("is woken after the wake time", () => {
        expect(snoozeState(entry, 0, Date.parse("2026-12-19T09:00:00Z"))).toEqual({ kind: "woken", wokeMs: Date.parse(entry.until) });
    });
    it("ends early when a message newer than the snooze arrives", () => {
        expect(snoozeState(entry, Date.parse("2026-12-18T11:30:00Z"), now)).toEqual({ kind: "none" });
    });
});

describe("snoozeThread / unsnoozeThread", () => {
    it("rejects past and invalid times", () => {
        expect(snoozeThread("t", new Date(Date.now() - 1000).toISOString()).ok).toBe(false);
        expect(snoozeThread("t", "not a date").ok).toBe(false);
        expect(readSnoozes()).toEqual({});
    });
    it("stores and removes a snooze", () => {
        const until = new Date(Date.now() + HOUR).toISOString();
        expect(snoozeThread("t", until)).toEqual({ ok: true });
        expect(readSnoozes().t.until).toBe(until);
        expect(unsnoozeThread("t")).toEqual({ ok: true });
        expect(readSnoozes()).toEqual({});
    });
    it("prunes long-woken entries on the next write", () => {
        const now = Date.now();
        fs.writeFileSync(SNOOZE_FILE, JSON.stringify({ old: { until: new Date(now - 30 * 24 * HOUR).toISOString(), snoozedAt: new Date(now - 31 * 24 * HOUR).toISOString() } }));
        snoozeThread("t", new Date(now + HOUR).toISOString(), now);
        expect(Object.keys(readSnoozes())).toEqual(["t"]);
    });
});

describe("inbox lists with snoozes", () => {
    it("hides a snoozed thread and lists it under Snoozed", () => {
        const now = Date.now();
        writeThread("a", now - 1 * HOUR);
        writeThread("b", now - 2 * HOUR);
        writeThread("c", now - 3 * HOUR);
        snoozeThread("b", new Date(now + 2 * HOUR).toISOString());
        expect(ids()).toEqual(["a", "c"]);
        const snoozed = listSnoozedThreads();
        expect(snoozed.map((t) => t.threadId)).toEqual(["b"]);
        expect(snoozed[0].snoozedUntil).toBe(new Date(now + 2 * HOUR).toISOString());
    });

    it("brings a woken thread back on top of the inbox", () => {
        const now = Date.now();
        writeThread("a", now - 1 * HOUR);
        writeThread("old", now - 48 * HOUR);
        // Snoozed yesterday, woke a minute ago.
        fs.writeFileSync(SNOOZE_FILE, JSON.stringify({ old: { until: new Date(now - 60_000).toISOString(), snoozedAt: new Date(now - 24 * HOUR).toISOString() } }));
        expect(ids()).toEqual(["old", "a"]);
        const [woken, plain] = listInboxPage({ section: "important" }).threads;
        expect(woken.snoozeWokeAt).toBe(new Date(now - 60_000).toISOString());
        expect(plain.snoozeWokeAt).toBeUndefined();
        expect(listSnoozedThreads()).toEqual([]);
    });

    it("shows a snoozed thread again when a newer message arrives", () => {
        const now = Date.now();
        // Snoozed two hours ago; a reply came in an hour ago.
        snoozeThread("a", new Date(now + 5 * HOUR).toISOString(), now - 2 * HOUR);
        writeThread("a", now - 1 * HOUR);
        expect(ids()).toEqual(["a"]);
    });

    it("leaves snoozed threads out of category counts and bulk archive", () => {
        const now = Date.now();
        writeThread("p1", now - HOUR, { importance: "other", category: "promotion" });
        writeThread("p2", now - 2 * HOUR, { importance: "other", category: "promotion" });
        snoozeThread("p2", new Date(now + HOUR).toISOString());
        const page = listInboxPage({ section: "other" });
        expect(page.categoryCounts).toEqual({ promotion: 1 });
        expect(listCategoryThreadIds("promotion")).toEqual(["p1"]);
    });
});
