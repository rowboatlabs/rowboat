# Spaces design language

## Design analysis

Spaces should feel like a shared conversation with work attached. People, messages, and reply relationships establish the primary hierarchy. Files, agent execution, and named discussions extend that conversation. Repeated content uses alignment and spacing; borders distinguish regions, controls, and exceptional content.

This analysis uses Slack's public product documentation, design-team explanations, and published interface imagery. The public help pages describe current behavior; the design essays describe historical decisions and are not evidence of every detail in today's application. The inspected four-theme product image is useful for relative anatomy, but is scaled marketing imagery. No authenticated live reference session was available. All pixel values below are deliberate Spaces specifications, not claims of measured or officially published reference tokens.

### Message anatomy and density

The reference offers a default Clean layout with profile photos and a Compact layout that removes those photos and reduces whitespace. This makes density an explicit reading preference rather than an accidental consequence of shrinking every element. Spaces adopts the avatar-based layout: identity matters when people and agents participate together. [1]

The published interface image shows a stable avatar gutter, a name and quiet timestamp above the body, small reactions under the text, and an inline reply summary. Message text has no surrounding speech bubble. The text column also anchors continuation messages and reply links. The result supports scanning a changing roster of senders without forcing each message into an isolated card. [2]

Spaces already used 15 px text with 22 px leading in the main stream. The inconsistencies were around it: thread replies had smaller avatars, the thread root was a tinted card with smaller text, and stacked container padding obscured the true gutter. The implementation keeps the 15 px body size, increases message leading to 24 px, and normalizes the surrounding geometry. Thread roots use the same visual identity and text scale as replies.

### Actions and reactions

The reference's message-action affordance provides an explicit place to begin a thread. Its design history explains why clicking message content to open threads caused unintended navigation. Spaces retains explicit Reply/Open controls rather than making the entire message clickable. [3]

The reference places reaction entry on message hover, highlights the viewer's own reactions in blue, allows toggling by clicking again, and exposes who reacted. Spaces already supported the relevant data and handlers. The redesign makes the pills reliably sized and adds pressed state and a descriptive accessible name. Reaction entry remains visible beside existing reactions, while other actions reveal on hover or keyboard focus. [4]

Previously, the action bar used `display: none` until hover. A keyboard user could not tab to its contents. Messages with actions are now focusable; focusing the row reveals the bar, and focus within keeps it visible. An open picker or menu also keeps the toolbar present. Touch pointers get a persistent action row with reserved space below the message.

### Replies and threads

The reference's thread design converged on one level of replies separated from the channel. Earlier nested designs became difficult to follow, and copying all replies into the channel made the main timeline harder to read. The resulting structure treats a thread as a separate conversation rooted in an existing message. [3]

Current product documentation describes threads as discussions around specific messages, with a separate view for threads a person participates in. This supports the direct fit for Spaces' existing root-message thread model; it does not require changing its storage protocol. [5]

Spaces previously replaced Messages when a thread opened. The redesign keeps Messages visible on the left and opens the thread on the right when the conversation region has at least 840 px available. The thread defaults to 400 px and can be resized using its divider, with a 360 px minimum; the timeline retains at least 440 px plus a 6 px divider. Width preferences persist across sessions, and the effective width is clamped when the window narrows. The divider supports arrow keys (10 px, or 40 px with Shift), Home/End for the limits, and double-click to reset. The thread header also offers Expand thread to make it the primary conversation surface, and Show alongside Messages to restore the split and saved width. This view preference persists across sessions; changing it keeps the thread and composer mounted. Root messages and replies share the same Markdown typography, including heading-size limits. Below that threshold, the thread occupies the conversation region and offers Back to messages. Opening a file retains the existing chat/document split instead of creating three cramped content columns.

The main stream remains mounted across these transitions. Its existing scroll restoration and draft persistence are retained. A resize observer measures the actual content region, accounting for the resizable navigation rail. Both visible conversations retain their appropriate presence/read behavior, but global profile-mention inserts have a single destination: the open thread.

### Navigation, hierarchy, and color

The reference's visual-language essay explicitly treats information density as a constraint while changing surfaces, borders, depth, and theme customization. That supports a restrained adaptation: improve region hierarchy while keeping Rowboat's existing light/dark theme and agent affordances. [2]

