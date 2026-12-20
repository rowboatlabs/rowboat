import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-reminders-test-"));
// store.ts sits in an import cycle; entering through sync_gmail, as the app
// does, resolves it (snooze.test.ts).
await import("../sync_gmail.js");
const {
    setReminder, clearReminder, readReminders, reminderState, hasReplyAfter, remindOnThread, compactSnapshot, REMINDER_FILE,
} = await import("./reminders.js");
const { CACHE_DIR, listInboxPage, listReminderThreads, listCategoryThreadIds } = await import("./store.js");
const { SNOOZE_FILE, snoozeThread } = await import("./snooze.js");

const HOUR = 3_600_000;
const ME = "me@acme.com";

type Msg = { from?: string; date: string; body?: string; isDraft?: boolean; bodyHtml?: string };

function snapshot(threadId: string, messages: Msg[], extra: Record<string, unknown> = {}) {
    return {
        threadId, threadUrl: `https://mail.google.com/#all/${threadId}`, subject: threadId,
        date: messages[messages.length - 1]?.date, importance: "important",
        messages: messages.map((m, i) => ({ id: `${threadId}-${i}`, body: "hi", ...m })), ...extra,
    };
}

function writeThread(threadId: string, messages: Msg[], extra: Record<string, unknown> = {}) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const snap = snapshot(threadId, messages, extra);
    fs.writeFileSync(path.join(CACHE_DIR, `${threadId}.json`), JSON.stringify({ historyId: "1", fetchedAt: snap.date, snapshot: snap }));
}

/** A reminder set `agoMs` back, due `dueInMs` from now (negative: already due). */
function writeReminder(threadId: string, agoMs: number, dueInMs: number, extra: Record<string, unknown> = {}) {
    const now = Date.now();
    const map = readReminders();
    map[threadId] = {
        setAt: new Date(now - agoMs).toISOString(),
        remindAt: new Date(now + dueInMs).toISOString(),
        trigger: "no_reply",
        self: ME,
        ...extra,
    } as never;
    fs.writeFileSync(REMINDER_FILE, JSON.stringify(map));
}

const ids = (section: "important" | "other" = "important") => listInboxPage({ section }).threads.map((t) => t.threadId);

beforeEach(() => {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(REMINDER_FILE, { force: true });
    fs.rmSync(SNOOZE_FILE, { force: true });
});

describe("hasReplyAfter", () => {
    const entry = { setAt: "2026-12-19T10:00:00Z", remindAt: "2026-12-21T10:00:00Z", trigger: "no_reply" as const, self: ME };
    it("ignores messages before the reminder was set", () => {
        expect(hasReplyAfter(snapshot("t", [{ from: "Ann <ann@x.com>", date: "2026-12-19T09:00:00Z" }]) as never, entry)).toBe(false);
    });
    it("ignores the user's own later messages and drafts", () => {
        expect(hasReplyAfter(snapshot("t", [
            { from: `Me <${ME.toUpperCase()}>`, date: "2026-12-19T11:00:00Z" },
            { from: "Ann <ann@x.com>", date: "2026-12-19T12:00:00Z", isDraft: true },
        ]) as never, entry)).toBe(false);
    });
    it("sees a later message from someone else", () => {
        expect(hasReplyAfter(snapshot("t", [{ from: "Ann <ann@x.com>", date: "2026-12-19T11:00:00Z" }]) as never, entry)).toBe(true);
    });
    it("counts any later message when the own address is unknown", () => {
        expect(hasReplyAfter(snapshot("t", [{ from: ME, date: "2026-12-19T11:00:00Z" }]) as never, { ...entry, self: undefined })).toBe(true);
    });
});

