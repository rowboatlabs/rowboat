import { describe, expect, it, vi } from "vitest";

// Two background tasks on disk; the agent names one loosely.
vi.mock("../../../background-tasks/fileops.js", () => ({
    listTasks: async () => ({ items: [{ name: "Daily brief", slug: "daily-brief" }, { name: "Inbox sweep", slug: "inbox-sweep" }] }),
}));

import { appNavigationTools } from "./app.js";

const run = (input: Record<string, unknown>) =>
    (appNavigationTools["app-navigation"].execute as (i: Record<string, unknown>) => Promise<Record<string, unknown>>)(input);

// The app opens a task on the Background tasks page by its slug (2026-12-10):
// it had looked the name up in the old agent-schedule list and fell back to chat.
describe("app-navigation open-item bg-task", () => {
    it("names the task's slug, so the app can open it", async () => {
        expect(await run({ action: "open-item", kind: "bg-task", taskName: "daily brief" }))
            .toEqual({ success: true, action: "open-item", kind: "bg-task", taskName: "Daily brief", taskSlug: "daily-brief" });
    });

    it("refuses a task that isn't there", async () => {
        expect(await run({ action: "open-item", kind: "bg-task", taskName: "Weekly digest" }))
            .toMatchObject({ success: false });
    });
});
