import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// WorkDir is read from the env at module load, so set it before importing.
process.env.ROWBOAT_WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "x-email-snippets-test-"));
const { listSnippets, saveSnippet, deleteSnippet, SNIPPETS_FILE } = await import("./snippets.js");

beforeEach(() => { fs.rmSync(SNIPPETS_FILE, { force: true }); });

describe("email snippets", () => {
    it("is empty with no file, or a broken one", () => {
        expect(listSnippets()).toEqual([]);
        fs.writeFileSync(SNIPPETS_FILE, "{not json");
        expect(listSnippets()).toEqual([]);
    });

    it("creates, lists by name and edits in place", () => {
        const b = saveSnippet({ name: "  Thanks ", body: "Thanks, {first_name}!\n\n" });
        const a = saveSnippet({ name: "Availability", body: "I'm free Tuesday." });
        expect(b.ok && a.ok).toBe(true);
        expect(listSnippets().map((s) => s.name)).toEqual(["Availability", "Thanks"]);
        const thanks = listSnippets().find((s) => s.name === "Thanks")!;
        expect(thanks.body).toBe("Thanks, {first_name}!");

        const edited = saveSnippet({ id: thanks.id, name: "Thanks", body: "Many thanks." });
        expect(edited.ok).toBe(true);
        expect(listSnippets()).toHaveLength(2);
        expect(listSnippets().find((s) => s.id === thanks.id)?.body).toBe("Many thanks.");
    });

    it("rejects empty fields, duplicate names and unknown ids", () => {
        expect(saveSnippet({ name: " ", body: "x" })).toMatchObject({ ok: false });
        expect(saveSnippet({ name: "x", body: "  \n" })).toMatchObject({ ok: false });
        saveSnippet({ name: "Intro", body: "Hi" });
        expect(saveSnippet({ name: "intro", body: "Hello" })).toMatchObject({ ok: false });
        expect(saveSnippet({ id: "missing", name: "Other", body: "Hi" })).toMatchObject({ ok: false });
        expect(listSnippets()).toHaveLength(1);
    });

    it("deletes", () => {
        const saved = saveSnippet({ name: "Intro", body: "Hi" });
        if (!saved.ok) throw new Error(saved.error);
        expect(deleteSnippet(saved.snippet.id)).toEqual({ ok: true });
        expect(deleteSnippet("missing")).toEqual({ ok: true });
        expect(listSnippets()).toEqual([]);
    });
});
