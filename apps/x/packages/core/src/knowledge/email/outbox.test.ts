import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-outbox-test-"));
const {
    OUTBOX_FILE, BASE_BACKOFF_MS, MAX_BACKOFF_MS, listOutbox, sendOrQueue, drainOutbox, retryOutboxItem, cancelOutboxItem,
    editOutboxItem, recoverInterrupted, backoffMs, outboxMessageId,
} = await import("./outbox.js");
const { classifySendFailure, sendFailure } = await import("./send-errors.js");

const NOW = new Date("2026-12-19T10:30:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const payload = (subject = "Hi", threadId?: string) => ({ to: "priya@acme.com", subject, bodyHtml: "<p>Hi</p>", bodyText: "Hi", ...(threadId ? { threadId } : {}) });
const OFFLINE = { error: "getaddrinfo ENOTFOUND gmail.googleapis.com", errorCode: "ENOTFOUND" };
const TIMEOUT = { error: "socket hang up", errorCode: "ECONNRESET" };

function deps(over: Partial<Parameters<typeof drainOutbox>[0]> = {}) {
    return {
        activeAccount: vi.fn(async () => ({ provider: "google" as const, email: "me@acme.com" })),
        send: vi.fn(async () => ({ messageId: "m1", threadId: "t1" })),
        findSent: vi.fn(async () => false as boolean | null),
        canVerify: vi.fn(() => true),
        deleteDraft: vi.fn(async () => ({ ok: true })),
        notify: vi.fn(),
        remind: vi.fn(async () => undefined),
        random: () => 1,
        ...over,
    };
}

beforeEach(() => { fs.rmSync(OUTBOX_FILE, { force: true }); });

describe("classifySendFailure", () => {
    it("sorts network codes, statuses and bare messages", () => {
        expect(classifySendFailure(OFFLINE)).toBe("offline");
        expect(classifySendFailure({ error: "x", errorCode: "ECONNREFUSED" })).toBe("offline");
        expect(classifySendFailure(TIMEOUT)).toBe("ambiguous");
        expect(classifySendFailure({ error: "Request Timeout", errorStatus: 408 })).toBe("ambiguous");
        expect(classifySendFailure({ error: "Backend Error", errorStatus: 503 })).toBe("transient");
        expect(classifySendFailure({ error: "Rate limit", errorStatus: 429 })).toBe("transient");
        expect(classifySendFailure({ error: "Invalid To header", errorStatus: 400 })).toBe("permanent");
        expect(classifySendFailure({ error: "fetch failed" })).toBe("offline");
        expect(classifySendFailure({ error: "The operation timed out" })).toBe("ambiguous");
        expect(classifySendFailure({ error: "Gmail is not connected." })).toBe("permanent");
    });
    it("reads status and code off provider errors", () => {
        expect(sendFailure(Object.assign(new Error("Backend Error"), { response: { status: 500 } }))).toEqual({ error: "Backend Error", errorStatus: 500 });
        expect(sendFailure(Object.assign(new Error("boom"), { code: "503" }))).toEqual({ error: "boom", errorStatus: 503 });
        expect(sendFailure(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }))).toEqual({ error: "fetch failed", errorCode: "ENOTFOUND" });
        expect(sendFailure(Object.assign(new Error("Throttled"), { status: 429 }))).toEqual({ error: "Throttled", errorStatus: 429 });
    });
});

describe("backoffMs", () => {
    it("doubles per attempt, jitters within half, and caps", () => {
        expect(backoffMs(1, () => 1)).toBe(BASE_BACKOFF_MS);
        expect(backoffMs(1, () => 0)).toBe(BASE_BACKOFF_MS / 2);
        expect(backoffMs(3, () => 1)).toBe(BASE_BACKOFF_MS * 4);
        expect(backoffMs(30, () => 1)).toBe(MAX_BACKOFF_MS);
    });
});

