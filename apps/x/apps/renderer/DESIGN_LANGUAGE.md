# Rowboat Design Language

Rowboat's visual language: what each surface, ink and hue is for, and the measurements
and components built from them. The values themselves live in one file, the theme
(`src/styles/theme.css`); this document never repeats them.

The language in one paragraph: **a quiet, macOS-native surface.** A warm grey ground
for the window, white paper where things are read, near-black ink, generous whitespace,
soft 8–24px radii, hairline borders instead of shadows (shadows are reserved for floating
things), the system font everywhere, and exactly one accent — blue — used only for links,
focus, and toggles. Black is the primary action color, not blue. Density comes from
restraint, not compression.

---

## 1. The theme

Every colour, font, size, corner and shadow the renderer draws comes from
`src/styles/theme.css` (2026-12-07, "consistent-ui" in rowboat). A component names a **role** — `bg-muted`, `text-success`,
`var(--ground)` — and never a value, so changing the look is an edit to that one file.
`src/theme.test.ts` fails on a hex value, a colour function, a Tailwind palette class
(`bg-red-500`, `text-neutral-400`, `bg-white`), a named colour, a faint fill mixed from
the ink (`bg-foreground/5`), a font stack or a font size written anywhere else, and
names the file and line.

### 1.1 How it is built

It is the standard Tailwind v4 and shadcn setup in one file (2026-12-07, "standardise
setup" in rowboat): the renderer's only `@import "tailwindcss"` (`App.css` imports the
theme first), and the CSS file `components.json` names, so `npx shadcn add` writes a new
component's colours into it. Top to bottom:

0. **Tailwind.** The import; `dark:` keyed to the app's `.dark` class, not the OS, so the
   app can be light on a dark Mac; and Tailwind's default palette removed
   (`--color-*: initial`), so `bg-red-500` builds nothing.
1. **The palette.** The literal values, one block per appearance: light (`:root`) and
   dark (`.dark`), exactly as shadcn's CLI finds them. Only here may a value be written.
   Some entries are steps of others (the fills are mixes of ground into paper), so moving
   one value moves its family.
2. **Shared roles.** The names the rest of the app uses — shadcn's (`--card`, `--primary`,
   `--sidebar`, …) and ours — written in terms of the palette. Declared on `.dark` as well
   as `:root`, so a subtree can be forced dark (below).
3. **Tailwind's names.** The type, corner and shadow scales, and each role as a utility
   (`bg-ground`, `text-ink-secondary`, `border-input`), with opacity modifiers for washes
   of a hue (`bg-destructive/10`). Streamdown's own markup names a few palette steps
   (`bg-red-50`, `bg-black/10`); the theme defines just those, as steps of roles.
4. **Base styles.** The page's background and ink, borders, scrollbars.

### 1.2 The roles

**Surfaces** — the layers, back to front.

| Role | Used for |
|---|---|
| `ground` | The window: rails, the title bar, panels. The sidebar's `sidebar` is this |
| `ground-soft` | A second rail beside the first (a space's topics, the browser's tabs) |
| `background` | Paper: where things are read — the chat, a document, the Spaces sheet |
| `raised` (`card`, `popover`) | What floats: menus, popovers, dialogs, settings cards |

**Fills** — on paper, steps toward the ground, so they share its warmth.

| Role | Used for |
|---|---|
| `muted` (`secondary`) | Recessed things: fields, search boxes, the segmented-control track, code chips, a thread's band, secondary buttons |
| `fill-soft` | A faint fill at rest: the composer before you type |
| `chip` | The selected option on a `muted` track: a segmented control, a pill filter |
| `accent` | Hover wash on rows, icon buttons, list items |
| `selected` (`sidebar-accent`) | Selected row, active chip, pressed state |
| `scrim` | Dims what's under a modal or a sheet |
| `scrim-strong` | Behind a photo or a video in a lightbox, which wants the dark |
| `flash` | The row a jump or a link lands on, for a moment |
| `content-paper` | Someone else's page shown as it was made (an email's HTML): white in both appearances |

Hover and selection are translucent ink, so they work on any surface; fills are opaque,
so a sticky band hides what scrolls under it. Don't invent a grey from the ink
(`bg-foreground/5`, `color-mix(… var(--foreground) 5% …)`) for a fill: that grey is
neutral, and on a warm theme it reads cool beside everything else. It is how the Spaces
header came to mismatch its rail.

**Ink**, strongest first: `foreground` (body text, titles), `ink-secondary` (icons,
secondary text), `muted-foreground` (placeholders, timestamps, section labels, shortcut
hints), `ink-faint` (disabled), `primary-foreground` (on a `primary` button). On a solid
hue fill — a red badge, a coloured avatar — text is `on-color`; on `warning`, whose dark
value is a light amber, it is `warning-foreground`.

Tertiary ink is small text, so it holds 4.5:1 where it is read: on paper, ground and
`muted` in the light, on paper and `raised` in the dark. Hover and selected stay a visible
step apart (2026-12-07, "theme contrast" in rowboat).

**Lines**: `border` (hairlines: card outlines, dividers, popover rings), `input` (control
borders: outline buttons, dropdown triggers), `ring` (keyboard focus only).

**Hues** — each has one job, and its own light and dark value, so a component never
writes a `dark:` variant for colour.

