import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-scheduled-test-"));
const {
    SCHEDULED_FILE, scheduleSend, listScheduledSends, cancelScheduledSend, retryScheduledSend, runDueSends, failInterruptedSends,
} = await import("./scheduled.js");

const NOW = new Date("2026-12-18T09:00:00Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
const payload = (subject = "Hi") => ({ to: "priya@acme.com", subject, bodyHtml: "<p>Hi</p>", bodyText: "Hi" });

function deps(over: Partial<Parameters<typeof runDueSends>[0]> = {}) {
    return {
        activeProvider: vi.fn(async () => "google" as const),
        send: vi.fn(async () => ({ messageId: "m1" })),
        deleteDraft: vi.fn(async () => ({ ok: true })),
        notify: vi.fn(),
        ...over,
    };
}

beforeEach(() => { fs.rmSync(SCHEDULED_FILE, { force: true }); });

describe("scheduleSend", () => {
    it("queues in time order and moves a draft's earlier schedule", () => {
        expect(scheduleSend({ payload: payload("b"), sendAt: later(60), draftId: "d2", provider: "google" }, NOW).ok).toBe(true);
        expect(scheduleSend({ payload: payload("a"), sendAt: later(30), draftId: "d1", provider: "google" }, NOW).ok).toBe(true);
        expect(scheduleSend({ payload: payload("a2"), sendAt: later(90), draftId: "d1", provider: "google" }, NOW).ok).toBe(true);
        expect(listScheduledSends().map((s) => s.payload.subject)).toEqual(["b", "a2"]);
    });
    it("rejects past times, no account and no recipient", () => {
        expect(scheduleSend({ payload: payload(), sendAt: later(-1), provider: "google" }, NOW).ok).toBe(false);
        expect(scheduleSend({ payload: payload(), sendAt: later(5), provider: null }, NOW).ok).toBe(false);
        expect(scheduleSend({ payload: { ...payload(), to: " " }, sendAt: later(5), provider: "google" }, NOW).ok).toBe(false);
        expect(listScheduledSends()).toEqual([]);
    });
    it("cancels", () => {
        const r = scheduleSend({ payload: payload(), sendAt: later(5), provider: "google" }, NOW);
        if (!r.ok) throw new Error(r.error);
        cancelScheduledSend(r.send.id);
        expect(listScheduledSends()).toEqual([]);
    });
});

describe("runDueSends", () => {
    it("sets the reminder a send carried, counted from when it went", async () => {
        scheduleSend({ payload: payload("ask"), sendAt: later(1), provider: "google", reminder: { afterMs: 2 * 86_400_000, trigger: "no_reply" } }, NOW);
        scheduleSend({ payload: payload("plain"), sendAt: later(1), provider: "google" }, NOW);
        const remind = vi.fn(async () => ({ ok: true }));
        const sentAt = new Date(NOW.getTime() + 10 * 60_000);
        await runDueSends(deps({ send: vi.fn(async () => ({ messageId: "m1", threadId: "th1" })), remind }), sentAt);
        expect(remind).toHaveBeenCalledTimes(1);
        expect(remind).toHaveBeenCalledWith(expect.objectContaining({ reminder: { afterMs: 2 * 86_400_000, trigger: "no_reply" } }), "th1", new Date(sentAt.getTime() + 2 * 86_400_000));
    });
    it("sends only what is due, deletes its draft, and is quiet when on time", async () => {
        scheduleSend({ payload: payload("due"), sendAt: later(1), draftId: "d1", provider: "google" }, NOW);
        scheduleSend({ payload: payload("not yet"), sendAt: later(60), provider: "google" }, NOW);
        const d = deps();
        const sent = await runDueSends(d, new Date(NOW.getTime() + 90_000));
        expect(sent).toHaveLength(1);
        expect(d.send).toHaveBeenCalledWith(expect.objectContaining({ subject: "due" }));
        expect(d.deleteDraft).toHaveBeenCalledWith("d1");
        expect(d.notify).not.toHaveBeenCalled();
        expect(listScheduledSends().map((s) => s.payload.subject)).toEqual(["not yet"]);
    });

    it("says so when it sends late", async () => {
        scheduleSend({ payload: payload(), sendAt: later(1), provider: "google" }, NOW);
        const d = deps();
        await runDueSends(d, new Date(NOW.getTime() + 3 * 3_600_000));
        expect(d.notify).toHaveBeenCalledWith("Scheduled email sent late", expect.stringContaining("priya@acme.com"));
    });

    it("keeps a failed send, with its error, until retried", async () => {
        scheduleSend({ payload: payload(), sendAt: later(1), provider: "google" }, NOW);
        const d = deps({ send: vi.fn(async () => ({ error: "quota" })) });
        await runDueSends(d, new Date(NOW.getTime() + 120_000));
        const [failed] = listScheduledSends();
        expect([failed.status, failed.error]).toEqual(["failed", "quota"]);
        // Not retried on its own.
        await runDueSends(d, new Date(NOW.getTime() + 240_000));
        expect(d.send).toHaveBeenCalledTimes(1);
        retryScheduledSend(failed.id);
        await runDueSends(deps(), new Date(NOW.getTime() + 300_000));
        expect(listScheduledSends()).toEqual([]);
    });

    it("never sends from a different account", async () => {
        scheduleSend({ payload: payload(), sendAt: later(1), provider: "google" }, NOW);
        const d = deps({ activeProvider: vi.fn(async () => "microsoft" as const) });
        await runDueSends(d, new Date(NOW.getTime() + 120_000));
        expect(d.send).not.toHaveBeenCalled();
        expect(listScheduledSends()[0].status).toBe("failed");
    });

    it("marks a send interrupted mid-flight as failed instead of sending it again", () => {
        scheduleSend({ payload: payload(), sendAt: later(1), provider: "google" }, NOW);
        const data = JSON.parse(fs.readFileSync(SCHEDULED_FILE, "utf-8"));
        data.sends[0].status = "sending";
        fs.writeFileSync(SCHEDULED_FILE, JSON.stringify(data));
        failInterruptedSends();
        expect(listScheduledSends()[0]).toMatchObject({ status: "failed" });
    });
});