describe("sendOrQueue", () => {
    it("sends, leaves nothing behind, and gives the message its own Message-ID", async () => {
        const send = vi.fn(async (p: { clientMessageId?: string }) => ({ messageId: p.clientMessageId ? "m1" : "", threadId: "t1" }));
        const d0 = deps({ send });
        const res = await sendOrQueue({ payload: payload(), draftId: "d1", reminder: { afterMs: 1, trigger: "no_reply" } }, d0, NOW);
        expect(res).toEqual({ status: "sent", messageId: "m1", threadId: "t1" });
        expect(listOutbox()).toEqual([]);
        // The composer sets its own reminder and removes its own draft on a send that goes at once.
        expect(d0.remind).not.toHaveBeenCalled();
        const sentPayload = send.mock.calls[0][0] as { clientMessageId: string };
        expect(sentPayload.clientMessageId).toMatch(/^<rowboat-outbox-[\w-]+@acme\.com>$/);
    });

    it("queues a send that fails offline, with the fields the outbox shows", async () => {
        const res = await sendOrQueue({ payload: payload("Re: plan", "t9"), draftId: "d1" }, deps({ send: vi.fn(async () => OFFLINE) }), NOW);
        expect(res).toMatchObject({ status: "queued", kind: "offline" });
        const [item] = listOutbox();
        expect(item).toMatchObject({
            threadId: "t9", account: { provider: "google", email: "me@acme.com" }, queuedAt: NOW.toISOString(),
            attempts: 1, lastError: OFFLINE.error, status: "queued", draftId: "d1", nextAttemptAt: at(BASE_BACKOFF_MS).toISOString(),
        });
    });

    it("queues without trying when the renderer says it is offline", async () => {
        const d = deps();
        const res = await sendOrQueue({ payload: payload(), offline: true }, d, NOW);
        expect(res.status).toBe("queued");
        expect(d.send).not.toHaveBeenCalled();
        expect(listOutbox()[0]).toMatchObject({ status: "queued", attempts: 0 });
    });

    it("returns a refusal and keeps no copy: the composer still holds the words", async () => {
        const res = await sendOrQueue({ payload: payload() }, deps({ send: vi.fn(async () => ({ error: "Invalid To header", errorStatus: 400 })) }), NOW);
        expect(res).toEqual({ status: "failed", error: "Invalid To header" });
        expect(listOutbox()).toEqual([]);
    });

    it("writes the item before the first try, so a crash mid-send leaves it on disk", async () => {
        let onDisk: unknown[] = [];
        await sendOrQueue({ payload: payload() }, deps({ send: vi.fn(async () => { onDisk = listOutbox(); return { messageId: "m" }; }) }), NOW);
        expect(onDisk).toHaveLength(1);
        expect(onDisk[0]).toMatchObject({ status: "sending" });
    });

    it("replaces an edited item only once the edit is safely sent or queued", async () => {
        await sendOrQueue({ payload: payload("v1"), offline: true }, deps(), NOW);
        const old = listOutbox()[0].queueId;
        editOutboxItem(old);
        await sendOrQueue({ payload: payload("v2"), replaces: old }, deps({ send: vi.fn(async () => ({ error: "bad", errorStatus: 400 })) }), NOW);
        expect(listOutbox().map((i) => i.payload.subject)).toEqual(["v1"]);
        await sendOrQueue({ payload: payload("v3"), replaces: old }, deps({ send: vi.fn(async () => OFFLINE) }), NOW);
        expect(listOutbox().map((i) => i.payload.subject)).toEqual(["v3"]);
    });

    it("refuses with no recipient or no account", async () => {
        expect((await sendOrQueue({ payload: { ...payload(), to: " " } }, deps(), NOW)).status).toBe("failed");
        expect((await sendOrQueue({ payload: payload() }, deps({ activeAccount: vi.fn(async () => null) }), NOW)).status).toBe("failed");
        expect(listOutbox()).toEqual([]);
    });
});

