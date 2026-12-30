import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// workspace.writeFile is the renderer's write path (workspace:writeFile IPC),
// so the pptx editor's transactional saves are verified HERE, not in
// filesystem/files.ts. Both share the etag guard in filesystem/etag.ts; this
// pins that the IPC path carries the same contract.

let tmpDir: string;
let workspaceDir: string;

beforeEach(async () => {
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rowboat-workspace-test-")));
  workspaceDir = path.join(tmpDir, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });
  process.env.ROWBOAT_WORKDIR = workspaceDir;
  vi.resetModules();
  vi.doMock("../knowledge/version_history.js", () => ({
    commitAll: vi.fn(async () => undefined),
    initRepo: vi.fn(async () => undefined),
  }));
});

afterEach(async () => {
  delete process.env.ROWBOAT_WORKDIR;
  vi.doUnmock("../knowledge/version_history.js");
  vi.resetModules();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function loadWorkspace() {
  return import("./workspace.js");
}

describe("workspace.readdir extension filtering", () => {
  beforeEach(async () => {
    vi.doMock("../config/config.js", () => ({ WorkDir: workspaceDir }));
    for (const dir of ["Notes/Nested", "Archive.txt", ".hidden"]) {
      await fs.mkdir(path.join(workspaceDir, "listing", dir), { recursive: true });
    }
    for (const file of ["root.md", "ignored.txt", "Notes/kept.md", "Notes/Nested/deep.md", "Notes/ignored.txt", "Archive.txt/archived.md", ".hidden/secret.md", ".hidden.md"]) {
      await fs.writeFile(path.join(workspaceDir, "listing", file), "test");
    }
  });

  afterEach(() => {
    vi.doUnmock("../config/config.js");
  });

  it("traverses directories regardless of their names and filters only files", async () => {
    const workspace = await loadWorkspace();
    const entries = await workspace.readdir("listing", { recursive: true, allowedExtensions: [".md"] });

    expect(entries.filter((entry) => entry.kind === "file").map((entry) => entry.path).sort()).toEqual([
      "listing/Archive.txt/archived.md",
      "listing/Notes/Nested/deep.md",
      "listing/Notes/kept.md",
      "listing/root.md",
    ]);
    expect(entries.filter((entry) => entry.kind === "dir").map((entry) => entry.path).sort()).toEqual([
      "listing/Archive.txt", "listing/Notes", "listing/Notes/Nested",
    ]);
  });

  it("keeps directory rows and stats in non-recursive filtered listings", async () => {
    const workspace = await loadWorkspace();
    const entries = await workspace.readdir("listing", { allowedExtensions: [".md"], includeStats: true });

    expect(entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ["Archive.txt", "dir"], ["Notes", "dir"], ["root.md", "file"],
    ]);
    for (const entry of entries) {
      expect(entry.stat).toEqual({ size: expect.any(Number), mtimeMs: expect.any(Number) });
    }
  });

  it("honors includeHidden for matching files and directory traversal", async () => {
    const workspace = await loadWorkspace();
    const entries = await workspace.readdir("listing", {
      recursive: true, allowedExtensions: [".md"], includeHidden: true,
    });
    const paths = entries.map((entry) => entry.path);
    expect(paths).toContain("listing/.hidden");
    expect(paths).toContain("listing/.hidden/secret.md");
    expect(paths).toContain("listing/.hidden.md");
    expect(paths).not.toContain("listing/ignored.txt");
  });

  it("treats an empty extension list as unfiltered", async () => {
    const workspace = await loadWorkspace();
    const unfiltered = await workspace.readdir("listing", { recursive: true });
    const entries = await workspace.readdir("listing", { recursive: true, allowedExtensions: [] });
    expect(entries).toEqual(unfiltered);
    expect(entries.map((entry) => entry.path)).toContain("listing/Notes/ignored.txt");
  });
});

describe("workspace.writeFile etag guard", () => {
  it("accepts a write keyed on the etag readFile reported, then refuses the stale one", async () => {
    const workspace = await loadWorkspace();
    await workspace.writeFile("decks/a.bin", Buffer.from("first").toString("base64"), { encoding: "base64" });
    const read = await workspace.readFile("decks/a.bin", "base64");

    const ok = await workspace.writeFile("decks/a.bin", Buffer.from("second").toString("base64"), {
      encoding: "base64",
      expectedEtag: read.etag,
    });
    expect(ok.etag).not.toBe(read.etag);

    await expect(
      workspace.writeFile("decks/a.bin", Buffer.from("third").toString("base64"), {
        encoding: "base64",
        expectedEtag: read.etag,
      }),
    ).rejects.toThrow("ETag mismatch");
    await expect(fs.readFile(path.join(workspaceDir, "decks", "a.bin"), "utf8")).resolves.toBe("second");
  });

  // The open deck gets deleted (Finder, git checkout, the assistant's
  // file-remove): the editor's next guarded save must be refused as a
  // CONFLICT — the same 'ETag mismatch' marker the renderer's file-sync
  // checks for — not fail with a raw ENOENT that no UI path recovers from.
  it("a missing file under expectedEtag is refused as an ETag mismatch, never raw ENOENT", async () => {
    const workspace = await loadWorkspace();
    const initial = await workspace.writeFile("decks/gone.bin", Buffer.from("first").toString("base64"), {
      encoding: "base64",
    });
    await fs.unlink(path.join(workspaceDir, "decks", "gone.bin"));

    const attempt = workspace.writeFile("decks/gone.bin", Buffer.from("second").toString("base64"), {
      encoding: "base64",
      expectedEtag: initial.etag,
    });
    await expect(attempt).rejects.toThrow("ETag mismatch");
    await expect(attempt).rejects.not.toThrow("ENOENT");
    await expect(attempt).rejects.toMatchObject({ code: "ETAG_MISMATCH", reason: "missing" });
    // Refused means refused: nothing was recreated behind the user's back.
    await expect(fs.access(path.join(workspaceDir, "decks", "gone.bin"))).rejects.toMatchObject({ code: "ENOENT" });

    // The explicit unguarded write ("Keep mine" / recreate) brings it back.
    const recreated = await workspace.writeFile("decks/gone.bin", Buffer.from("second").toString("base64"), {
      encoding: "base64",
    });
    expect(recreated.stat.size).toBe(6);
  });
});

describe("workspace.copy overwrite behavior", () => {
  it("copies new files, protects existing files by default, and overwrites explicitly", async () => {
    const workspace = await loadWorkspace();
    await workspace.writeFile("source.txt", "source");

    await expect(workspace.copy("source.txt", "new.txt")).resolves.toEqual({ ok: true });
    await expect(fs.readFile(path.join(workspaceDir, "new.txt"), "utf8")).resolves.toBe("source");

    await workspace.writeFile("existing.txt", "keep");
    await expect(workspace.copy("source.txt", "existing.txt")).rejects.toThrow("Destination already exists");
    await expect(fs.readFile(path.join(workspaceDir, "existing.txt"), "utf8")).resolves.toBe("keep");

    await expect(workspace.copy("source.txt", "existing.txt", true)).resolves.toEqual({ ok: true });
    await expect(fs.readFile(path.join(workspaceDir, "existing.txt"), "utf8")).resolves.toBe("source");
  });
});

describe("workspace.readFile path boundary", () => {
  it("rejects symlinks that resolve outside the workspace", async () => {
    const workspace = await loadWorkspace();
    const outsidePath = path.join(tmpDir, "outside.txt");
    await fs.writeFile(outsidePath, "secret", "utf8");
    await fs.symlink(outsidePath, path.join(workspaceDir, "link.txt"));

    await expect(workspace.readFile("link.txt", "utf8")).rejects.toThrow("Path outside workspace boundary");
  });

  it("allows an in-workspace file whose name starts with two dots", async () => {
    const workspace = await loadWorkspace();
    await fs.writeFile(path.join(workspaceDir, "..notes"), "private notes", "utf8");

    await expect(workspace.readFile("..notes", "utf8")).resolves.toMatchObject({
      data: "private notes",
    });
  });

  it("returns the real path for an in-workspace symlink", async () => {
    const workspace = await loadWorkspace();
    const targetPath = path.join(workspaceDir, "notes.txt");
    await fs.writeFile(targetPath, "note", "utf8");
    await fs.symlink(targetPath, path.join(workspaceDir, "notes-link.txt"));

    await expect(workspace.resolveExistingWorkspacePath("notes-link.txt")).resolves.toBe(targetPath);
  });
});

describe("workspace.rename while the file is being written", () => {
  it("does not leave the write behind at the old path", async () => {
    const workspace = await loadWorkspace();
    const { etag } = await workspace.writeFile("knowledge/a.md", "one");
    // The write has checked the etag and is putting the new text down.
    const real = fs.writeFile;
    let renaming: Promise<unknown> | undefined;
    const spy = vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
      renaming = workspace.rename("knowledge/a.md", "knowledge/b.md");
      await new Promise((r) => setTimeout(r, 50));
      return real(...args);
    });
    await workspace.writeFile("knowledge/a.md", "two", { expectedEtag: etag });
    await renaming;
    spy.mockRestore();
    expect(await workspace.exists("knowledge/a.md")).toEqual({ exists: false });
    expect((await workspace.readFile("knowledge/b.md")).data).toBe("two");
  });
});
