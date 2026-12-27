# Checkbox sync between Brain notes and Todo

Design for review, 2026-12-26. Updated 2026-12-27: step 1 now merges the whole note, and is being built on its own. Code references are to `main` at 26b310399, paths relative to `apps/x`. No sync code until Arjun approves; step 1 doesn't depend on the decisions below.

## Summary

A checkbox in a Brain note can be **tracked** in Todo. Its text, checked state, due date and priority then stay the same in both places, whichever side is edited.

- **Opt-in.** Only checkboxes the user adds are tracked. Rowboat's own agents already write `- [ ]` lines into notes, many of them other people's action items, so tracking everything would flood Todo.
- **Joined by one id.** The note line ends in `^t8k2m4q9z` and the `todo.md` line keeps its `<!-- id:t8k2m4q9z -->`. The note can't use the comment form, because our editor deletes it (section 2).
- **Synced by comparing states.** Core compares each side with the last state they agreed on, field by field. Its own writes compare as "no change", so there is no loop.
- **One prerequisite.** Note autosave overwrites the file without checking whether it changed. Today that loses what an agent or another app wrote; with sync it would also undo a completed todo. Step 1 fixes it for the whole note, whether or not sync is built (section 5).

### Decisions for Arjun

1. **Which checkboxes are tracked?** Recommended: only those the user adds. The alternative is to also track every checkbox in daily notes.
2. **When a tracked line is deleted from its note, what happens to the todo?** Recommended: it stays in Todo as an ordinary item. The alternative is to dismiss it to the archive. We can't tell a user's deletion from an agent rewriting the note, and a leftover item costs less than a lost one.
3. **Is a visible `^t8k2m4q9z` in the raw file acceptable?** Our editor will hide it, and Obsidian treats it as a block id. Other markdown viewers show it as text.

## 1. Goals and limits

Goals:
- Edit or complete a tracked item from the note, Todo, or another editor, and see it on both sides.
- Both files stay readable markdown.
- No loops, no silently lost edits, no added delay while typing.

Not in the first version:
- Automatic tracking, including meeting action items.
- Nested checkboxes as Todo steps. Each checkbox is tracked on its own, as a top-level item.
- Notes linked to a Google Doc, since the id would be pushed into the Doc.
- Anything in Spaces. It shares `markdown-editor.tsx`, so the new editor behavior is an option that only the Brain page turns on.

## 2. Identity

### What survives our editor

I mounted the real `MarkdownEditor`, typed one character in a different paragraph, and read back what it would save:

| In the note | Saved as |
|---|---|
| `- [ ] call Sam due:2026-12-30 !1 <!-- id:t8k2m4q9z -->` | `- [ ] call Sam due:2026-12-30 !1` (**id lost**) |
| `- [ ] call Sam due:2026-12-30 !1 ^t8k2m4q9z` | unchanged |
| `- [ ] call Sam from:[Re: Q3](gmail_sync/1.md)` | unchanged |
| `- [ ] ask [[People/Ada\|Ada]] ~~old~~` | `- [ ] ask [[People/Ada.md\|Ada]] old` |

The editor rebuilds the whole file on each save, and its serializer (`nodeToText`) only knows text, wiki links and line breaks. A T1-style comment would vanish on the first edit anywhere in the note. The last row matters too: saves can reformat a line, so sync must compare parsed fields, never raw bytes.

### Options

| | Survives our editor | Survives moves and edits | Clean raw file |
|---|---|---|---|
| **`^id` at the end of the line** (chosen) | yes, even without editor work | yes | short visible suffix |
| `<!-- id -->` | only after an editor change | yes | hidden when rendered |
| Text hash or line/AST position | yes | no: any edit or inserted line breaks it | yes |

`^id` also fails safely: a build without the editor change shows a few extra characters but loses nothing.

### What each side stores

```markdown
knowledge/Projects/Lease.md
- [ ] call Sam about the lease due:2026-12-30 !1 ^t8k2m4q9z

todo.md
- [ ] call Sam about the lease due:2026-12-30 !1 from:[Lease](knowledge/Projects/Lease.md) <!-- id:t8k2m4q9z -->
```

| Field | Synced | Lives in |
|---|---|---|
| Text, checked, `due:`, `!priority` | yes | both |
| `snooze:`, receipts, agent thread, order, steps | no | Todo only |
| `from:` (which note) | maintained by sync | Todo only |