| Role | Job |
|---|---|
| `link` | Links, file links, toggles-on, focus. **Never buttons** — primary actions are black (`primary`) |
| `success` | Done, online, added (`+N`) |
| `destructive` | Errors, removals (`-N`), destructive actions, attention dots |
| `warning` | Needs attention, needs you |
| `progress` | An agent or a run at work |
| `voice` | Live voice: listening, speaking |
| `pointer` | The assistant's laser pointer drawn over your screen |
| `identity-1` … `identity-8` | One hue per person or agent, picked by a hash of their id (`avatarIndex`, `lib/spaces-presentation.ts`): avatars, the huddle orb, agent faces. Deep enough for white initials at 4.5:1. As text (a name, a speaker), `identity-N-ink`, which lightens toward the ink in the dark |
| `chart-1` … `chart-5`, `--graph-*` | Data: chart series, the space graph's kinds of node |
| `--stream-*` | Spaces' own dialect (§6, Spaces) |

**Elevation** is Tailwind's `shadow-*` names, set in the theme per appearance (§4). A
shadow of its own shape mixes `--shadow-color`, which stays black in the dark (the ink
does not). **Bubble**: `--bubble` / `--bubble-foreground`, the user's chat
message.

### 1.3 Using it

- **Name the role by what the thing is, not by the value you want.** An error message is
  `text-destructive`, a search field is `bg-muted`, a hover is `hover:bg-accent`.
- **Ink is one of the four, never faded** (2026-12-11, "theme hygiene" in rowboat). Words
  are no fainter than `muted-foreground`; `ink-faint` is for disabled things and for
  glyphs that carry nothing to read (a chevron, a `·` between two facts). `src/theme.test.ts`
  fails on `text-foreground/80`, `text-muted-foreground/50` and their kind, and on a
  stylesheet's `color: color-mix(… var(--foreground) 55% …)`.