Spaces uses a quiet navigation surface, compact discussion rows, and a blue-tinted selected destination. Section labels use sentence case instead of small tracked capitals. Supporting detail can truncate while essential actions retain their target size.

The space header (2026-10-21) carries few controls: the space's name as one menu (details, Pinned & saved, Scheduled, Mark all as read, Show replies inline / in threads (2026-10-25: per space, kept on the device; inline has no threads, every reply sits in the stream under a quote of what it answers, and a Threads row lands on its message in the stream and opens the conversation beside it), links, and the admin actions), then Messages, Threads and Files as one segmented control, then search, a members face pile that also holds Invite, and the board. Each view is one click; nothing opens on hover. The rail leads with Activity, Agents and Browse spaces as plain rows, then collapsible Spaces and Direct messages sections whose `+` creates in place, with Invite people at its foot; Activity, Agents and Browse use the same collapsible rail. Activity, Threads and Files are pages in the Agents page's shape: a large title with its count, one line on what the page holds, a pill filter, and 14 px rows. Threads (2026-10-21, #1199) filters All, Named (the discussions, with Active and Archived), Sessions (2026-11-05) and By me. Each Threads row (2026-10-25, #1232) ends in its participants as overlapping round faces, the starter first and then repliers in first-reply order, up to four and then `+N`; people are round here because the request asked for circles. A participant menu beside the pills narrows to threads any of the chosen people started or replied in (2026-11-03: several can be picked, and the menu stays open while picking), and is remembered per space.

Threads (2026-11-05, "coding session: threads" in Main) is a rail row beside Activity and Agents that opens your threads across the server's spaces: every thread you started or follow, newest first. It is the space's Threads tab drawn over your threads instead of a space's (one component, 2026-11-06): the same rows with participant faces, the same ⋯ and right-click menus, the same All, Named, Sessions and By me, Active or Archived with its count, and the same participant menu, plus a Space menu and each row's space. A row also says where it stands (needs you, working, idle; a dot beside the words). Search is the top bar's, not a box on the page. The row's number counts the threads that need you. The rail itself lists no threads: it is for places, and a list of work in progress would push them out. The space's Threads tab stays everyone's threads in that one space. Sessions are threads a person marks: `/session fix thread nav` in the message box posts a root with that title, marked, and opens its thread; the picker puts New first and selected, then your open sessions, this space's first, filtered by the words typed. In a thread, `/session` makes that thread one. A session's first message carries a small pill on its name line, never a line of its own (2026-11-06): "Session" with a dot (grey idle, amber needs you, green and gently pulsing while an agent works), or "Ended"; that message always shows its name line. Its thread header says Session with an End session button. Ending is archiving, so a reply reopens it. The list and each status are Harbor's (`myThreads`).

A separate global app rail, huddles, workspace theming controls, a cross-space list of everyone's threads, and reply broadcasting are not introduced. Those require broader product decisions or behavior beyond a visual redesign. Files, boards, named discussions, agent execution, and permissions retain their existing roles.

Space settings (2026-11-12) opens from a space’s sidebar options/right-click menu or its header menu, keeping the sidebar visible. General, People, Agents, and Space actions organize name/link, live membership and role management, owner-controlled agent access, and the existing archive/delete confirmations. Back to space returns to its conversation.

The Graph tab (2026-11-12) is a fourth segment after Files, present only in a space whose admin has turned its knowledge graph on. It is three columns under the header: options on the left, the picture, and details on the right. Squares are threads and circles are what they touch: people, agents, topics, pull requests. Clicking a node focuses it: its threads stay lit, what else those threads touch stays half lit, and the rest fades; a bar at the top left names the focus, steps back and shows all, and Esc clears it. Hovering a node or a line says what it is and what it weighs. The details column lists a node's threads with the part played, how many messages, and the weight, and a thread's panel carries Jev's judgments as meters, who opened it, and Open thread. The six node colours are the one place Spaces uses categorical colour; they are scoped to the graph (`.space-graph` in `spaces.css`) and used nowhere else. Labels are drawn heaviest first and one that would cover another is skipped. Options are native checkboxes and range inputs, since the product has no slider component.

The Calendar tab (2026-11-28) is the segment after Files, in every space and DM: what is planned there, put on it by people and agents themselves. A bar under the header carries Today, previous and next, the range shown, Month, Week and Day as a segmented control, and New event; the view chosen is kept on the device. The grid follows a shared Google calendar: click a slot to add an event that starts then, drag out a stretch to add one with that length, drag an event to move it, drag its edge to change its length. An event need not have an end (2026-11-30): most of what agents put here is work that starts at a time. One without is an outlined chip, one slot tall so it can be read and clicked, where an event with an end is a filled block as tall as its length; its card and popover say "starts 9:00 AM". In the week and day views a chip leaves the time to the hour gutter, and a slot shows at most two events side by side with the rest behind "+N", which lists them. An event is a quiet blue wash with its owner's face (its first tagged member, or whoever added it), its start time (in the month view) and its title; identity comes from the avatar, so the calendar adds no colour per person. Past events fade. Clicking one opens a popover beside it: the day as a tile, the title, the time on the reader's own clock, how it repeats, who it is for, who added it, then Open thread (or a one-line "Post an update" when it has none), Edit and Delete, which asks once more before it deletes. The same summary is the card on the message Harbor posts when an event tags someone, with Open in calendar under it. The dialog for a new or changed event names who will get a message before it is saved, and says that nothing is sent when the event starts. The grid is FullCalendar's classic theme, drawn from Spaces' own colours through its palette of custom properties in `spaces.css`.

The Tasks tab (2026-12-01, "pods, org charts and tasks") is the segment after Calendar, in every space and DM: who is doing what there, and what got done, asked of people and agents alike. A bar under the header carries the count, an assignee filter (everyone, assigned to me, unassigned, then whoever has a task here), Columns, List and Done as a segmented control, and New task; the view chosen is kept on the device, and the List adds a status filter. No view is called a board: a space already has one, the whiteboard in its header. Columns are Open, In progress, Blocked, In review and Done, which holds done and cancelled together, most recently finished first. A task is a white tile on the column's wash: its title, a line for what it waits on ("Waits on: <title>", or "Waits on a task you can't see" for one in a space the reader cannot read), the reason when it is blocked, then its assignee's face and name, its due date and how many outputs it has. No one's is "Unassigned" with Take. Identity comes from the avatar, as in the calendar, so an agent's task carries its kind in the corner and the tab adds no colour per member. A status is a dot and a word, in the stream's own colours (link blue in progress, the alert red blocked, the "you" amber in review, success green done), never the dot alone. A due date that has passed on a task still to be done is the one other red. A card dragged to another column moves there, through the same dialog the status control opens when the status needs words. The same parts are the List's rows, the rows of My tasks, and the card on the message Harbor posts when a task is given to someone, which shows the task as it stands and has Open task under it. The card draws the description as the message Markdown the task view draws, cut off after three lines, so inline code and links read the same in both.

Done is the third view (2026-12-01), the done log: what got done here, where the Done column of Columns only says that it is done. It is one reading column of the finished and cancelled tasks, most recently finished first, under the day each finished (Today, Yesterday, then the date). An entry is a green check, or a grey struck circle for a cancelled one, the title, which opens the task, and the time; then what came of it as Markdown, cut off after four lines, the outputs as titled links, and who had it with who approved it, or who marked it done or cancelled it when it had no reviewer. A task finished with no result says so. Harbor keeps no finishing time of its own, so the time is when the task last changed. The assignee filter applies; the count beside Tasks is how many are finished.

A task opens in place of the columns, with Tasks as the way back. Its title is edited where it stands. Under it are the status control and the moves Harbor has rules for, each shown only to a member it will accept from: Take, Hand on (to a member, with a note saying what is done, what is left and where the outputs are), Mark blocked (with the reason), Send for review (naming a reviewer when there is none), Approve and Send back (the reviewer's alone), Mark done, Reopen, and Cancel task behind ⋯, since a task is cancelled and never deleted. Each move that needs words is one small dialog, and when Harbor refuses, its own sentence is shown where the person acted. Then the fields (assignee, reviewer, due, part of, waits on, the last two as chips that link to the task), the description, what came of it, the outputs as titled links, and the tasks that are part of it. The task's one thread is the pane's own thread view: under the task in a narrow pane, beside it from 1100 px, where a column of fields and a column of conversation both fit. A reply there is addressed to the task, so a task with no thread yet shows the message box alone and the first message starts the thread. The dialog for a new task names who will get a message before it is saved, and says that nothing is posted for a task with no assignee.

My tasks (2026-12-01) is a rail row beside Activity and Threads: the tasks that are yours to do or to review across the server's spaces, grouped by space, each row opening the task in its own space's tab. Its number is how many there are, drawn as a quiet figure and not as the unread badge: it counts work, not messages for you.

## Component mapping

| Reference pattern | Existing Spaces fit | Implemented adaptation |
| --- | --- | --- |
| Avatar-based conversation | `MessageRow` and continuation grouping | One 36 px avatar/gutter size in both timelines; 15/24 px body text |
| Quiet message metadata | Sender, timestamp, agent attribution | Bold sender, secondary timestamp, wrapping attribution |
| Message action bar | Reaction, Reply/Open, Ask agent, More | 32 px controls, 18 px glyphs, keyboard reveal, persistent open state |
| Emoji reaction pill | Reaction groups and self membership | 28 px pill, 16 px emoji, 12 px count, pressed semantics |
| Inline thread summary | Root reply count and latest activity | Compact wrapping link, blue reply count, explicit last-reply label |
| Context-preserving thread pane | `ThreadPane` | Right pane on wide layouts, full conversation region on narrow layouts |
| Root followed by reply divider | Existing root card and reply list | Plain message-style root and quiet count divider |
| Bounded composition area | Shared rich-text composer | 14 px corners, thin border; formatting behind an Aa toggle; attach and poll under one + menu; an Ask Rowboat chip that tints the frame; a send control that fills once there is something to send |
| Sectioned navigation | Space rail | Activity, Agents, Browse rows; collapsible Spaces and Direct messages sections; 32 px rows and selected-state tint |
| Theme-aware surfaces | Existing application color variables | Scoped semantic styles reuse light and dark colors |

The root message exposes reply counts and last-reply time, but the stream's summary does not provide a reliable roster of replying members. Participant avatars are therefore not fabricated or inferred from working agents. They can be added when the summary carries real participant data.

## People and integrations

As of 2026-10-19, the space header's member directory separates **People** from **Agents** in two tabs with independent counts (the second tab was "Bots & AI integrations" until 2026-11-09). People is the default and contains only human accounts; all agent accounts, including service bots, appear in Agents. Within each tab, members who are here sort first, followed by alphabetical name order. Profile actions, provider badges, and membership controls retain their existing behavior. A person's agent posting on their behalf does not move that human account into the Agents tab.

## Geometry and typography

| Element | Spaces specification | Reason |
| --- | --- | --- |
| Base spacing | 4 px rhythm | Predictable spacing across repeated controls |
| Space header | 56 px minimum height; 20 px horizontal inset; 32 px controls | Name menu, view tabs, search, people and board on one line |
| Pane header | 48 px minimum height; 16 px inset | Messages and thread headings align |
| Message avatar | 36 × 36 px, 6 px corners | Recognizable identity without dominating the message |
| Avatar-to-content gap | 12 px | Stable reading column |
| Message inset | 20 px desktop; 12 px narrow viewport | Full-width hover surface with a consistent text origin |
| New author row | 8 px above, 4 px below | Separates speaking turns |
| Continuation row | 2 px above and below | Groups consecutive messages without duplicate identity |
| Message body | 15 px / 24 px; maximum 100ch reading width | Comfortable long-form chat reading |
| Message Markdown | 0.75em between blocks; outside list markers, 1.75em indentation per level; inline code at 0.875em | Paragraph separation, visible nesting, and aligned wrapped text |
| Sender | 15 px bold / 22 px | Primary scan anchor |
| Timestamp and metadata | 12 px, secondary color | Supporting information stays subordinate |
| Action target | 32 × 32 px; labeled reply at least 32 px high | Consistent pointer and keyboard target |
| Action icon | 18 × 18 px | Visually balanced within the target |
| Reaction | At least 28 px high, 40 px wide, 8 px horizontal padding | Comfortable hit area around emoji and count |
| Reaction emoji/count | 16 px / 12 px | Emoji first, count second |
| Reaction gaps | 4 px | Compact grouped responses |
| Reply link | At least 28 px high, 12 px text | Lightweight but explicit navigation |
| Date separator | Hairlines either side of a small semibold label, 16 px upper spacing | Time landmarks without boxing messages |
| Composer | 14 px corner radius, 1 px border, stronger on focus | A bounded writing area with restrained decoration |
| Composer text | 15 px / 22 px, minimum 56 px body | Drafts resemble posted messages |
| Composer dock | 12 px above, 16 px sides/below | Separation from the stream and window edge |
| Discussion navigation | 32 px high; 13 px title | Dense, readable destinations |
| Thread split | Resizable; 400 px default, 360 px minimum, 6 px divider at ≥840 px content width | Retains a usable 440 px timeline |
| Motion | ≤320 ms; menus 200 ms, sections 240 ms, tab highlight 260 ms, thread pane 300 ms; none under reduced motion | Open and close read as movement, never as a jump |

The implementation's semantic stylesheet is `apps/x/apps/renderer/src/styles/spaces.css`; shared message Markdown typography lives in `apps/x/apps/renderer/src/styles/message-prose.css`. As of 2026-10-06, messages use a bounded reading width, explicit paragraph spacing, hanging list markers at every nesting level, and proportional inline code. Headings step down from 21 px to the 15 px body size. Code blocks, wide tables, and display mathematics scroll within the message; Streamdown retains syntax highlighting and copy/download controls. Task lists preserve checkbox alignment. Components retain utility classes for local flex layout and content-specific states. Theme colors come from existing application variables: foreground/background, secondary text, borders, raised surfaces, link blue, mention wash, and attention color. No reference-product identifiers are needed in feature code.

## Interaction rules

1. Reading does not navigate. Only the reply summary or an explicit thread action opens a thread.
2. The thread begins with its original message, followed by a reply-count separator and a flat chronological reply list.
3. Existing reaction chips toggle membership. Selected styling and `aria-pressed` agree; the accessible label includes the reaction, count, and reactors.
4. Message actions remain available while focus is inside the message or an associated menu is open. A focus ring identifies keyboard targets.
5. Composer formatting, attachment, scheduling, and agent controls retain their existing commands. The redesign changes presentation, not send semantics.
6. Main-stream and thread drafts remain separate. Profile-mention insertion targets one composer even when both are visible.
7. Agent status remains secondary to human content, while Stop, Chat, and permission-review affordances remain reachable.
8. Narrow layouts prioritize the active conversation. Document viewing retains the existing two-column model.
9. Motion communicates state briefly; reduced-motion preferences disable the new toolbar and frame transitions.
10. The stream composer's Auto toggle (2026-09-22) hands the destination to Jev, TypeSafe's System One model: at send time the draft is a new stream message or a reply to the recent root or open thread it continues (a root with no replies is a thread too). Two modes (2026-09-23): Preview, the default whenever Auto is turned on, never posts on a first send. A thread pick opens that thread with the reply staged in its composer, joined to any draft already there; a stream verdict stays in the stream composer under a notice, and sending again on the same text, or the notice's button, posts it without asking again. The notice names the closest thread when Jev gave it real probability, as a one-click "Reply in … instead" that stages the text there (2026-09-24); a picker stands in only when no thread came close. Post holds a thread reply for five seconds with an Undo toast, then sends it and a toast names the thread; a stream verdict in Post posts at once. Off, sends go to the stream as before. Without a TypeSafe key (the Decision Models card) the pill, the /find command and the tag switch do not appear at all, like the Terminal pill without code mode, and the composer is unchanged. Thread composers have no toggle.
11. A wrong destination is corrected in the thread, not in a toast (2026-09-23). A staged reply (Preview, or Post's Undo) shows a banner above the thread composer that stays until the person acts: post it to the stream instead, try another thread (Jev again, with every rejected thread excluded; nothing fitting leaves the reply where it is), or keep it as a plain draft. Sending from that composer settles it. Taking the reply back leaves any draft that was there before.
12. On a held stream verdict, the notice may offer people to tag (2026-09-24): up to three members judged from the space's recent messages, and @here for an announcement, never more than Jev is confident about. Chips are offers: a click adds the mention, a second click removes it, a chip's × declines it for this draft (an edit-and-resend does not bring it back), the notice's X or Esc hides them all, and sending with chips untouched sends nothing extra. Nothing is ever added on its own. A switch on the Decision Models card turns suggestions off, which also skips the questions. Direct spaces never suggest.
13. `/find <what you remember>` in the stream composer (2026-09-24) lands on the message or thread the words describe, with Jev picking by meaning from the recent roots and the org's word-search hits. A reply, a discussion, or a root with replies opens as a thread; a lone root scrolls the stream. A banner above the composer of the pane landed in reads 'Match 2 of 5 for "…"' with "Next match" (the ranking, walked locally with no second call), "Open search" (the search bar, prefilled), and a close. Every text node in these banners is one size. When nothing matches, or without a TypeSafe key, the query goes to the search bar instead of landing somewhere plausible.

### Open-space discovery and previews (2026-09-28)

Each server's navigation includes **Browse spaces**, a full-page directory of its open
spaces with name search and a Joined indicator. A row opens the normal space view;
opening it never joins. An unjoined view identifies itself as a preview and offers
**Join space** in its banner and in place of conversation composers. Reading includes
threads, the roster, search, attachments, files, history, diffs, and whiteboards.
Previews do not send presence, advance read marks, follow threads, or acquire unread
badges. Member-only actions become available after an explicit successful join.

Create space offers **Private** (the default) and **Open**, with copy explaining the
team visibility boundary. Private spaces use a lock; open spaces use the channel
icon. The directory and Open creation explain when a server needs an update; private
creation remains available. Existing-space visibility changes belong to admin controls.
The product and access rules remain owned by [Harbor spec §5](../apps/harbor/SPEC.md#5-the-space).

## Verification and limitations

The production Vite bundle builds successfully. Nine focused suites pass all 120 tests, covering presentation, formatting, mentions, conventions, the rich-text editor, message actions, thread resizing, inline editing, and message markdown. Renderer typechecking passes after rebuilding the protocol and shared declarations. `git diff --check` passes.

The resize tests cover dragging and bounds, keyboard interaction, and resetting within the available width. Message-row tests cover reaction membership/toggling, focusable actions, explicit thread navigation, and unconfirmed-message protection.

Review should cover populated light and dark themes, long names and thread titles, code blocks, images, many reactions, optimistic sends, deleted roots, active agents, and thread/document transitions. Keyboard review should include entering a message's action bar, opening a reaction picker, toggling a reaction, and closing a thread. Resize review should include a wide rail and a narrow window, since viewport width alone is insufficient.

The available automation environment has no connected browser for live application screenshots. Production compilation and automated behavior checks can establish build and interaction confidence, but do not substitute for visual sign-off in the running desktop application. Published reference images were inspected directly; they were not used to claim exact current CSS measurements.

## Sources

1. Slack Help Center. [Change how messages are displayed](https://slack.com/help/articles/213893898-Change-how-messages-are-displayed). Accessed September 9, 2026. Clean/Compact behavior. Locale versions returned differing font-customization copy, so no font-customization claim is used here.
2. Chris Delbuck, Gleb Denisov, and Matt Spiel, Slack Design. [A new visual language for Slack](https://slack.design/articles/a-new-visual-language-for-slack/). 2023. Includes the [four-theme interface image](https://slack.design/wp-content/uploads/sites/8/2023/10/image-11.png). Used for visual anatomy and the density-preservation principle, not current measured tokens.
3. Hubert Florin, Slack Design. [Threads in Slack, a long design journey, part 2](https://slack.design/articles/threads-in-slack-a-long-design-journey-part-2-of-2/). Historical design retrospective. Used for explicit message actions and the rationale for flat sidebar conversations.
4. Slack Help Center. [Use emoji and reactions](https://slack.com/help/articles/202931348-Use-emoji-and-reactions). Accessed September 9, 2026. Reaction entry, self-reaction highlight, toggle behavior, and reactor disclosure.
5. Slack Help Center. [Use threads to organize discussions](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions). Accessed September 9, 2026. Rooted discussions and thread navigation.

Space settings access (2026-11-12): only an admin of the selected space sees its settings menu entries or can open its settings page, including by direct URL. Archive and delete are in Settings → Space actions, removed from the space-name dropdown. Existing backend rules remain: rename/add are member operations, role/removal/archive/delete are admin operations, and agent access is owner-controlled.

Space settings agents (2026-11-12): Add agents filters the existing membership picker to owned agents not already in the space; Add people filters to humans. Connect an agent and each Agent settings button reuse the main Agents dialog and its backend operations. Agent rows link to the existing agent settings screen without duplicating access or removal controls. The existing agent-management screen and backend permissions remain unchanged.