An item is tracked when it is in `todo.md`, its source is a `knowledge/` note, and its id is on a checkbox there. The files themselves hold the links. One small sidecar, `todo/note-links.json`, holds the last agreed fields per id.

The id is the join, so the source needs no `#id`. The path only says where to look first.

**Paths need encoding.** `todoSource()` (`packages/shared/src/todo.ts`) rejects targets containing spaces or parentheses, which note names often have. The token must percent-encode the path, and whatever opens a source must decode it.

### Lines that move or lose their id

- **Moved within a note:** found by id; nothing to do.
- **Moved to another note, or the note renamed:** the id turns up at the new path and `from:` is updated. The watcher reports a rename as delete plus create, so a missing id gets a 2-second grace period, then a search of the vault, before it counts as gone.
- **Id dropped, for example by an agent rewriting the note:** if exactly one checkbox without an id in that note has the same text, it gets the id back. Otherwise the line counts as deleted.
- **Line copied:** the first match keeps the id, preferring the note in `from:`. The other copy is untracked. The editor drops an id on paste if the note already has it.

## 3. How sync runs

### Where

The engine goes in `packages/core/src/todo/note-sync.ts` and starts from `boot/services.ts`, next to the `todo.md` watcher.

By default core runs in a child `rowboat-server` process. `workspace:writeFile` and every `todo:*` call run there, and `withFileLock` only works within one process, so the engine must run there too.

**That means it can't read the B3 note index.** The index the app uses lives in the Electron main process (`knowledge:noteIndex` is not a server channel). A second full index in the child would cost memory for one small need. Instead we share B3's approach: a pure line scanner in `packages/shared`, and one file read per watcher event. Tracked checkboxes also stay out of `NoteEntry`, which is sent to every window.

### Triggers

| Trigger | Source | Wait |
|---|---|---|
| A note changed | the workspace watcher, in the same process | 250 ms per path, on top of the watcher's own settling |
| Todo changed | `todoBus` `list_changed`, which covers app edits and outside edits to `todo.md` | 50 ms |
| App start | compare every tracked item once | none |

### One pass

For each affected id, with `base` = last agreed fields:

1. Read the note line and the todo item.
2. For each synced field, compare both sides with `base`:
   - one side changed: copy that value to the other;
   - both changed to the same value: nothing to copy;
   - both changed differently: **the note wins**, and the overwritten Todo value is logged.
3. Write the note line, then the todo item, then `base`.

Checked state can never conflict: it has two values, so if both sides moved away from `base` they agree.

Each write is a read-change-write of one line under that file's lock. It first checks that the fields still match what step 1 read; if not, the id is queued again. The two locks are never held together, so they can't deadlock.

Note writes use `updateTextFile(path, fn)`, which step 1 adds: it reads, changes and writes under the lock `writeFile` takes. Sync must also schedule the version-history commit that `writeFile` does.

### Why it can't loop

- **Echo:** our write to the note fires the watcher. Note, todo and `base` are now equal, so nothing is written.
- **Crash between writes:** if one side was written, the next pass sees one changed side and finishes the job. If both were, it only updates `base`.
- **Reformatting:** the editor may normalize text we wrote. That is copied to Todo once and is then stable. A test must cover this.
- **Lost `note-links.json`:** the note's values are used, except that an item checked on either side stays checked.

## 4. What each action does

| Action | Result |
|---|---|
| Toggle or edit in Todo | Note line updated. Toggling a parent also updates any tracked steps under it. |
| Toggle or edit in the note, Obsidian, or by `git pull` | Todo updated |
| Snooze in Todo | Note unchanged |
| Dismiss, remove or "Clear done" in Todo | Tracking stops; the note line stays as it is |
| Restore from the archive | Tracking resumes if the id is still in the note. The restored item is unchecked, so the note is too. |
| Line or note deleted | Tracking stops; the todo stays without `from:` (decision 2) |
| Older note version restored | Counts as a note edit, so it can reopen an item |
| `@rowboat` typed into a tracked note line | Text syncs, but **no agent run starts**. Runs start only from Todo. |

## 5. Editing a note while Todo changes it

This is the hard case, and it goes wrong today. Three facts from `use-file-editor.ts`:

- Autosave writes 500 ms after typing stops and passes no `expectedEtag`, so it overwrites whatever is on disk. `workspace.writeFile` already supports that check.
- If the open note has unsaved edits when the file changes on disk, the reload is skipped.
- `saveTabMarkdown` also writes with no check.

With sync added and nothing else changed:

