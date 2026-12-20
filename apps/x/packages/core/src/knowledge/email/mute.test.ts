import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-mute-test-"));
// Enter through sync_gmail to resolve the store import cycle (see snooze.test).
await import("../sync_gmail.js");
const { muteThread, unmuteThread, readMutes, isThreadMuted, listMutedThreadIds, rearchiveMutedThreads, MUTE_FILE } = await import("./mute.js");
const { CACHE_DIR, listInboxPage, listCategoryThreadIds, writeCachedSnapshot } = await import("./store.js");
const { unsubscribeFromThread } = await import("./unsubscribe.js");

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
        expect(await rearchiveMutedThreads(["m", "n"], archive)).toEqual(["m"]);
        expect(archive).toHaveBeenCalledTimes(1);
        const failing = vi.fn(async () => { throw new Error("offline"); });
        expect(await rearchiveMutedThreads(["m"], failing)).toEqual([]);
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
