# Huddles

A huddle is a voice call in a Space between a person and an agent: a standup. They talk about what got done and what is broken, the agent picks up the work that came out of it, the person approves the list, and the agent does it.

Planned 2026-11-24. Nothing here is built yet; when it is, this file becomes the behavior doc and the plan sections go.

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
| Billing | Free | To be decided |
| Beta | A branch the team checks out before it merges to main | — |

## Flow

1. **Start.** Huddle button → pick an agent with @ → the call view opens.
2. **Talk.** Speech-to-text turns the person's speech into text. The talker answers in the agent's name, and text-to-speech speaks the reply. Captions show both sides. A question about code goes to the agent in the background while the conversation goes on.
3. **Hang up.** The extractor reads the transcript and writes a summary (done, still broken, asked for) and a list of tasks. Each task is a PR or an issue, with the quote it came from.
4. **Review.** The person edits the list and approves it, or posts the summary alone.
5. **Hand off.** The summary becomes the root of a Session thread in the Space. The approved tasks go into that thread as a message to the agent.
6. **Work.** The agent picks the tasks up the way it picks up any mention, works through them one at a time, marks each done in its reply, and posts PR links in the thread. The Session status dot shows whether it is working, needs you, or is idle.

## Architecture

The talker is **the newest Gemini Flash on Rowboat's model gateway, whichever agent is in the huddle** (3.8 Flash if the gateway has it, else what it serves; `google/gemini-3.5-flash` is the newest the app names today), wearing that agent's name, personality and recent work. It is not the coding agent itself, because a coding agent takes seconds to minutes per reply. The extractor is **GPT 5.6 Terra on the same gateway** (`gpt-5.6-terra`): one structured-output call at hang-up that takes the transcript and returns the summary and the tasks. It was Sonnet 5.5 until 2026-11-25, when the gateway turned out not to serve 5.5 and to send Sonnet 5's structured-output calls to a broken Azure key. It picks its model itself rather than through a task-model slot, because a slot inherits the assistant model and wouldn't guarantee this one: Terra if the gateway serves it, else the newest Sonnet it does, and the assistant model when the person isn't signed in to Rowboat. A settings slot comes when someone needs to change it.

**The talker's context is loaded when the call starts, not while it talks.** In one go, from what the Space already shows (`lib/huddle-briefing.ts`): the agent's title and instructions, the last 40 messages in the Space's stream, its open Sessions, and the summary of the last huddle with this agent. During the call its history is the transcript so far, kept in the desktop app.