describe("reminderState", () => {
    const now = Date.parse("2026-12-20T10:00:00Z");
    const entry = { setAt: "2026-12-19T10:00:00Z", remindAt: "2026-12-21T10:00:00Z", trigger: "no_reply" as const, self: ME };
    const replied = snapshot("t", [{ from: "ann@x.com", date: "2026-12-19T11:00:00Z" }]) as never;
    it("waits, then comes due", () => {
        expect(reminderState(entry, undefined, now)).toEqual({ kind: "pending", remindMs: Date.parse(entry.remindAt) });
        expect(reminderState(entry, undefined, Date.parse("2026-12-21T10:00:00Z"))).toEqual({ kind: "due", remindMs: Date.parse(entry.remindAt) });
    });
    it("is settled by a reply, unless it always reminds", () => {
        expect(reminderState(entry, replied, now)).toEqual({ kind: "replied" });
        expect(reminderState({ ...entry, trigger: "always" }, replied, now).kind).toBe("pending");
    });
});

describe("setReminder / clearReminder", () => {
    it("rejects past and invalid times", () => {
        expect(setReminder("t", { remindAt: new Date(Date.now() - 1000).toISOString(), trigger: "no_reply" }).ok).toBe(false);
        expect(setReminder("t", { remindAt: "soon", trigger: "no_reply" }).ok).toBe(false);
        expect(readReminders()).toEqual({});
    });
    it("stores, keeps the copy across a move, and clears", () => {
        const snap = snapshot("t", [{ from: ME, date: new Date().toISOString() }]) as never;
        expect(setReminder("t", { remindAt: new Date(Date.now() + HOUR).toISOString(), trigger: "no_reply", self: "Me@Acme.com", snapshot: snap }).ok).toBe(true);
        expect(readReminders().t.self).toBe(ME);
        // Moving it without a thread keeps the copy it had.
        expect(setReminder("t", { remindAt: new Date(Date.now() + 2 * HOUR).toISOString(), trigger: "always" }).ok).toBe(true);
        expect(readReminders().t.snapshot?.threadId).toBe("t");
        expect(readReminders().t.trigger).toBe("always");
        expect(clearReminder("t", { onlyIfDue: true })).toEqual({ ok: true });
        expect(readReminders().t).toBeDefined();
        expect(clearReminder("t")).toEqual({ ok: true });
        expect(readReminders()).toEqual({});
    });
    it("clears a due one with onlyIfDue", () => {
        writeReminder("t", 3 * HOUR, -HOUR);
        clearReminder("t", { onlyIfDue: true });
        expect(readReminders()).toEqual({});
    });
});

describe("compactSnapshot", () => {
    it("keeps the last messages, drops drafts, big HTML and listing stamps", () => {
        const many = Array.from({ length: 8 }, (_, i) => ({ from: ME, date: new Date(Date.UTC(2026, 11, 1 + i)).toISOString() }));
        const out = compactSnapshot(snapshot("t", [
            ...many,
            { from: ME, date: "2026-12-10T00:00:00Z", bodyHtml: "x".repeat(70_000) },
            { from: ME, date: "2026-12-11T00:00:00Z", isDraft: true },
        ], { vip: true, reminderDueAt: "x", gmail_draft: "draft" }) as never);
        expect(out.messages).toHaveLength(5);
        expect(out.messages.some((m) => m.isDraft)).toBe(false);
        expect(out.messages[4].bodyHtml).toBeUndefined();
        expect(out).not.toHaveProperty("vip");
        expect(out).not.toHaveProperty("reminderDueAt");
        expect(out).not.toHaveProperty("gmail_draft");
    });
});

describe("remindOnThread", () => {
    const deps = (cached?: ReturnType<typeof snapshot>) => ({
        accountEmail: async () => ME,
        cached: () => cached as never,
        threadUrl: async (id: string) => `https://mail.google.com/mail/u/0/#all/${id}`,
    });
    const sent = { to: "ann@x.com", subject: "Proposal", bodyText: "Here it is" };

    it("keeps a one-message copy of a brand-new thread", async () => {
        const now = new Date();
        const res = await remindOnThread("new1", { remindAt: new Date(now.getTime() + HOUR).toISOString(), trigger: "no_reply", sent }, deps(), now);
        expect(res.ok).toBe(true);
        const entry = readReminders().new1;
        expect(entry.self).toBe(ME);
        expect(entry.snapshot?.subject).toBe("Proposal");
        expect(entry.snapshot?.threadUrl).toBe("https://mail.google.com/mail/u/0/#all/new1");
        expect(entry.snapshot?.messages).toEqual([expect.objectContaining({ from: ME, to: "ann@x.com", body: "Here it is" })]);
    });

    it("adds the sent message to the cached thread", async () => {
        const now = new Date();
        const cached = snapshot("t1", [{ from: "ann@x.com", date: new Date(now.getTime() - HOUR).toISOString() }]);
        await remindOnThread("t1", { remindAt: new Date(now.getTime() + HOUR).toISOString(), trigger: "no_reply", sent }, deps(cached), now);
        expect(readReminders().t1.snapshot?.messages.map((m) => m.from)).toEqual(["ann@x.com", ME]);
    });
});