```mermaid
sequenceDiagram
    participant E as Note editor
    participant N as Note file
    participant S as Sync
    participant T as Todo
    E->>E: user is typing (unsaved)
    T->>S: item completed
    S->>N: line becomes [x]
    N-->>E: changed on disk, ignored (unsaved edits)
    E->>N: autosave writes the old [ ]
    N->>S: note now says [ ]
    S->>T: item reopened
```

The user completes a todo and it reopens a second later.

**Fix, which ships first:**

1. Keep the file's text and etag from each read and write, and pass the etag as `expectedEtag` on every note save. Saves run one at a time.
2. On a mismatch, re-read the note and do a three-way merge by line: the text the editor started from, the editor's text, and the file. Edits that only one side made are all kept, including two that meet at a line boundary, such as typing on the last line while an agent appends after it. Frontmatter is merged apart from the body.
3. If both changed the same line, the user's version wins. A line the editor only re-spaced on save doesn't count as the user's edit.
4. Save the result with the new etag, and put it into the open editor by replacing only the blocks that differ. The caret stays with its text, and undo skips the change.

This replaces the first draft, which merged only tracked checkboxes. That would have fixed nothing until sync existed.

For sync it means a checkbox completed in Todo reaches a note that is being edited, unless the user is editing that same line. Then the note's line wins whole, and the todo can reopen. If that matters in practice, step 3 can merge tracked lines field by field.

**Other writers with the same problem.** `inline_tasks.ts` read a note, ran an agent, then wrote back the old body with no lock. It now finds the task again in the note as it is when the agent finishes; if the task was removed or reworded, the result is dropped. `version_history.ts` now restores under the lock, and first commits what it is about to replace.

**Todo's side** already copes: edits go one item at a time, and refetches wait while edits are pending (`todo-view.tsx`).

**External edits.** The watcher waits for a file to stop changing for 150 ms. A large `git pull` becomes one set of paths, handled in one pass with one `list_changed` at the end.

## 6. Interface

New calls, which also need adding to the server's channel list:

| Call | Does |
|---|---|
| `todo:trackCheckbox { path, id }` | Reads the note line with that id and adds the Todo item. Never starts an agent run. |
| `todo:untrackCheckbox { id }` | Dismisses the item to the archive; the note line stays |

No new events: `todo:events` and `workspace:didChange` carry everything.

In the editor:
- `^t…` becomes a hidden attribute on the task item. It is not copied when Enter splits the line.
- "Add to Todo" appears on the checkbox, in `/` and in ⌘K. It sets the id, saves the note, then calls `todo:trackCheckbox`. A small mark shows the line is tracked.
- Export and search snippets strip the id.

## 7. Performance

Measured on a synthetic vault: 5,000 notes, 5.5 MB, 20,000 checkboxes, 400 of them tracked. Median of 7 runs in Node, with the text already in memory.

| | Time |
|---|---|
| Scan every note for tracked checkboxes | 5.5 ms |
| B3's `parseNote` over the same notes, for scale | 37.8 ms |

The 400 tracked records are 30 KB as JSON. Disk reads are not included in these timings.

- **Typing:** no new work per keystroke. The merge runs only when a save finds the file changed.
- **Saving a note:** one extra read and scan of that note, in the child process.
- **Start:** reads only notes named by tracked items. The full vault is read only to find a missing id.
- **IPC:** at most one `list_changed` per pass. This matters because each one makes Todo refetch the list, archive, sessions and a conversation per agent item.

The implementation should add a benchmark beside `note_index.bench.test.ts`: one save with 400 tracked items, and a 1,000-file change.

## 8. Build order

1. **Safe note saves.** Etag on every save, whole-note merge on mismatch, and the two unlocked writers. Useful even if sync is never built.
2. **Scanner and merge.** Pure functions in `packages/shared`, plus path encoding for `from:`.
3. **Sync engine.** Does nothing until something is tracked.
4. **Editor and Todo UI.** The hidden id, "Add to Todo", and the tracked mark, with screenshots and the 600px / 150% zoom check from the charter.

Tests that must pass before step 4 ships:
- The sequence in section 5, for both a focused and a background note.
- Random edits to both sides always settle, and a second pass writes nothing.
- A crash after each of the three writes recovers.
- Rename, move between notes, duplicate line, dropped id, and deleted note.
- The editor round trip from section 2.

## Found along the way

These exist today, whether or not we build sync:
- Saving a note removes `~~strikethrough~~` and HTML comments.
- A list mixing plain bullets and checkboxes gains an empty `- [ ]` at the top when saved.
