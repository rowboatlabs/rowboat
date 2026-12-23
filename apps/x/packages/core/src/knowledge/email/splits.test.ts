import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-splits-test-"));
// store.ts sits in an import cycle; entering through sync_gmail resolves it (see snooze.test.ts).
await import("../sync_gmail.js");
const { listSplits, saveSplit, deleteSplit, setSplits, SPLITS_FILE } = await import("./splits.js");
const { setVip, VIP_FILE } = await import("./vip.js");
const { snoozeThread } = await import("./snooze.js");
const { CACHE_DIR, listInboxPage, listSplitThreadIds } = await import("./store.js");

function writeThread(threadId: string, dateMs: number, extra: Record<string, unknown> = {}) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const date = new Date(dateMs).toISOString();
    const snapshot = {
        threadId, threadUrl: `https://mail.google.com/#inbox/${threadId}`, subject: threadId, date,
        importance: "other", category: "newsletter", messages: [{ id: `${threadId}-m`, date, body: "hi" }], ...extra,
    };
    fs.writeFileSync(path.join(CACHE_DIR, `${threadId}.json`), JSON.stringify({ historyId: "1", fetchedAt: date, snapshot }));
}
const filter = (f: { senders?: string[]; keywords?: string[]; categories?: string[] }) => ({ senders: [], keywords: [], categories: [], ...f });

beforeEach(() => {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(SPLITS_FILE, { force: true });
    fs.rmSync(VIP_FILE, { force: true });
});

describe("split store (email_splits.json)", () => {
    it("is empty with no file, or a broken one, and skips invalid entries", () => {
        expect(listSplits()).toEqual([]);
        fs.writeFileSync(SPLITS_FILE, "{not json");
        expect(listSplits()).toEqual([]);
        fs.writeFileSync(SPLITS_FILE, JSON.stringify({ splits: [{ id: "x" }, { id: "ok", name: "Ok", filter: { keywords: ["A"] } }] }));
        expect(listSplits()).toEqual([{ id: "ok", name: "Ok", filter: filter({ keywords: ["a"] }), color: "muted", order: 0, enabled: true }]);
    });

    it("creates, edits, reorders and deletes, keeping the order plain on disk", () => {
        const a = saveSplit({ name: "Receipts", filter: filter({ categories: ["receipt"] }), color: "chart-2" });
        expect(a.ok).toBe(true);
        const b = saveSplit({ name: "Team", filter: filter({ senders: ["@Acme.com"] }) });
        if (!b.ok) throw new Error(b.error);
        expect(b.splits.map((s) => [s.name, s.order])).toEqual([["Receipts", 0], ["Team", 1]]);
        expect(b.splits[1].filter.senders).toEqual(["@acme.com"]);

        const [receipts, team] = b.splits;
        const edited = saveSplit({ ...team, name: "Acme team", enabled: false });
        expect(edited.ok && edited.splits[1]).toMatchObject({ name: "Acme team", enabled: false, color: "muted" });

        const reordered = setSplits([{ ...team, order: 0 }, { ...receipts, order: 1 }]);
        expect(reordered.ok && reordered.splits.map((s) => s.name)).toEqual(["Team", "Receipts"]);
        expect(JSON.parse(fs.readFileSync(SPLITS_FILE, "utf-8")).splits.map((s: { order: number }) => s.order)).toEqual([0, 1]);

        expect(deleteSplit(team.id)).toMatchObject({ ok: true, splits: [{ name: "Receipts" }] });
    });

    it("refuses a split with no name, no rule, or a name taken", () => {
        expect(saveSplit({ name: " ", filter: filter({ keywords: ["x"] }) })).toMatchObject({ ok: false });
        expect(saveSplit({ name: "Empty", filter: filter({ senders: ["not an address"] }) })).toEqual({ ok: false, error: "Add a sender, a domain, a keyword or a category." });
        saveSplit({ name: "News", filter: filter({ categories: ["newsletter"] }) });
        expect(saveSplit({ name: "news", filter: filter({ keywords: ["x"] }) })).toMatchObject({ ok: false, error: "A split named “News” already exists." });
        // setSplits is all or nothing.
        const before = listSplits();
        expect(setSplits([...before, { id: "bad", name: "", filter: filter({}) }]).ok).toBe(false);
        expect(listSplits()).toEqual(before);
    });
});

describe("split counts and Archive all", () => {
    it("counts each split's unread across both sections, VIP first, and skips snoozed threads", () => {
        const now = Date.now();
        writeThread("news-unread", now - 1000, { unread: true });
        writeThread("news-read", now - 2000, { unread: false });
        writeThread("acme-important", now - 3000, { unread: true, importance: "important", category: "correspondence", from: "Ana <ana@acme.com>" });
        writeThread("vip-news", now - 4000, { unread: true, from: "boss@vip.com" });
        writeThread("snoozed-news", now - 5000, { unread: true });
        snoozeThread("snoozed-news", new Date(now + 3_600_000).toISOString());
        setVip("@vip.com", true);
        const news = saveSplit({ name: "News", filter: filter({ categories: ["newsletter"] }) });
        const team = saveSplit({ name: "Acme", filter: filter({ senders: ["@acme.com"] }) });
        if (!news.ok || !team.ok) throw new Error("save failed");
        const [newsId, acmeId] = team.splits.map((s) => s.id);

        const page = listInboxPage({ section: "important" });
        expect(page.splitUnreadIds).toEqual({ [newsId]: ["news-unread"], [acmeId]: ["acme-important"] });
        // Only the Important call works them out.
        expect(listInboxPage({ section: "other" }).splitUnreadIds).toBeUndefined();
        // Splits are views: the sections are as the classifier left them.
        expect(page.threads.map((t) => t.threadId)).toEqual(["acme-important", "vip-news"]);

        expect(listSplitThreadIds(newsId)).toEqual(["news-unread", "news-read"]);
        expect(listSplitThreadIds(acmeId)).toEqual(["acme-important"]);
        expect(listSplitThreadIds("missing")).toEqual([]);
    });
});