describe("the inbox listing", () => {
    it("floats a due thread to the top of Important, even from Everything else", () => {
        const now = Date.now();
        writeThread("fresh", [{ from: "bob@x.com", date: new Date(now - HOUR).toISOString() }]);
        writeThread("mine", [{ from: ME, date: new Date(now - 72 * HOUR).toISOString() }], { importance: "other" });
        writeReminder("mine", 71 * HOUR, -1000);
        expect(ids()).toEqual(["mine", "fresh"]);
        expect(ids("other")).toEqual([]);
        expect(listInboxPage({ section: "important" }).threads[0].reminderDueAt).toBeDefined();
        // The bulk archive of a category leaves it alone too.
        expect(listCategoryThreadIds("unclassified")).toEqual([]);
    });

    it("stamps a waiting reminder and leaves the thread where it was", () => {
        const now = Date.now();
        writeThread("a", [{ from: ME, date: new Date(now - 2 * HOUR).toISOString() }]);
        writeThread("b", [{ from: "bob@x.com", date: new Date(now - HOUR).toISOString() }]);
        writeReminder("a", HOUR, 24 * HOUR);
        const threads = listInboxPage({ section: "important" }).threads;
        expect(threads.map((t) => t.threadId)).toEqual(["b", "a"]);
        expect(threads[1].reminderAt).toBeDefined();
        expect(threads[1].reminderDueAt).toBeUndefined();
    });

    it("brings back a due thread that is not in the inbox from its copy", () => {
        const now = Date.now();
        writeReminder("sent1", 48 * HOUR, -HOUR, {
            snapshot: snapshot("sent1", [{ from: ME, date: new Date(now - 49 * HOUR).toISOString() }], { importance: "other" }),
        });
        const [thread] = listInboxPage({ section: "important" }).threads;
        expect(thread.threadId).toBe("sent1");
        expect(thread.reminderDueAt).toBeDefined();
        expect(ids("other")).toEqual([]);
    });

    it("drops a reminder once someone replies", () => {
        const now = Date.now();
        writeThread("t", [
            { from: ME, date: new Date(now - 3 * HOUR).toISOString() },
            { from: "ann@x.com", date: new Date(now - HOUR).toISOString() },
        ]);
        writeReminder("t", 2 * HOUR, -1000);
        listInboxPage({ section: "important" });
        expect(readReminders()).toEqual({});
    });

    it("keeps a snoozed due thread hidden until it wakes", () => {
        const now = Date.now();
        writeThread("t", [{ from: ME, date: new Date(now - 3 * HOUR).toISOString() }]);
        writeReminder("t", 2 * HOUR, -1000);
        snoozeThread("t", new Date(now + HOUR).toISOString());
        expect(ids()).toEqual([]);
    });
});

describe("listReminderThreads", () => {
    it("lists waiting reminders soonest first, from the cache or the copy", () => {
        const now = Date.now();
        writeThread("cached", [{ from: ME, date: new Date(now - HOUR).toISOString() }]);
        writeReminder("cached", HOUR, 5 * HOUR);
        writeReminder("copied", HOUR, 2 * HOUR, { snapshot: snapshot("copied", [{ from: ME, date: new Date(now - HOUR).toISOString() }]) });
        writeReminder("due", HOUR, -HOUR, { snapshot: snapshot("due", [{ from: ME, date: new Date(now - 2 * HOUR).toISOString() }]) });
        const list = listReminderThreads();
        expect(list.map((t) => t.threadId)).toEqual(["copied", "cached"]);
        expect(list.every((t) => t.reminderAt)).toBe(true);
    });
});
