import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-vip-test-"));
// store.ts sits in an import cycle; entering through sync_gmail resolves it (see snooze.test.ts).
await import("../sync_gmail.js");
const { listVips, setVip, VIP_FILE } = await import("./vip.js");
const { CACHE_DIR, listInboxPage, listCategoryThreadIds } = await import("./store.js");

function writeThread(threadId: string, dateMs: number, extra: Record<string, unknown> = {}) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const date = new Date(dateMs).toISOString();
    const snapshot = {
        threadId, threadUrl: `https://mail.google.com/#inbox/${threadId}`, subject: threadId, date,
        importance: "other", category: "newsletter", messages: [{ id: `${threadId}-m`, date, body: "hi" }], ...extra,
    };
    fs.writeFileSync(path.join(CACHE_DIR, `${threadId}.json`), JSON.stringify({ historyId: "1", fetchedAt: date, snapshot }));
}
const ids = (section: "important" | "other") => listInboxPage({ section }).threads.map((t) => t.threadId);

beforeEach(() => {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(VIP_FILE, { force: true });
});

describe("VIP list", () => {
    it("is empty with no file, or a broken one", () => {
        expect(listVips()).toEqual([]);
        fs.writeFileSync(VIP_FILE, "{not json");
        expect(listVips()).toEqual([]);
    });

    it("adds and removes addresses and domains, normalized and idempotent", () => {
        expect(setVip("Ana <ANA@acme.com>", true)).toEqual({ ok: true, entries: ["ana@acme.com"] });
        expect(setVip("@Beta.io", true)).toEqual({ ok: true, entries: ["@beta.io", "ana@acme.com"] });
        expect(setVip("ana@acme.com", true)).toEqual({ ok: true, entries: ["@beta.io", "ana@acme.com"] });
        expect(setVip("ana@acme.com", false)).toEqual({ ok: true, entries: ["@beta.io"] });
        expect(setVip("not an address", true).ok).toBe(false);
        expect(JSON.parse(fs.readFileSync(VIP_FILE, "utf-8"))).toEqual({ entries: ["@beta.io"] });
    });
});

describe("VIP threads in the inbox", () => {
    it("lists a VIP's thread in Important, stamped, whatever the classifier said", () => {
        writeThread("vip", 2000, { from: "Ana <ana@acme.com>", unread: true });
        writeThread("plain", 1000, { from: "news@shop.com", unread: true });
        expect(ids("important")).toEqual([]);
        setVip("ana@acme.com", true);
        expect(ids("important")).toEqual(["vip"]);
        expect(ids("other")).toEqual(["plain"]);
        const page = listInboxPage({ section: "important" });
        expect(page.threads[0].vip).toBe(true);
        expect(page.vipUnreadIds).toEqual(["vip"]);
        expect(listInboxPage({ section: "other" }).vipUnreadIds).toBeUndefined();
    });

    it("matches any sender on the thread, and a whole domain", () => {
        writeThread("reply", 1000, { from: "me@self.com", messages: [{ id: "m1", from: "bo@mail.beta.io", date: new Date(1000).toISOString() }] });
        setVip("@beta.io", true);
        expect(ids("important")).toEqual(["reply"]);
        setVip("@beta.io", false);
        expect(ids("important")).toEqual([]);
    });

    it("keeps a VIP's thread out of the Everything-else bulk archive", () => {
        writeThread("vip", 2000, { from: "ana@acme.com" });
        writeThread("plain", 1000, { from: "news@shop.com" });
        setVip("ana@acme.com", true);
        expect(listCategoryThreadIds("newsletter")).toEqual(["plain"]);
    });
});