- **A stylesheet sits beneath the markup** (2026-12-11, cascade layers). The order, lowest
  first: Tailwind's `theme` and `base`; `vendor`, a library's CSS (FullCalendar, xterm),
  imported from a stylesheet with `layer(vendor)`; `components`, every stylesheet of ours;
  Tailwind's `utilities`, so a `className` wins; `overrides`, only for a rule that must beat
  it (classes a library writes into its own markup, a shadcn component restyled for one
  screen, the kit's Reveal hiding a control), with a comment saying why. Every stylesheet
  states the order first. Where a stylesheet and the markup would both style one thing,
  delete one of them; to vary a role for one surface, set its variable
  (`.spaces-topbar-search { --field: … }`). `src/theme.test.ts` fails on a rule outside a
  layer, an `overrides` block with no reason, and a library's CSS imported from code.
  Excalidraw's and the docx editor's CSS stay unlayered, as they reuse Tailwind's class
  names; each says so where it loads.
- **A stylesheet styles only what something draws.** `src/theme.test.ts` fails on a class
  no source file names, unless a library adds it (tiptap, Excalidraw, KaTeX: listed in the
  test).
- **Always-dark things** (a call's stage, a lightbox over a photo, an overlay on the
  screen) put `dark` in their root's className. Every role inside then resolves to the
  dark palette; nothing hand-picks a dark grey. Nothing is forced light: a page that is
  white in either appearance (a slide, an HTML preview, a QR code) is `bg-content-paper`.
- **Dark-only styles** use `dark:`, which follows the app's theme, not the OS.
- **APIs that need a resolved colour** (a canvas, xterm) read the role at runtime:
  `getComputedStyle(el).getPropertyValue('--role')`. CodeMirror themes and inline styles
  take `var(--role)` directly.
- **Not the app's colours** — a third-party logo, a user's document (slides, a
  spreadsheet's cells), artwork — stay literal. Their file is listed with its reason in
  `EXEMPT` in `src/theme.test.ts`; a file goes there only if all its remaining colours are
  of that kind.
- **No role fits?** Add one to the theme — a palette entry for each appearance, a shared
  role if it is an alias, a Tailwind line — and a row here. Don't define a local
  variable with a value in a component's stylesheet.

### 1.4 Changing the look

- **A colour** — edit its palette entry in both appearance blocks. Everything that names
  the role follows, including the fills and shadcn names built from it.
- **The warmth of the greys** — `--ground` sets it: the rails take it directly and the
  fills are mixes of it into paper.
- **A new appearance** (a high-contrast or a branded theme) — a new block with every
  palette entry, under a class beside `.dark`, and that class added to the shared-roles
  selector. Nothing outside the file changes.
- **A shadcn component** — `npx shadcn add <name>` from `apps/x/apps/renderer`. Colours
  it brings land in the palette blocks and `@theme inline`; existing values are kept.
  A name the shared roles already map (such as `--sidebar`) lands as a dead copy, and
  the test names it so you delete it.
- **Windows the desktop paints before their page loads** (`apps/main/src/main.ts`,
  `huddle-window.ts`, `meeting-popup.ts`) can't read CSS; their `backgroundColor` mirrors
  `--background` by hand.
- **The phone** has its own theme file, `apps/mobile/src/theme/colors.ts` (React Native
  can't read CSS); keep its names and values in step with this one.

---

## 2. Typography

**The system font is the identity** (SF Pro on macOS). Do not load a webfont for UI.
The stacks are the theme's: `--font-ui` and `--font-code` (`font-sans` and `font-mono` in
Tailwind). Nothing else writes a `font-family`, except a document that carries its own
fonts (slides).

**Sizes are one scale, in the theme** (2026-12-07, "fonts" in rowboat). Tailwind's own size
names are redefined in `src/styles/theme.css`, each to one size and the line height it is
set on, so `text-sm` means the same thing everywhere and a change to it is one line. CSS
names a step with `var(--text-sm)`. The test fails on any other size written in px, rem or
pt; a size relative to its parent (`0.85em`) is free.

`text-base` is the main text, and the other steps sit around it:

| Step | Used for |
|---|---|
| `text-2xs` | Unread counts, keycaps, the initials in a small avatar |
| `text-xs` | Small print: timestamps, section labels, metadata, helper lines under a field |
| `text-sm` | App chrome: rows, menus, buttons, lists. The most common step |
| `text-base` | The main text: messages, chat, inputs, dialogs |
| `text-lg` | Long-form reading: a note, a document; a section's title (`SectionTitle`) |
| `text-xl`, `text-2xl` | Dialog and section titles |
| `text-3xl` | Page titles (`PageHeader`) |
| `text-4xl` and up | Big numbers, a huddle's title, a call's avatar |

`2xs` is ours, below Tailwind's smallest. Small print stays a step below the rows it
describes, so the hierarchy reads. Weights are Tailwind's (`font-medium`,
`font-semibold`); there is no step between them.

Numerals: `font-variant-numeric: tabular-nums` on diff badges, shortcuts, and any column
of digits. Section labels are **not** uppercased — sentence case at tertiary ink instead
of small caps.

---

## 3. Spacing, radius, size

Base-4 spacing scale: `2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64`.

### Radii

Corners are Tailwind's `rounded-*` names, set in the theme (2026-12-07, "corners and
shadows" in rowboat): every step a fixed offset from one base, `--radius`, so changing it
makes the whole app rounder or squarer. CSS names a step with `var(--radius-md)`. The
test fails on a radius written in px or rem, and on plain `rounded`, which is Tailwind's
own fixed value: name `rounded-xs`.

| Step | Used for |
|---|---|
| `rounded-2xs`, `rounded-xs` | Checkboxes, tiny chips, inline code, keycaps |
| `rounded-sm` | Small controls, filetype badges |
| `rounded-md` | Buttons, nav row selection pill, menu rows. The most common step |
| `rounded-lg` | Inputs, dropdown triggers, cards in a list |
| `rounded-xl` | Settings group cards, the Spaces sheet |
| `rounded-2xl` | Popovers, menus, dialogs |
| `rounded-3xl`, `rounded-4xl` | The composer, the user's bubble |
| `rounded-full` | Avatars, toggles, pills, the send button |

A corner inside another, inset by a padding, may be `calc(var(--radius-lg) - 4px)` so
the two curves stay concentric.

### Key metrics

- **Sidebar**: 300px wide. Row height 36px, radius 8, padding `0 10px`, icon–label gap 10px, icon 18px. Section label: 13px tertiary, `24px` above / `8px` below, left-padded 10px to align with row labels. Nested chat rows indent 28px.
- **Title bar**: `h-10`, `0 16px` padding, title 14/500 with 8px gap to its icon.
- **Pane bars**: 56px (`--rowboat-header`) under the title bar, 48px (`--rowboat-subheader`) for a split pane under that; see `PaneHeader`.
- **Page column**: `max-w-5xl` (`narrow`: `max-w-3xl`), `px-4 sm:px-8`, the title `pt-8 sm:pt-10` from the pane's top; see `Page`.
- **Chat column**: max-width 820px centered, `0 24px` padding, 28px between messages.
- **User bubble**: padding `10px 16px`, radius 22px (reads pill at one line), max-width 75%, right-aligned.
- **Composer**: max-width 800px, radius 24, padding `14px 16px 12px`, two rows (input, then controls), send button 36px circle.
- **Popover**: width ~320px, radius 18, padding 8px, row height 40px, row radius 8, row padding `0 10px`, icon–label gap 10px.
- **Settings**: content max 720–1000px, page title then 32px, group card radius 14 + hairline border, rows `16px 20px` padding, min-height 64px, title/description gap 4px, hairline between rows optional (padding alone separates within a card).
- **Buttons**: see §6, Buttons.
- **Toggle**: 40×24, knob 20px, 2px inset.

---

## 4. Elevation

Borders do the everyday separating; shadows are reserved for things that lift or float.
They are Tailwind's `shadow-*` names, set in the theme for each appearance (deeper in the
dark), and CSS names them the same way, `var(--shadow-lg)`. The test fails on plain
`shadow`, Tailwind's own fixed value: name `shadow-sm`.

| Step | Used for |
|---|---|
| `shadow-2xs`, `shadow-xs` | A hairline lift: a toggle's knob, a chip on a track |
| `shadow-sm` | A small lift: a selected tab, a card that can be dragged |
| `shadow-md` | The composer, soft cards, the scroll-to-bottom button |
| `shadow-lg` | What floats over the page: popovers, menus, toasts |
| `shadow-xl`, `shadow-2xl` | Dialogs and sheets |

From `md` up each carries a hairline ring, so a floating surface needs no border.
Settings cards and the environment panel's neighbors get **no** shadow — hairline only.
Inset rings and focus halos are borders, not elevation; they stay `box-shadow` of their
own shape.

---

## 5. Iconography & details

