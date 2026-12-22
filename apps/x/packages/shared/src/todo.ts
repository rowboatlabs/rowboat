import z from 'zod';

// ---------------------------------------------------------------------------
// Todo (the home to-do list)
// ---------------------------------------------------------------------------
//
// One rolling markdown file at `~/.rowboat/todo.md` shared between the user
// and @rowboat. Everything durable lives in the file — there is no sidecar
// state. GFM task lines are items; typing `@rowboat` in a
// line delegates it; when a run finishes, the agent's outcome is appended as
// an indented "receipt" line under the item:
//
//   - [x] @rowboat research pricing models
//     - → [Pricing research](knowledge/Topics/pricing.md) — 9 tools compared
//   - [ ] @rowboat draft replies to investor emails
//     - → needs you: reply to Maya first, or wait for the call?
//
// Each line ends with a stable id in an HTML comment, after any metadata
// tokens, all of which markdown renderers hide or show as plain text:
//
//   - [ ] call Sam due:2026-12-22 !1 <!-- id:t8k2m4q9z -->
//
// (2026-12-21, Brain & Todo sprint T1: the id replaced the normalized line
// text as `key`, so renaming an item keeps its agent thread and two items
// with the same text no longer collide. Lines without an id — hand-written,
// or from before T1 — get one the first time core reads the file. Archived
// items from before T1 keep their text key.) Completed items are archived
// to `todo/archive/<YYYY-MM>.md` with receipts intact.
//
// Ephemeral run state (working spinners) is never written to the file — the
// renderer overlays it from push events.
//
// Hand-written types — single source of truth (see live-note.ts for why we
// don't `z.infer` here).
// ---------------------------------------------------------------------------

/** A link inside a receipt — exactly one of `path` (workspace-relative) or
 * `url` is set. */
export type TodoLink = {
    label: string;
    path?: string;
    url?: string;
};

/**
 * Receipt kinds:
 * - `result`   — what the agent did, with links to the work products
 * - `question` — the agent needs the user ("needs you: …"); box stays open
 * - `error`    — the run failed ("failed: …"); box stays open
 */
export type TodoReceiptKind = 'result' | 'question' | 'error';

export type TodoReceipt = {
    kind: TodoReceiptKind;
    /** Summary / question / error text, without the arrow marker or links. */
    text: string;
    links: TodoLink[];
};

/** Priority token on a line: `!1` (highest) to `!3`. */
export type TodoPriority = 1 | 2 | 3;

export type TodoItem = {
    /** The item's identity for runs, sessions and push events: its stable id
     * (`t` + 8 base-36 chars, from `<!-- id:… -->`). An archived item from
     * before ids has its normalized line text instead (sub-items scoped as
     * `<parent text> :: <sub text>`). */
    key: string;
    /** Line text after the checkbox (includes any @rowboat mention), without
     * the trailing metadata tokens, provenance marker and id. */
    text: string;
    /** `due:YYYY-MM-DD`, or `due:YYYY-MM-DDTHH:mm` with a local time
     * (2026-12-22, sprint T5; day-only tokens read as before). */
    due?: string;
    /** `snooze:` in the same two forms — in Upcoming until then, back in
     * Today from then on. */
    snoozeUntil?: string;
    /** `!1`–`!3` token. */
    priority?: TodoPriority;
    checked: boolean;
    /** True when the text mentions @rowboat. */
    delegated: boolean;
    /** True when the planner suggested this item ("(via rowboat)" marker on
     * the line). Proposed items never self-start — the user's go is the run
     * chip. */
    proposed?: boolean;
    receipts: TodoReceipt[];
    /** Sub-items — one level only; a sub-item's children are always empty.
     * Each is a full item: own thread, receipts, delegation. */
    children: TodoItem[];
};

/** A due or snooze value: a local day, `YYYY-MM-DD`, or a day and a local
 * time, `YYYY-MM-DDTHH:mm` (2026-12-22, sprint T5). Anything else — a
 * malformed or impossible date — is not a token and stays line text. */
