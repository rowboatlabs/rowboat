# Huddles

A huddle is a voice call in a Space between a person and an agent: a standup. They talk about what got done and what is broken, the agent picks up the work that came out of it, the person approves the list, and the agent does it.

## v1 scope

| Question | v1 | Later |
|---|---|---|
| Who is in it | One person, one agent (the one you @) | Several people; several agents with one host voice |
| Where | Inside a Space | — |
| Apps | Desktop only | Web (the talker moves to a server), mobile |
| How it starts | Huddle button in the Space header | Scheduled daily standup |
| Voice | Live, both ways, open mic; one voice for every agent | A voice per agent |
| Agent in the call | Mostly listens, speaks up when something is unclear, reports its own recent work | — |
| Questions about code during the call | Asked of the agent itself in the background; the call goes on, and the answer is spoken when it comes back | — |
| Who ends it | Only the person, by hanging up; 30 minutes at most | — |
| Visibility | Private until the call ends | — |
| Transcript | Stays on the person's computer; only the summary and tasks are posted | — |
| Tasks | Picked up from the conversation, plus anything asked for directly; shown after the call | Built live during the call |
| Approval | Person approves, rejects, edits or adds tasks before any work starts | — |
| Work | PRs and GitHub issues, one task at a time, in the agent's own repo | In parallel |
| Reporting | Progress and PR links in the huddle's thread; the agent marks each task done in its reply | Spoken at the next standup too |
| Who can start one | The agent's owner, since background questions go in the owner's DM with it, and a DM with an agent is its owner's alone ([Harbor spec §4](../apps/harbor/SPEC.md)) | Anyone who can @ the agent |
| Offline local agent | The huddle still works; approved tasks wait until its machine is back | — |
| Billing | Speech-to-text, voice and model calls use the person's Rowboat credits; a huddle itself has no charge | To be decided |

## Flow

1. **Start.** Huddle button → the huddle window opens → pick one of your agents and start, or paste a transcript instead.
2. **Talk.** Speech-to-text turns the person's speech into text. The talker answers in the agent's name, and text-to-speech speaks the reply. Captions show both sides. A question about code goes to the agent in the background while the conversation goes on.
3. **Hang up.** The extractor reads the transcript and writes a summary (done, still broken, asked for) and a list of tasks. Each task is a PR or an issue, with the quote it came from. Tasks are the person's: what the agent recalls from earlier sessions isn't one, what the person calls resolved is dropped, and a task quoting the agent's words rather than theirs is removed (`fromThePerson` in core's `huddle.ts`, 2026-11-30).
4. **Review.** The person edits the list and approves it, or posts the summary alone.
5. **Hand off.** The summary becomes the root of a Session thread in the Space. The approved tasks go into that thread as a message to the agent.
6. **Work.** The agent picks the tasks up the way it picks up any mention, works through them one at a time, marks each done in its reply, and posts PR links in the thread. The Session status dot shows whether it is working, needs you, or is idle.

## Architecture

The talker is **the newest Gemini Flash on Rowboat's model gateway, whichever agent is in the huddle** (3.8 Flash if the gateway has it, else what it serves), wearing that agent's name, personality and recent work. It is not the coding agent itself, because a coding agent takes seconds to minutes per reply. The extractor is **GPT 5.6 Terra on the same gateway** (`gpt-5.6-terra`): one structured-output call at hang-up that takes the transcript and returns the summary and the tasks. It was Sonnet 5.5 until 2026-11-25, when the gateway turned out not to serve 5.5 and to send Sonnet 5's structured-output calls to a broken Azure key. It picks its model itself rather than through a task-model slot, because a slot inherits the assistant model and wouldn't guarantee this one: Terra if the gateway serves it, else the newest Sonnet it does, and the assistant model when the person isn't signed in to Rowboat. A settings slot comes when someone needs to change it.

**The talker's context is loaded when the call starts, not while it talks.** In one go, from what the Space already shows (`lib/huddle-briefing.ts`): the agent's title and instructions, the last 40 messages in the Space's stream, its open Sessions, and the summary of the last huddle with this agent. During the call its history is the transcript so far, kept in the desktop app.