describe("drainOutbox", () => {
    async function queued(subject = "Hi", over: Partial<Parameters<typeof drainOutbox>[0]> = {}) {
        await sendOrQueue({ payload: payload(subject, "t1"), draftId: "d1", reminder: { afterMs: 60_000, trigger: "no_reply" } }, deps({ send: vi.fn(async () => OFFLINE), ...over }), NOW);
        return listOutbox().find((i) => i.payload.subject === subject)!;
    }

    it("waits out the backoff, then sends, deletes the draft and starts the reminder", async () => {
        await queued();
        const d = deps();
        expect(await drainOutbox(d, at(1000))).toEqual([]);
        expect(d.send).not.toHaveBeenCalled();
        expect(await drainOutbox(d, at(BASE_BACKOFF_MS))).toHaveLength(1);
        expect(listOutbox()).toEqual([]);
        expect(d.deleteDraft).toHaveBeenCalledWith("d1");
        expect(d.remind).toHaveBeenCalledWith(expect.anything(), "t1", at(BASE_BACKOFF_MS + 60_000));
    });

    it("force (Retry now / back online) skips the wait", async () => {
        await queued();
        expect(await drainOutbox(deps(), at(1000), { force: true })).toHaveLength(1);
    });

    it("backs off further on each transient failure", async () => {
        await queued();
        const d = deps({ send: vi.fn(async () => ({ error: "Backend Error", errorStatus: 503 })) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(listOutbox()[0]).toMatchObject({ attempts: 2, status: "queued", nextAttemptAt: at(BASE_BACKOFF_MS * 3).toISOString() });
    });

    it("stops on a refusal and tells the user", async () => {
        await queued();
        const d = deps({ send: vi.fn(async () => ({ error: "Recipient rejected", errorStatus: 400 })) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(listOutbox()[0]).toMatchObject({ status: "failed", lastError: "Recipient rejected" });
        expect(d.notify).toHaveBeenCalled();
        await drainOutbox(d, at(MAX_BACKOFF_MS * 2));
        expect(d.send).toHaveBeenCalledTimes(1);
    });

    it("after a timeout, asks the mailbox first: found means sent, not sent again", async () => {
        await queued("A", { send: vi.fn(async () => TIMEOUT) });
        expect(listOutbox()[0]).toMatchObject({ verifyFirst: true, lastErrorKind: "ambiguous" });
        const d = deps({ findSent: vi.fn(async () => true) });
        expect(await drainOutbox(d, at(BASE_BACKOFF_MS))).toHaveLength(1);
        expect(d.send).not.toHaveBeenCalled();
        expect(d.findSent).toHaveBeenCalledWith(expect.stringMatching(/^<rowboat-outbox-/));
        expect(listOutbox()).toEqual([]);
    });

    it("after a timeout, sends again once the mailbox says it never went", async () => {
        await queued("A", { send: vi.fn(async () => TIMEOUT) });
        const d = deps({ findSent: vi.fn(async () => false) });
        expect(await drainOutbox(d, at(BASE_BACKOFF_MS))).toHaveLength(1);
        expect(d.send).toHaveBeenCalledTimes(1);
    });

    it("holds a timed-out send for the user when the provider can't look it up", async () => {
        await queued("A", { send: vi.fn(async () => TIMEOUT) });
        const d = deps({ canVerify: vi.fn(() => false) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(d.send).not.toHaveBeenCalled();
        expect(listOutbox()[0]).toMatchObject({ status: "failed", lastErrorKind: "ambiguous" });
        // Retry now is the user saying "send anyway".
        retryOutboxItem(listOutbox()[0].queueId, at(BASE_BACKOFF_MS));
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(d.send).toHaveBeenCalledTimes(1);
    });

    it("waits, without failing, while the mailbox can't be asked", async () => {
        await queued("A", { send: vi.fn(async () => TIMEOUT) });
        const d = deps({ findSent: vi.fn(async () => null) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(d.send).not.toHaveBeenCalled();
        expect(listOutbox()[0]).toMatchObject({ status: "queued", verifyFirst: true });
    });

    it("never sends from a different account", async () => {
        await queued();
        const d = deps({ activeAccount: vi.fn(async () => ({ provider: "google" as const, email: "other@acme.com" })) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(d.send).not.toHaveBeenCalled();
        expect(listOutbox()[0]).toMatchObject({ status: "failed" });
    });

    it("keeps waiting while signed out", async () => {
        await queued();
        const d = deps({ activeAccount: vi.fn(async () => null) });
        await drainOutbox(d, at(BASE_BACKOFF_MS));
        expect(listOutbox()[0]).toMatchObject({ status: "queued", lastError: "Email is not connected." });
    });

    it("skips items being edited", async () => {
        const item = await queued();
        editOutboxItem(item.queueId);
        const d = deps();
        await drainOutbox(d, at(BASE_BACKOFF_MS), { force: true });
        expect(d.send).not.toHaveBeenCalled();
    });
});

describe("outbox actions", () => {
    it("cancel removes only on request, and never mid-send", async () => {
        await sendOrQueue({ payload: payload(), offline: true }, deps(), NOW);
        const id = listOutbox()[0].queueId;
        expect(cancelOutboxItem("nope").ok).toBe(false);
        expect(cancelOutboxItem(id).ok).toBe(true);
        expect(listOutbox()).toEqual([]);
    });

    it("edit hands back the payload and holds the item", async () => {
        await sendOrQueue({ payload: payload("Draft me"), offline: true }, deps(), NOW);
        const res = editOutboxItem(listOutbox()[0].queueId);
        expect(res.ok && res.item.payload.subject).toBe("Draft me");
        expect(listOutbox()[0].status).toBe("editing");
    });

    it("recovers an interrupted send to check-first, and an interrupted edit to failed", async () => {
        await sendOrQueue({ payload: payload("a"), offline: true }, deps(), NOW);
        await sendOrQueue({ payload: payload("b"), offline: true }, deps(), NOW);
        const [a, b] = listOutbox();
        const raw = JSON.parse(fs.readFileSync(OUTBOX_FILE, "utf-8"));
        raw.items = raw.items.map((i: { queueId: string }) => i.queueId === a.queueId ? { ...i, status: "sending" } : { ...i, status: "editing" });
        fs.writeFileSync(OUTBOX_FILE, JSON.stringify(raw));
        recoverInterrupted();
        expect(listOutbox().find((i) => i.queueId === a.queueId)).toMatchObject({ status: "queued", verifyFirst: true });
        expect(listOutbox().find((i) => i.queueId === b.queueId)).toMatchObject({ status: "failed" });
    });

    it("ignores a corrupt file", () => {
        fs.writeFileSync(OUTBOX_FILE, "{not json");
        expect(listOutbox()).toEqual([]);
    });

    it("puts the Message-ID on the sender's domain", () => {
        expect(outboxMessageId("q1", "me@acme.com")).toBe("<rowboat-outbox-q1@acme.com>");
        expect(outboxMessageId("q1")).toBe("<rowboat-outbox-q1@rowboat.local>");
    });
});
