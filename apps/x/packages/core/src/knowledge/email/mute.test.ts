import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-mute-test-"));
// Enter through sync_gmail to resolve the store import cycle (see snooze.test).
await import("../sync_gmail.js");
const { muteThread, unmuteThread, readMutes, isThreadMuted, listMutedThreadIds, rearchiveMutedThreads, listMutedThreads, unmuteDirectlyAddressed, directlyAddressed, headerAddresses, MUTE_FILE } = await import("./mute.js");
const { CACHE_DIR, listInboxPage, listCategoryThreadIds, writeCachedSnapshot } = await import("./store.js");
const { unsubscribeFromThread } = await import("./unsubscribe.js");
const { setReminder, readReminders, REMINDER_FILE } = await import("./reminders.js");
const { snoozeThread, readSnoozes, SNOOZE_FILE } = await import("./snooze.js");
const { listReminderThreads, listSnoozedThreads } = await import("./store.js");

function writeThread(threadId: string, extra: Record<string, unknown> = {}, messageExtra: Record<string, unknown> = {}) {
    const date = new Date().toISOString();
    writeCachedSnapshot(threadId, "1", {
        threadId, threadUrl: `https://mail.google.com/#inbox/${threadId}`, subject: threadId, date,
        importance: "important", messages: [{ id: `${threadId}-m`, date, body: "hi", ...messageExtra }], ...extra,
    } as never, "gmail");
}

const ids = (section: "important" | "other" = "important") => listInboxPage({ section }).threads.map((t) => t.threadId);

beforeEach(() => {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(MUTE_FILE, { force: true });
    fs.rmSync(REMINDER_FILE, { force: true });
    fs.rmSync(SNOOZE_FILE, { force: true });
});

// 2026-12-20 state-clash pass: mute vs a reminder or snooze on the same thread.
describe("mute alongside reminders and snoozes", () => {
    const inADay = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    it("clears the thread's follow-up reminder and snooze, so unmuting brings back neither", () => {
        writeThread("r");
        writeThread("s");
        writeThread("keep");
        expect(setReminder("r", { remindAt: inADay(), trigger: "no_reply" }).ok).toBe(true);
        expect(setReminder("keep", { remindAt: inADay(), trigger: "no_reply" }).ok).toBe(true);
        expect(snoozeThread("s", inADay()).ok).toBe(true);
        muteThread("r");
        muteThread("s");
        expect(Object.keys(readReminders())).toEqual(["keep"]);
        expect(readSnoozes()).toEqual({});
        unmuteThread("r");
        expect(listReminderThreads().map((t) => t.threadId)).toEqual(["keep"]);
    });

    it("keeps muted threads out of the Reminders and Snoozed views even with entries left over", () => {
        writeThread("r");
        writeThread("s");
        muteThread("r");
        muteThread("s");
        // Entries written after the mute (an older build, another window).
        setReminder("r", { remindAt: inADay(), trigger: "no_reply" });
        snoozeThread("s", inADay());
        expect(listReminderThreads()).toEqual([]);
        expect(listSnoozedThreads()).toEqual([]);
        unmuteThread("r");
        unmuteThread("s");
        expect(listReminderThreads().map((t) => t.threadId)).toEqual(["r"]);
        expect(listSnoozedThreads().map((t) => t.threadId)).toEqual(["s"]);
    });
});

describe("mute store", () => {
    it("mutes idempotently, unmutes, and survives a missing file", () => {
        expect(readMutes()).toEqual({});
        expect(muteThread("t1", Date.parse("2026-12-20T05:00:00Z"))).toEqual({ ok: true });
        expect(muteThread("t1")).toEqual({ ok: true });
        expect(readMutes()).toEqual({ t1: { mutedAt: "2026-12-20T05:00:00.000Z" } });
        expect(isThreadMuted("t1")).toBe(true);
        expect(unmuteThread("t1")).toEqual({ ok: true });
        expect(unmuteThread("t1")).toEqual({ ok: true });
        expect(listMutedThreadIds()).toEqual([]);
        expect(muteThread("")).toMatchObject({ ok: false });
    });

    it("keeps a muted thread out of the inbox lists and bulk archives, new replies or not", () => {
        writeThread("a");
        writeThread("b", { importance: "other", category: "newsletter" });
        writeThread("c", { importance: "other", category: "newsletter" });
        muteThread("a");
        muteThread("b");
        expect(ids()).toEqual([]);
        expect(ids("other")).toEqual(["c"]);
        expect(listCategoryThreadIds("newsletter")).toEqual(["c"]);
        // A reply rewrites the snapshot; the thread stays out.
        writeThread("a", { unread: true });
        expect(ids()).toEqual([]);
        unmuteThread("a");
        expect(ids()).toEqual(["a"]);
    });

    it("archives again only the muted threads a sync brought back", async () => {
        muteThread("m");
        const archive = vi.fn(async (id: string) => (id === "m" ? { ok: true } : { ok: false, error: "no" }));
        const noSelf = { accountEmail: async () => null, cached: () => undefined };
        expect(await rearchiveMutedThreads(["m", "n"], archive, noSelf)).toEqual(["m"]);
        expect(archive).toHaveBeenCalledTimes(1);
        const failing = vi.fn(async () => { throw new Error("offline"); });
        expect(await rearchiveMutedThreads(["m"], failing, noSelf)).toEqual([]);
    });
});