- **Icons**: Lucide, 1.5px stroke, round caps/joins. 18px in nav and popover rows, 16px for inline message actions, 20px only in the top bar. Default color `ink-secondary`; `foreground` when the row is selected.
- **Message actions** (copy / feedback / share): 16px icons at `muted-foreground`, hover to `ink-secondary` + `accent` wash, 28px hit area, appear under the last assistant message.
- **Drag handle**: 36×5px pill, `input`, centered.
- **Keyboard shortcuts** (2026-12-12, "controls"): one registry, `shortcuts` in `@x/shared`,
  which the menu bar's accelerators, the command palette's labels and the renderer's
  bindings all read. A shortcut on the whole window is bound with `useShortcut(id, …)`
  (`hooks/use-shortcut.ts`): ⌘ or Ctrl is "mod" everywhere, only the label differs, and it
  stands back for a key already handled. Shown with `Keys` (`components/keys.tsx`), the
  app's one keycap, or `shortcutLabel(id)` as text in a row. `src/kit.test.ts` fails on a
  window chord bound by hand, an accelerator written into `menu.ts`, and a `<kbd>` drawn by
  hand; a chord that belongs to one open thing (a spreadsheet's ⌘F) says so in an
  `Exception`.
- **Diff badge**: 13px tabular, `+N` success / `-N` danger, 6px gap.
- **File link**: inline-flex, 6px gap: 14px filetype badge (blue rounded-4 square, 9px 700 white "TS") + `link` link text. Hover: underline.
- **Avatar**: 28px circle, `bubble` fill, 11px/600 white initials.
- **Activity glyph**: 14px git-branch icon in `progress` at the right edge of chat rows with agent activity; `destructive` dot variant for attention.

---

## 6. Components

### The kit

App code takes its UI from `src/components/kit/` and nowhere else (2026-12-07,
"standardised components" in rowboat): `@/components/kit/button`, `…/dialog`, `…/toast`.
The kit is our names for what the app uses; what sits underneath — shadcn's
`src/components/ui/`, and Radix, cmdk and sonner under those — is its implementation, so
it can change in one place, and `npx shadcn add` or an update to it never changes what
the app sees. `src/kit.test.ts` fails on an import of `components/ui/` or one of those
libraries anywhere else, and on a kit export nothing uses.

- **A kit module exports only what the app uses.** It starts as a re-export of the shadcn
  parts in use; when the app needs a variant or a behaviour, the kit component grows it,
  not the call site.
- **One piece, one component.** Where the app has built the same thing by hand in several
  places, the kit gets one, and the copies move onto it. So far (2026-12-08):
  `SearchField` (`kit/search-field`), every search box in the app, `sm` in toolbars,
  pickers and headers and `md` on pages and in dialogs; and `Segmented`
  (`kit/segmented`), every one-of-a-few choice: page filters, view switches, the title
  bar's Spaces | Local. The test fails on a search box or a segmented track built by
  hand. A search inside a command menu (the model and branch pickers) is the menu's own
  input, not a SearchField.
- **Tests mock the kit**, not the module underneath it, except a library mocked for what
  it does (sonner's toast).
- **Failures say so** (`@/lib/say-failed`, 2026-12-11): when something a person does
  fails (saving, sending, renaming, deleting, restoring), `sayFailed(what, err)` or
  `.catch(failed(what))` toasts what failed ("Could not save the note") with the error's
  own words under it, and keeps the error in the console. A write left quiet on purpose (a
  window's remembered size, a mark-as-read the next sync settles) says why in a
  `Best effort:` or `Quiet:` comment inside its catch. `src/kit.test.ts` fails on a catch
  around a call that changes something and does neither. A write nobody caught at all is
  said by a backstop in the main window ("That did not work", with the error's words);
  name the action with `sayFailed` where it is known. The error's words are the handler's,
  without Electron's "Error invoking remote method …" wrapper.
- **One toast** (`kit/toast`, 2026-12-10): sonner's API (`toast`, `toast.success`,
  `toast.error`, a description, an action, an id), with one rule added: a notice whose
  words are text and that has no id of its own replaces one showing with the same kind
  and words, instead of stacking a second. A plain notice is `toast(…)`, never
  `toast.info` for no reason. A test mocks it with
  `vi.mock('@/components/kit/toast', () => import('@/test/toast'))` and reads
  `toastsShown()`.

### Buttons

Every button in the app is one of five, from `@/components/kit/button` (2026-12-08,
"standardise button look and feel" in rowboat). A button takes its look from its
`variant` and `size`; `className` carries layout only (margins, position, width, flex,
visibility), and `src/kit.test.ts` fails on a raw `<button>` or a restyle through
`className`. All default to `type="button"`. Sizes below are at a 16px root; the app's
17px root makes them about 6% larger.

| Component | For | Variants · sizes |
|---|---|---|
| `Button` | A text action, with an optional icon | `default` (black, the primary action), `secondary` (filled grey), `outline` (bordered), `ghost` (quiet, `ink-secondary`), `destructive` (red fill), `destructive-ghost` (red text, red wash on hover), `overlay` (floats over content that scrolls under it: "Jump to latest"). `xs` 24 / `sm` 28 / `default` 32 / `lg` 36 at 13 / 13 / 15 / 15px; `xl` 48 at 17px for the one action a screen is for (onboarding's sign-in, starting a huddle). `pill` for chips and filters |
| `IconButton` | An icon alone | A required `label` (its accessible name). `ghost` (default), `outline`, `secondary`, `default`, `destructive`, `destructive-ghost` (muted, red on hover: a delete ×), `overlay` (on an image or canvas). `xs` 20 / `sm` 24 / `md` 28 / `lg` 32 / `xl` 36 (the composer's send, a floating circle, a call's controls); `round`. A hint in its `tooltip` (the kit's Tooltip), never a native `title` |
| `TextButton` | Inline text that acts, like a link | `link`, `stream` (Spaces' link ink), `muted`, `destructive`, `inherit`. No height or padding; it may set its own text size and weight |
| `RowButton` | A clickable row, list item, picker option or card | `selected`. It owns hover, selected, focus and the radius; the row keeps its own layout, text size and ink |
| `Pressable` | A bespoke surface whose look is its content: a call control, a colour swatch, a calendar cell, a file card | Only the focus ring. Each one says why with an `Exception (kit/button): …` comment just above it |

- **Toggles** say so with `aria-pressed`, radios with `aria-checked`; ghost and outline
  buttons show the `selected` wash from either, and keep it on hover, as a selected row does. A call's controls instead switch variant
  with their state (red while muted), and their label changes with it.
- **A send button** is grey (`secondary`) until there is something to send, then `default`.
- **Status shows on the icon**, not the button: an amber refresh icon on "Stale —
  refresh", a green check on "Published", a red square on "Stop recording". The button
  stays standard.
- **Focus** is a 2px `ring` at full strength on every button, at least 3:1 against the page in both themes.

### Inputs

Every place you type or pick is a kit field, from `@/components/kit/input`,
`…/textarea` and `…/select` (2026-12-08, "standardised components" in rowboat). A field
takes its look from its `variant` and `size`; `className` carries layout only, and
`src/kit.test.ts` fails on a native `<input>`, `<textarea>` or `<select>` (a hidden file
picker aside, or an `Exception (kit/field): …`) and on a restyle through `className`.

- **The look**: recessed at rest (`muted`, no border), a hairline (`input`) on hover, and
  paper with a `ring` border while you type; `destructive` border when `aria-invalid`.
  Input, Textarea, NativeSelect, the Select trigger and the search field all wear it.
- **Sizes** match the buttons: `xs` 24 / `sm` 28 / `md` 32 (default) / `lg` 36, at 13 /
  13 / 15 / 15px. A field and a button of a size sit flush.
- **Variants**: `default`; `inline` for a name or title edited in place (it reads as the
  text until hovered or focused, and keeps the text's size); `bare` inside a frame that
  draws the field (the chips of a To line, a composer).
- **Checkbox, Radio, Slider**: the platform's own controls, 16px, in the `primary` accent,
  with the focus ring. The theme sets `color-scheme`, so they (and select menus and
  scrollbars) draw dark in the dark theme.
- **Search field**: the kit's `SearchField`, the field's look with a leading magnifier;
  with `onClear`, an × while there is a query, and Escape clears before it blurs.
- **Toggle**: 40×24 track. Off: `input`. On: `link`. Knob white 20px, 180ms.
- **Segmented**: the kit's `Segmented`: options as 28px chips on the `muted` track; selected gets `chip` + `foreground` 500; unselected `muted-foreground`. An option may carry an icon or a count. The chip slides to the chosen option. A control that lays out its own items (a space's view switcher, which folds into More) builds from the same parts, `segmentedTrack`, `segmentedItem` and `useSegmentedChip` (`kit/segmented-parts`, 2026-12-12).
- **Tabs** (`@/components/kit/tabs`, 2026-12-12): sections of one page or panel. `underline`
  (space settings, the member list, a code thread's sessions, `onBar` in a PaneHeader) or
  `vertical` (an agent's setup), a `count` and an `icon` on a tab. Radix's tabs, so the
  arrow keys, Home and End work. `src/kit.test.ts` fails on a `role="tab"` by hand.
- **Model picker**: ghost text button — name 14/500 `foreground` + variant 14/400 `muted-foreground` + chevron. ("5.6 Terra **Medium** ⌄")

### Badges, counts, cards

From `@/components/kit/badge` and `@/components/kit/card` (2026-12-08, "standardised
components" in rowboat). `className` carries layout only; `src/kit.test.ts` fails on one
built by hand (unless an `Exception (kit/badge|card): …` says why) and on a restyle.

- **Badge**: a short label. `neutral` (muted fill) by default, `outline` for a quiet
  status, `info` / `success` / `warning` / `danger` tinted by meaning, `solid` for the one
  that must be seen, `overlay` (scrim, white ink) on a picture or a video, and `live`
  (voice) and `alert` (danger), solid, for a signal that must stay loud even over a
  picture: sharing your screen, muted, on now. `sm` 16px with
  10px text sits in a line of 13px text; `md` 20px / 11px; `lg` 22px / 13px is a status
  chip of its own. `pill` rounds it fully; a status dot or an icon may lead.
- **Count**: a number in a pill, `solid` / `muted` / `alert`, 16 or 20px, `99+` past its max.
- **Card**: `outline` (the `card` surface and a hairline: paper in the light theme, a step
  up from the page in the dark, so it never sinks inside a dialog) is the everyday card, `soft` (`fill-soft`) a
  quieter group or a preview, `floating` a panel over the page (`popover`, `shadow-lg`,
  `rounded-2xl`, no border), `toolbar` a row of actions that shows on hover (`raised`,
  `shadow-md`, `rounded-lg`: the hover toolbar below). `sm` / `md` pad 12 / 16 and are `rounded-lg` (cards in a
  list); `lg` pads 20 and is `rounded-xl` (a settings group); `none` leaves the padding to
  its rows. `tone` (`info` / `success` / `warning` / `danger`) tints a callout's border and
  fill. `interactive` gives a card that opens something its hover; `lifted` (`shadow-sm`)
  marks one you can drag.
- **Icons** are sized with `size-*`, never `h-* w-*`.

### Pages: headers, titles, empty states, spinners, hints

From `@/components/kit/page` (2026-12-08, "standardised components" in rowboat). Every
page starts the same way and says "nothing here" and "working" the same way.
`src/kit.test.ts` fails on a raw `<h1>`/`<h2>`/`<h3>` (unless an `Exception (kit/page): …`
says why: a huddle's hero title, a heading that is a document's own content), on a
spinning `Loader` icon, and on a native `title` on a kit button. Since 2026-12-10 ("pages
look the same" in rowboat) it also fails on a `PageHeader` outside a `Page`, on a bar over
a pane sized by hand (`border-b` with a fixed height), and on the old `rowboat-header` and
`spaces-pane-header` classes.

- **Page**: every page, on the web and the desktop. The header sits in the page's column
  and stays put; under it a filter row (`toolbar`), then the body. The column is `list`
  (`max-w-5xl`, the default) or `narrow` (`max-w-3xl`: the to-do list, a space's settings),
  `px-4 sm:px-8`, so the title is in the same place on every page of a width. The body
  scrolls (`scroll`), fills the rest of the pane in the column and scrolls itself (`fill`: a
  board, a calendar), or fills it edge to edge (`bleed`: a graph, the org chart).
  **PageColumn** lines a row inside a `bleed` body up with the column (a graph's own bar).
- **PageHeader**: the page's title at `text-3xl` semibold, its count beside it, one line
  on what the page is (`ink-secondary`), and its buttons at the right. Only `Page` draws it.
- **PaneHeader**: the bar at the top of a pane, with its bottom rule. `pane` (the default,
  `--rowboat-header`, 56px) is the bar under the title bar: a space's header, a rail's, a
  viewer's. `split` (`--rowboat-subheader`, 48px) is a pane's own bar under that one,
  beside another (the stream's and a thread's, a task's), a step lower so the two tiers
  read apart. The window's title bar (`h-10`) is a tier above both, and not a pane's.
- **SectionTitle**: `md` (`text-lg` semibold) a section of a page, `sm` (`text-base`
  semibold) a group in a card or a dialog, `overline` (`text-xs` uppercase, muted) a label.
- **The three states** (2026-12-10, "pages look the same"): what a page or a pane shows
  when its content is loading, could not load, or is not there. Each is `start`, at the
  page's own edge under its title (a page's body, a list's place), or `center`, in the
  middle of a pane (a viewer, a panel, a board column, a dialog); `md` on a page or in a
  viewer, `sm` in a panel or a popover. `src/kit.test.ts` fails on "Loading..." with three
  dots, a spinner and its words built by hand, a bare "Loading…" line, a spinner larger
  than `md` outside a button, and a state restyled through `className` (wrap it to pad it).
  - **LoadingState**: the spinner and one line, "Loading…" unless it says what ("Loading
    PDF…"); a status, announced once.
  - **ErrorState**: what could not load ("Could not load the graph"), why (the error's own
    words), and Try again when there is something to retry, or a way on (`action`: back to
    the list); an alert. An error is never an empty state titled with the error.
  - **EmptyState**: an icon in a soft tile, one line of what isn't there, one line of what
    to do, an optional button. A "No one matches" line inside a picker is not an empty
    state.
- **Spinner**: `Loader2` turning, sized `xs` 12 to `2xl` 32; inside a button it takes the
  button's icon size. Work in a control (a button saving, a row loading older items) shows
  the spinner or the words in the control; a page or a pane uses LoadingState.
- **Hints**: a button's hint is its `tooltip` (the kit's Tooltip), never the browser's
  `title`, so every hint looks and waits the same.

### Lists and rows

From `@/components/kit/list` (2026-12-10, "pages look the same" in rowboat). A list of
things is a `List` of `ListRow`s, so every row hovers, shows its selection and takes the
keyboard the same way. `src/kit.test.ts` fails on a hover wash of a row's own
(`hover:bg-accent/50`, `hover:bg-muted/20`: the hover is the theme's `bg-accent`), on a
`div`, `span`, `li` or `tr` with `role="button"`, on a table row opened by `onClick` alone,
and on a list restyled through `className`.

- **List**: `card` (the default) a bordered card with a rule between rows: a page's list
  of things, with columns or without; `flush` the rules alone, edge to edge in a pane (a
  task's runs, a file's history); `plain` rows standing apart, as a feed (threads,
  activity) or in a popover.
- **ListHeader**: a card list's column titles, on the rows' own grid; for the eye, as a
  screen reader reads each row.
- **ListRow**: `sm` a dense line in a popover or a panel, `md` a line, `lg` two lines beside
  a tile or an avatar. It hovers in `accent` only when it opens something, and shows
  `selected` in `bg-selected`. Its keyboard focus ring is its target's, drawn on the row.
- **ListRowTarget**: the row's button, what the row opens; stretched over the row, so a
  click anywhere on it opens it. A link in the row's text stays a link above it.
- **ListRowActions**: the row's other controls (a switch, a menu, Remove), above the
  target. `reveal` shows them the `Reveal` way, below.
- **Reveal** (`@/components/kit/reveal`, 2026-12-11): a control shown on hover (close a
  tab, a row's ⋯, remove an attachment) wears `<Reveal asChild>`, and the row, card or tab
  whose hover shows it carries `data-reveal-host` (a `ListRow` does already). It shows
  when its host is hovered or holds keyboard focus, while its own menu or its host is open,
  and always on a screen that cannot hover; hidden, it stays in Tab's reach and takes no
  click. `shown` keeps it showing while it carries state (a copied tick, a collapsed
  section's chevron). `src/kit.test.ts` fails on a control hidden until a `group-hover:`,
  unless an `Exception: …` says why (a column's resize handle, dragged with a mouse).

A rail's rows (the email rail, a browser's tabs) stay `RowButton`s or `sm` rows; a picker's
are the kit's `Command`.

### Overlays: dialogs, menus, pickers

From the kit (2026-12-08, "standardised components" in rowboat), so the keyboard works the
same everywhere. `src/kit.test.ts` fails on a modal or a menu built by hand, unless an
`Exception: …` says why.

- **Dialog** (`@/components/kit/dialog`): Escape and a click outside close it (blocked
  while it is busy, as its Cancel is), focus stays inside, and a screen reader hears a
  dialog with its title. Its × is the kit's `IconButton`. Its width is a `size`
  (2026-12-12): `sm` a picker or a short form, `md` most dialogs (the default), `lg` a
  richer form, `xl` a form with a preview, `2xl` a list to choose from, `3xl` a document,
  `wide` a workspace of its own (Settings), `screen` a diagram. Cancel is an `outline`
  Button, as ConfirmDialog's is. `src/kit.test.ts` fails on a dialog sized through
  `className` and a Cancel of another variant.
  Every dialog fits the window (2026-12-22, after the email `?` sheet ran off-screen
  with no way to scroll): `DialogContent` caps its height at the window less a margin
  and scrolls inside. A dialog with a pinned header or footer is a `flex flex-col
  overflow-hidden` column whose body is `min-h-0 flex-1 overflow-y-auto` (the shortcut
  sheet, `components/email-shortcuts-dialog`); one that sets its own `max-h-*` or
  `overflow-*` keeps that promise itself. `components/kit/dialog.test.tsx` checks the cap
  at every size.
- **ConfirmDialog** (`@/components/kit/confirm-dialog`, 2026-12-10): every "are you sure?"
  before an action. The question as its title ("Delete this message?"), what happens and
  whether it can be undone, then Cancel and the answer, a verb ("Delete", "End poll"),
  red when it removes or ends something. Focus starts on Cancel. An answer whose work is a
  promise keeps the dialog open and busy until it settles, and a failure is said on the
  dialog, which stays open to try again. `typeToConfirm` asks for a name before a deletion
  nothing brings back (an agent, a space). Code that asks as it goes uses `useConfirm()` (`kit/use-confirm`):
  `if (!(await confirm({ … }))) return`. `src/kit.test.ts` fails on the browser's
  `confirm()`.
- **DropdownMenu** for a menu of actions; **Command** for a list to pick from with a
  search field (people, tasks, a model): the arrow keys move, Enter picks, and a
  multi-pick stays open. A space's title menu is a DropdownMenu (2026-12-12); its Pinned &
  saved opens a panel in the menu's place. The People control is a roster whose rows open
  profile cards, so it stays a panel, with the kit's tabs and Up, Down, Home and End
  between its rows (`moveBetweenRows`, `lib/arrow-keys.ts`).
- Stay hand-built, each saying why: a menu that must not take focus from an editor (the
  slide toolbar's), a combobox a field drives (the To line's suggestions, the composer's
  `/` choices), and the app switcher, which the held keys drive.

### Chat

- **User message**: bubble per §3, no timestamp inline. Day dividers centered, Small/tertiary ("Thu, Jun 25 at 2:38 PM").
- **Assistant message**: no bubble, Body 16/26 on canvas, full column width. Prose: numbered lists with 8px gap, nested hollow-circle bullets, inline code as chips (`muted`, radius 6, mono 13, padding `2px 6px`), links `link` no underline (underline on hover).
- **Work disclosure**: "Worked for 43s ›" UI/`ink-secondary` + hairline rule filling the rest of the line, 16px below to content.

### Popover / menu (Environment, Outputs)

`raised`, `rounded-2xl`, `shadow-lg`, padding 8. Header row: Headline 15/600 with trailing 18px "+" icon button. Rows: h40 radius 8, 18px icon `ink-secondary`, UI label, trailing value/chevron `muted-foreground`. Disabled row: everything `ink-faint`. Section split by 8px gap, not rules.

### Panel list (Review / Terminal / Browser…)

Rows h48, icon 18 + UI label + right-aligned shortcut Small/tertiary, radius 8, hover `accent`. No borders.

### Settings

From `@/components/kit/settings` (2026-12-12): a tab is `SettingsSection`s, each its title
(an h4), a line on what it does, an icon or a badge beside the title, then its rows; a
setting with a control is a `SettingsRow` (its name, a line, the control at the right).
`src/kit.test.ts` fails on an `<h4>` by hand anywhere and on a setting drawn on a Card.

Page title Display, 32px below. Section subhead Headline with 12px below. Group card: `raised`, radius 14, hairline border, rows inside `16px 20px`. Row: left column title UI/500 + description Small/tertiary (4px gap, max ~60ch); right column the control, vertically centered. Mono-small `muted-foreground` for paths.

### Sidebar

Rail `ground`, no visible border to canvas (the value shift is the border). Traffic lights inset `16px`. App wordmark row: 15/600 + chevron, trailing icon buttons. Nav rows per §3 metrics. Footer row: avatar + name UI/500 + trailing help icon, pinned with 12px padding.

### Spaces — the multiplayer stream

The assistant chat is a dialogue, so it gets bubbles. A space is a record of
many voices, so it borrows classic team-chat anatomy — and, deliberately,
team-chat *contrast*: this is the one surface that breaks the app's quiet voice, because
loudness (heavy names, saturated tiles, chippy mentions) is what makes a
multiplayer stream scannable. The dialect is scoped to the stream via
`--stream-*` tokens:

- `--stream-link`: a teal-navy ink for links, mention chips, reply counts. The
  app-wide `link` blue stays everywhere else.
- `--stream-mention-wash`: mention chips.
- `--stream-you-wash` + `--stream-you-ink`: amber wash for `@here`/broadcasts.

Where the two surfaces differ:

| | Assistant chat | Spaces stream |
|---|---|---|
| Message shape | User bubble / assistant prose | Full-width attributed rows, no bubbles |
| Identity | Implicit (you vs. the agent) | 36px avatar + name **15/800** (heavy) + timestamp 12 tertiary |
| Avatars | Circles | **Near-square tiles (radius 4-6, saturated fills) for people; circles stay reserved for AI** |
| Density | Body 15/26, gap 28 | Body 15/22, grouped rows |
| Actions | Icon row under last message | Floating hover toolbar, top-right of the row |

Anatomy rules:

- **Row**: tight 6px vertical padding, **full-bleed edge-to-edge** `accent`
  band on hover (no rounded inset). Gutter = 36px avatar + 12px gap.
- **Grouping**: consecutive messages from the same author within 5 min drop
  the avatar/name; the gutter shows the timestamp (11 tertiary, tabular) on
  hover only.
- **Mentions**: `@name` is a chip — `--stream-link` text on the mention wash,
  radius 4, padding 1px 3px, weight 500. Broadcasts (`@here`) and mentions of
  *you* use the amber wash. Mentions are references, not links — no underline.
- **Links**: `--stream-link` (not the app-wide blue), no underline, hover underline.
- **Hover toolbar**: `raised` + ring-in-shadow (`shadow-md`), radius 10,
  28px icon buttons, 16px icons at `ink-secondary` — react, reply in thread,
  share, more. Appears on row hover, floats at the row's top-right; a list's
  first message holds it inside its top edge. One conversation's actions
  (react, edit, delete, quote, save, forward, a poll's votes) come from
  `useMessageActions` (`components/spaces/use-message-actions.ts`, 2026-12-12),
  shared by the stream and a thread, whose opening message is a `MessageRow`
  like every reply.
- **Reactions**: bordered pills — white (`background`) with a visible `input`
  border, radius full, emoji 13 + count 11 tabular. *You reacted* = the
  toggle-on state: `--stream-link` border + mention wash + blue count.
  Trailing ghost add-reaction button appears on row hover.
- **Thread summary**: mini avatar tiles + "N replies" `--stream-link` bold +
  meta 13 tertiary. Borderless at rest; hover raises it (`raised` +
  hairline, radius 8) — an inversion of the usual card.
- **Day divider**: a centered bordered date chip — `background`, radius
  full, 12/500 `muted-foreground` — between rules at 7% ink that fade toward
  the edges; scrolled past, the chip floats at the stream's top without its
  rules (2026-12-11). (Streams need a stronger break than the assistant
  chat's plain centered text, but not a second full-width line under the header.)
- **Link unfurls**: one hairline card row — favicon in a 32px `muted` tile,
  title 14/500 in `foreground` on one line, site · description 12 muted on
  one line; no thumbnail (2026-12-11).
- **Unread marker**: `destructive` hairline + "New" 11/500 in the same
  red, right-aligned.
- **States**: edited = "(edited)" 12 tertiary suffix; sending = 60% opacity;
  failed = danger icon + retry ghost. Presence stays the `success`
  dot on the avatar corner; typing = 3-dot pulse at `muted-foreground`.
- **Files/images**: hairline card radius 10 — filetype badge (as §5), name
  14/500, meta 13 tertiary. Images clip to radius 10 with a hairline ring.
- **The agent in the room**: @rowboat-local keeps the assistant identity — round
  ink-dark avatar, `progress` activity glyph beside the name while
  running. Its prose renders like any member's; no bubble.

---

## 7. Motion

- Hover washes: 120ms ease-out.
- Popovers/menus: 160ms `cubic-bezier(0.2, 0, 0, 1)`, fade + scale 0.98→1 from anchor corner.
- Toggle knob: 180ms same curve.
- Work disclosure expand: 200ms height + fade.
- Respect `prefers-reduced-motion`: collapse all of the above to opacity-only.