The model keeps nothing between turns: every turn the desktop app sends the instructions and briefing (the same for the whole call, so the provider's prompt cache makes them cheap and fast), then the whole transcript, then what you just said. A 30-minute call is under about 10,000 tokens, so nothing is trimmed. When you cut it off, the transcript keeps only the part it actually said. Memory across huddles is the previous huddle's summary in the Space, read at the next start; there is no separate memory store.

**Questions about code go to the agent, in the background.** The talker can ask the agent one thing per turn: it says it's checking and ends its reply with an `ASK:` line, which the app pulls out and posts in the owner's DM with the agent (`lib/huddle-ask.ts`), and the conversation carries on. The answer is the agent's reply in that thread, read every few seconds for up to five minutes. When the answer comes back, it is added to the transcript and the talker says it at the next pause, never over the person. Several questions can be out at once. The agent answers with its own access to its own repo, so the desktop needs no GitHub connection. The question goes to the agent in the person's DM with it, which keeps the huddle private and reuses how agents are already invoked. It is read-only: the agent is told not to change anything, and the question carries the invocation option `huddle: question`, under which a local agent runs with reads allowed and everything else refused without asking (`isHuddleQuestion` in core's `local-agents.ts`); anything that changes something (a PR, an issue, a message) waits for the approved task list. An offline agent can't answer, and the talker says so.

**The speech loop**, one turn of talking:

1. The mic stays open, with echo cancelling on so the agent doesn't hear its own voice. Muted sends silence.
2. Deepgram reads live audio at [1.25× at most](https://developers.deepgram.com/docs/recovering-from-connection-errors-and-timeouts-when-live-streaming-audio), so audio saved up and sent in one go leaves every later caption late. The call shows Connecting until the socket is up and saves nothing before then; a reconnect keeps your words but not your silences, and while captions are behind, silences are skipped until they aren't (`lib/huddle-catchup.ts`, 2026-11-30). Deepgram Flux (`flux-general-en`, through Rowboat's `/deepgram/v2/listen`) turns speech into words as you speak, about every quarter second, and they appear as captions. It is given the names in the Space to spell (people, agents, linked repos). On a server without that route the call moves to Nova (`nova-3`, what dictation and meetings use), which is slower to show words and to end a turn (`lib/huddle-stt.ts`, 2026-11-30).
3. Flux says when you have finished; on Nova it is about a second of quiet. If you go on talking before the reply starts, that turn is taken back and your next full one is answered.
4. The talker reads the transcript so far and either replies or stays quiet. It listens while you are partway through a report, and replies when you ask or tell it something, when you answer its question, when something is unclear, or when an answer from the agent is waiting. A turn is never left without a reply: if it stayed quiet, or a stray sound took the turn back, and nobody speaks for about four seconds, it says one short line to keep the standup going, once (2026-11-30).
5. Its reply is streamed and cut into sentences (`TalkerStream` in core's `huddle.ts`), and the first goes to the voice at once. `SILENT` and the `ASK:` line are held back, never spoken.
6. ElevenLabs (`eleven_flash_v2_5`, through Rowboat's streaming voice route, or the older one on a server without it) streams the audio to the speaker (the `voice:tts-chunk` stream in `useVoiceTTS.ts`).

**Quick responses** (2026-11-30, `lib/huddle-quick.ts`): silence after a question feels like a dropped call, so the agent says a short line while the answer is on its way.

| When | Line |
|---|---|
| No reply 0.7 s after a question or request | "Okay, let me see." |
| Still none at 8 s | "Just a second, I'm still with you." |
| A check is out 8 s, and the room has been quiet for 4 | "Still looking into it, give me a few seconds." |
| At 25 s, then every 30 s | "Still on it, this one is taking a bit longer." |
| It said it would see, and had nothing to add | "Okay, go on." |
| A question it couldn't answer | "Sorry, I couldn't answer that just now." |

They are never said while you are only reporting, over you, or when the reply came first, and a "looking" line only while a check really is running. They are not in the transcript, so the extractor never reads one as work. Each is made once per voice and kept in the work directory's `cache/huddle-clips`, so it plays with no server call; one that isn't ready is not said.

Each call logs its median delays to the huddle window's console at hang-up (words behind the audio; first sentence, first sound and quick line after you stop), and never what was said.

If you start talking while it speaks, the audio stops and its reply is cut where you interrupted. The mic stays open while it speaks so you can cut in, so it also hears the agent whenever echo cancelling misses: words that mostly match what the agent is saying count as echo, and three or more words that don't, or one like "wait", count as you cutting in (`lib/huddle-voice.ts`). "Yeah" or "okay" doesn't stop it, and is your answer when it was finishing a question. The transcript keeps the sentences it had finished, and an estimate of the one it was in. The goal is its first word within about 1.5 seconds of your last.

**No orchestrator in v1.** The agent you @ when you start is the one that does the work, so the tasks message mentions it and nothing needs routing. A super agent can't hand work to a local agent ([Harbor spec §4](../apps/harbor/SPEC.md)), so it couldn't reach a Claude Code agent on your machine anyway. With several agents later, the review screen picks the agent per task first.

| Piece | Runs in | New or reused |
|---|---|---|
| Huddle button, agent picker, call view, captions | Desktop screens | New; the call view builds on `apps/x/apps/renderer/src/components/video-call-view.tsx` |
| Speech-to-text (Deepgram), text-to-speech (ElevenLabs) | Desktop | Reused: `apps/x/apps/renderer/src/hooks/useVoiceMode.ts`, `useVoiceTTS.ts`, `apps/x/packages/core/src/voice/` |
| Talker | Desktop main process | New |
| Ask the agent (background question) | Desktop main process → agent | New tool for the talker |
| Extractor (transcript → summary + tasks) | Desktop main process | New; one structured-output call |
| Review screen | Desktop screens | New |
| Session thread with summary and tasks | Harbor | Reused: Sessions ([design language](spaces-design-language.md), Threads and Sessions) |
| Agent picking up and doing the tasks | Agent | Reused: mentions to agent members; local agents in `apps/x/packages/core/src/spaces/local-agents.ts` |
| Task card status | Desktop screens + agent replies | New: under the tasks message in the thread, read from the agent's `Done: <number>. <title>` lines and their links (`lib/huddle-tasks.ts`); nothing is stored |

Web cannot run the talker as it is: the web app has no local runtime and no voice ([WEB.md](../apps/x/apps/renderer/WEB.md)). Web support means moving the talker and the extractor to a server.

## The huddle window

The huddle has a window of its own since 2026-11-25 (`apps/x/apps/main/src/huddle-window.ts`): the Huddle button opens it with your agents in the space and their briefings. It starts on the agent and a Start button (or paste), floats above other windows during the call, grows for the review, and closes after posting, opening the Huddle thread in the main window. Closing it mid-call hangs up rather than dropping the call. Full view (the expand button, or maximizing the window) lays the call out in two panels: the agent, what is being said now and the controls on the left, the transcript on the right; it stays full for the review until restored. A repeated question to the agent while one is out is checked once. A huddle's questions share one thread in the DM (the first starts it, the rest reply in it), so a local agent answers them in one coding session and keeps what it already read.

Mobile: huddles are desktop-only in v1. Spaces PRs for it say `Mobile: not needed — huddles are desktop-only in v1`; the summary and thread already show on the phone as ordinary messages.