describe("Muted view and direct-address unmute (2026-12-20, g m)", () => {
    const mutedAt = "2026-12-20T05:00:00.000Z";
    const later = "2026-12-20T06:00:00.000Z";
    const self = "me@acme.com";
    const snap = (messages: Array<Record<string, unknown>>) => ({ threadId: "t", threadUrl: "https://x/t", subject: "s", messages } as never);

    it("keeps a copy on mute and lists muted threads newest-muted first, after the cache is gone", () => {
        writeThread("old");
        writeThread("new");
        muteThread("old", Date.parse("2026-12-20T04:00:00Z"));
        muteThread("new", Date.parse("2026-12-20T05:00:00Z"));
        muteThread("nocopy", Date.parse("2026-12-20T05:30:00Z"));
        expect(readMutes().old?.snapshot?.threadId).toBe("old");
        fs.rmSync(CACHE_DIR, { recursive: true, force: true });
        const listed = listMutedThreads();
        expect(listed.map((t) => t.threadId)).toEqual(["new", "old"]);
        expect(listed.every((t) => t.muted)).toBe(true);
    });

    it("reads addresses out of To headers", () => {
        expect(headerAddresses('"Ana, B" <Ana@x.com>, bob@y.com; <c@z.io>')).toEqual(["ana@x.com", "bob@y.com", "c@z.io"]);
        expect(headerAddresses(undefined)).toEqual([]);
    });

    it("counts only later mail from someone else with the user in To:", () => {
        const to = (extra: Record<string, unknown>) => snap([{ from: "ana@x.com", to: "Me <ME@acme.com>", date: later, ...extra }]);
        expect(directlyAddressed(to({}), mutedAt, self)).toBe(true);
        expect(directlyAddressed(to({ date: "2026-12-20T04:00:00Z" }), mutedAt, self)).toBe(false);
        expect(directlyAddressed(to({ to: "list@x.com", cc: self }), mutedAt, self)).toBe(false);
        expect(directlyAddressed(to({ from: self }), mutedAt, self)).toBe(false);
        expect(directlyAddressed(to({ isDraft: true }), mutedAt, self)).toBe(false);
        expect(directlyAddressed(to({}), mutedAt, null)).toBe(false);
    });

    it("unmutes a thread mailed To: the user, and the re-archive leaves it in the inbox", async () => {
        muteThread("direct", Date.parse(mutedAt));
        muteThread("cc", Date.parse(mutedAt));
        const cached = (id: string) => snap(id === "direct"
            ? [{ from: "ana@x.com", to: self, date: later }]
            : [{ from: "ana@x.com", to: "list@x.com", cc: self, date: later }]);
        const deps = { accountEmail: async () => self, cached };
        const archive = vi.fn(async () => ({ ok: true }));
        expect(await rearchiveMutedThreads(["direct", "cc"], archive, deps)).toEqual(["cc"]);
        expect(isThreadMuted("direct")).toBe(false);
        expect(isThreadMuted("cc")).toBe(true);
        expect(await unmuteDirectlyAddressed(["cc"], deps)).toEqual([]);
    });
});

describe("unsubscribeFromThread", () => {
    const send = vi.fn(async () => ({ messageId: "x" }));
    beforeEach(() => send.mockClear());

    it("POSTs RFC 8058 one-click when offered, and sends no mail", async () => {
        writeThread("u1", {}, {
            listUnsubscribe: "<mailto:leave@acme.com>, <https://acme.com/u?t=1>",
            listUnsubscribePost: "List-Unsubscribe=One-Click",
        });
        const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
        expect(await unsubscribeFromThread("u1", { send, fetch: fetchImpl })).toEqual({ ok: true, method: "one-click" });
        expect(fetchImpl).toHaveBeenCalledWith("https://acme.com/u?t=1", expect.objectContaining({
            method: "POST", body: "List-Unsubscribe=One-Click",
        }));
        expect(send).not.toHaveBeenCalled();
    });

    it("falls back to mailing the list when the POST fails, then to the page", async () => {
        writeThread("u2", {}, {
            listUnsubscribe: "<mailto:leave@acme.com?subject=stop>, <https://acme.com/u>",
            listUnsubscribePost: "List-Unsubscribe=One-Click",
        });
        const failing = vi.fn(async () => new Response(null, { status: 500 }));
        expect(await unsubscribeFromThread("u2", { send, fetch: failing })).toEqual({ ok: true, method: "mailto" });
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "leave@acme.com", subject: "stop", bodyText: "unsubscribe" }));

        send.mockImplementationOnce(async () => ({ error: "offline" }) as never);
        expect(await unsubscribeFromThread("u2", { send, fetch: failing }))
            .toEqual({ ok: true, method: "browser", url: "https://acme.com/u" });
    });

    it("says so when the thread offers no way out", async () => {
        writeThread("u3");
        expect(await unsubscribeFromThread("u3", { send })).toMatchObject({ ok: false });
        writeThread("u4", {}, { listUnsubscribe: "<mailto:leave@acme.com>" });
        send.mockImplementationOnce(async () => ({ error: "Email is not connected." }) as never);
        expect(await unsubscribeFromThread("u4", { send })).toEqual({ ok: false, error: "Email is not connected." });
    });
});