export function isTodoDate(value: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(y, mo - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return false;
    return m[4] === undefined || (Number(m[4]) < 24 && Number(m[5]) < 60);
}

/** The day of a due or snooze value. */
export function todoDateDay(value: string): string {
    return value.slice(0, 10);
}

/** The `HH:mm` time of a due or snooze value, or null for a whole day. */
export function todoDateTime(value: string): string | null {
    return value.length > 10 ? value.slice(11, 16) : null;
}

/** An item's metadata as the tokens that end its line in todo.md
 * (` due:2026-12-22 snooze:2026-12-21 !1`), or '' — what an inline edit
 * shows after the text so the tokens can be changed by typing. */
export function todoTokenSuffix(item: Pick<TodoItem, 'due' | 'snoozeUntil' | 'priority'>): string {
    let s = '';
    if (item.due) s += ` due:${item.due}`;
    if (item.snoozeUntil) s += ` snooze:${item.snoozeUntil}`;
    if (item.priority) s += ` !${item.priority}`;
    return s;
}

/** The file, block by block: task items (with their receipts) plus every
 * other line preserved verbatim so hand edits survive round-trips. */
export type TodoBlock =
    | { kind: 'item'; item: TodoItem }
    | { kind: 'raw'; text: string };

export type TodoList = {
    blocks: TodoBlock[];
};

/**
 * One bubble in the compact conversation view of an item's session — derived
 * from the session's turns (each turn's user message + the agent's final
 * reply), never stored. `error` kind marks failed/stopped turns.
 */
export type TodoChatBubble = {
    role: 'user' | 'rowboat';
    text: string;
    kind?: 'error';
    /** todo-report links from the turn — the artifacts, as buttons. */
    links: TodoLink[];
};

/** Push events for the renderer (todo:events channel). `key` identifies the
 * item; `list_changed` means "re-fetch the file". */
export type TodoEventType =
    | { type: 'run_start'; key: string }
    | { type: 'run_complete'; key: string; summary?: string }
    | { type: 'run_error'; key: string; error: string }
    /** A live run is waiting on the user (permission approval) — ephemeral,
     * cleared by the next run_complete/run_error for the key. */
    | { type: 'attention'; key: string; message: string }
    | { type: 'list_changed' };

export const TodoLinkSchema = z.object({
    label: z.string(),
    path: z.string().optional(),
    url: z.string().optional(),
});

export const TodoReceiptKindSchema = z.enum(['result', 'question', 'error']);

export const TodoReceiptSchema = z.object({
    kind: TodoReceiptKindSchema,
    text: z.string(),
    links: z.array(TodoLinkSchema),
});

export const TodoItemSchema: z.ZodType<TodoItem> = z.lazy(() => z.object({
    key: z.string(),
    text: z.string(),
    due: z.string().optional(),
    snoozeUntil: z.string().optional(),
    priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    checked: z.boolean(),
    delegated: z.boolean(),
    proposed: z.boolean().optional(),
    receipts: z.array(TodoReceiptSchema),
    // Depth (one level) is enforced by the parser, not the schema.
    children: z.array(TodoItemSchema),
}));

export const TodoBlockSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('item'), item: TodoItemSchema }),
    z.object({ kind: z.literal('raw'), text: z.string() }),
]);

export const TodoListSchema = z.object({
    blocks: z.array(TodoBlockSchema),
});

export const TodoChatBubbleSchema = z.object({
    role: z.enum(['user', 'rowboat']),
    text: z.string(),
    kind: z.literal('error').optional(),
    links: z.array(TodoLinkSchema),
});

export const TodoEvent = z.discriminatedUnion('type', [
    z.object({ type: z.literal('run_start'), key: z.string() }),
    z.object({ type: z.literal('run_complete'), key: z.string(), summary: z.string().optional() }),
    z.object({ type: z.literal('run_error'), key: z.string(), error: z.string() }),
    z.object({ type: z.literal('attention'), key: z.string(), message: z.string() }),
    z.object({ type: z.literal('list_changed') }),
]);