The model keeps nothing between turns: every turn the desktop app sends the instructions and briefing (the same for the whole call, so the provider's prompt cache makes them cheap and fast), then the whole transcript, then what you just said. A 30-minute call is under about 10,000 tokens, so nothing is trimmed. When you cut it off, the transcript keeps only the part it actually said. Memory across huddles is the previous huddle's summary in the Space, read at the next start; there is no separate memory store.

**Questions about code go to the agent, in the background.** The talker can ask the agent one thing per turn: it says it's checking and ends its reply with an `ASK:` line, which the app pulls out and posts in the owner's DM with the agent (`lib/huddle-ask.ts`), and the conversation carries on. The answer is the agent's reply in that thread, read every few seconds for up to five minutes. When the answer comes back, it is added to the transcript and the talker says it at the next pause, never over the person. Several questions can be out at once. The agent answers with its own access to its own repo, so the desktop needs no GitHub connection. The question goes to the agent in the person's DM with it, which keeps the huddle private and reuses how agents are already invoked. It is read-only: the agent is told not to change anything, and the question carries the invocation option `huddle: question`, under which a local agent runs with reads allowed and everything else refused without asking (`isHuddleQuestion` in core's `local-agents.ts`); anything that changes something (a PR, an issue, a message) waits for the approved task list. An offline agent can't answer, and the talker says so.

**The speech loop**, one turn of talking:

1. The mic stays open, with echo cancelling on so the agent doesn't hear its own voice.
2. Deepgram (`nova-3`, through Rowboat) turns speech into words as you speak, and they appear as captions.
3. About a second of quiet ends your turn. This is new: today's voice mode is push-to-talk, where letting go of the key ends the turn.
4. The talker reads the transcript so far and either replies or stays quiet. Most turns it only listens, and it speaks when something is unclear, when it is asked, or when an answer from the agent is waiting.
5. Its reply (one or two sentences, made whole rather than streamed, since Flash writes that in well under a second) is split into sentences, and the first goes to the voice at once.
6. ElevenLabs (`eleven_flash_v2_5`, through Rowboat) streams the audio to the speaker (today's `voice:tts-chunk` stream in `useVoiceTTS.ts`).

If you start talking while it speaks, the audio stops and its reply is cut where you interrupted (new). The mic stays open while it speaks so you can cut in, so it also hears the agent whenever echo cancelling misses: words that mostly match what the agent is saying count as echo, and three or more words that don't count as you cutting in (`lib/huddle-voice.ts`). Where it was cut is estimated from how long it had been speaking. The goal is its first word within about 1.5 seconds of your last.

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

## Phases

Three phases, as stacked branches (`feat/huddles-phase-1` to `-3`). Each starts only once the one before passes its check. The hand-off comes first, because the risk is the agent acting correctly on what was said, not the audio.

### Phase 1 — Hand-off, no voice

- A Huddle button in the Space header opens a dialog: pick one of your agents, paste a standup transcript.
- The extractor returns the summary and the tasks.
- The review screen: edit, untick, remove or add tasks; Approve, or post the summary alone.
- Approve posts the summary as the root of a Session thread, then the approved tasks in that thread as one message to the agent, asking it to work through them one at a time and mark each done in its reply.

**Check:** a pasted 5-minute standup becomes an approved task list, and the agent opens a real PR and files a real issue from it, posting the links in the thread.

### Phase 2 — The voice call

- The call view: open mic with echo cancelling, live captions, hang up, 30 minutes at most.
- End of turn after about a second of quiet; barge-in.
- The talker (newest Gemini Flash) with the briefing loaded at start, replying or staying quiet; sentence-by-sentence text-to-speech.
- Hang up feeds the transcript into phase 1's extractor and review screen; the paste box stays as a fallback.

**Check:** a 5-minute spoken standup with the agent ends in the same approved list and PR as phase 1, and the agent's first word usually comes within about 1.5 seconds of yours.

### Phase 3 — Questions to the agent, task status

- The talker's one tool: ask the agent, read-only, in the owner's DM with it, in the background; the answer is spoken at the next pause.
- Local Claude Code agents have edits blocked for those questions.
- The task card in the thread shows each task's status from the agent's replies.

**Check:** during a call, a question about the code is answered without stopping the conversation, and the task card tracks each task to done.

### After phase 3 — The huddle window

All three phases passed live on 2026-11-25. The huddle then moved out of the dialog into a window of its own (`apps/main/src/huddle-window.ts`): the Huddle button opens it with your agents in the space and their briefings. It starts on the agent and a Start button (or paste), floats above other windows during the call, grows for the review, and closes after posting, opening the Huddle thread in the main window. Closing it mid-call hangs up rather than dropping the call. Full view (the expand button, or maximizing the window) lays the call out in two panels: the agent, what is being said now and the controls on the left, the transcript on the right; it stays full for the review until restored. A repeated question to the agent while one is out is checked once. A huddle's questions share one thread in the DM (the first starts it, the rest reply in it), so a local agent answers them in one coding session and keeps what it already read.

The v1 demo, at the end of phase 3: start a huddle, talk for about 5 minutes about what shipped and what is broken, ask one question about the code, hang up, see 3 suggested tasks, approve 2, and the agent opens 2 PRs and posts the links in the thread.

Mobile: huddles are desktop-only in v1. Spaces PRs for it say `Mobile: not needed — huddles are desktop-only in v1`; the summary and thread already show on the phone as ordinary messages.

