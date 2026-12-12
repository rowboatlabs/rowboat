# Huddles

A huddle is a voice call in a Space between a person and an agent: a standup. They talk about what got done and what is broken, the agent picks up the work that came out of it, the person approves the list, and the agent does it.

## v1 scope

| Question | v1 | Later |
|---|---|---|
| Who is in it | One person, and either one agent or the manager, Rowboat, who asks and hands work to the cloud agents on the team (2026-12-10) | Several people |
| Where | Inside a Space | — |
| Apps | Desktop; web, except in Firefox ([WEB.md](../apps/x/apps/renderer/WEB.md)); iPhone, on GPT-Live only (2026-12-12, [On the phone](#on-the-phone)) | Android |
| How it starts | Huddle button in the Space header | Scheduled daily standup |
| Voice | Live, both ways, open mic; one voice for every agent | A voice per agent |
| Agent in the call | Mostly listens, speaks up when something is unclear, reports its own recent work | — |
| Questions about code during the call | Asked of the agent itself in the background; the call goes on, and the answer is spoken when it comes back | — |
| Who ends it | Only the person, by hanging up; 30 minutes at most | — |
| Visibility | Private until the call ends | — |
| Transcript | Stays on the person's computer, except that a question to the agent carries the last few lines into the owner's private DM with it; only the summary and tasks are posted in the Space | — |
| Tasks | Put on a list during the call as they are agreed, plus suggestions picked out of the transcript afterwards | — |
| Approval | Person approves, rejects, edits or adds tasks before any work starts | — |
| Work | PRs and GitHub issues, one task at a time, in the agent's own repo | In parallel |
| Reporting | Progress and PR links in the huddle's thread; the agent marks each task done in its reply | Spoken at the next standup too |
| Who can start one | Anyone who can invoke the agent: its owner, or anyone in the space for a channel agent ([Harbor spec §4](../apps/harbor/SPEC.md), 2026-12-10). Questions go in the caller's own DM with it | — |
| Offline local agent | The huddle still works; approved tasks wait until its machine is back | — |
| Billing | Speech-to-text, voice and model calls use the person's Rowboat credits; a huddle itself has no charge | To be decided |

## Flow

1. **Start.** Huddle button → the huddle window opens → pick Rowboat, one of your agents, or under Shared a channel agent someone else owns, and start.
2. **Talk.** Speech-to-text turns the person's speech into text. The talker answers in the agent's name, and text-to-speech speaks the reply. Captions show both sides. A question about code goes to the agent in the background while the conversation goes on.
3. **Hang up.** The extractor reads the transcript and writes a summary (done, still broken, asked for) and any tasks the call's own list missed. Each task is a PR or an issue, with the quote it came from. Tasks are the person's: what the agent recalls from earlier sessions isn't one, what the person calls resolved is dropped, and a task quoting the agent's words rather than theirs is removed (`fromThePerson` in spaces-client's `huddle-talker.ts`, 2026-11-30).
4. **Review.** It opens at once on the list from the call; the summary and any suggestions join it when the extractor is done. If that fails, the list can be approved without a summary, or the read tried again. The person edits the list and approves it, or posts the summary alone.
5. **Hand off.** The summary becomes the root of a Session thread in the Space. The approved tasks go into that thread as a message to the agent.
6. **Work.** The agent picks the tasks up the way it picks up any mention, works through them one at a time, marks each done in its reply, and posts PR links in the thread. The Session status dot shows whether it is working, needs you, or is idle.

## Architecture

The talker is **the newest Gemini Flash on Rowboat's model gateway, whichever agent is in the huddle** (3.8 Flash if the gateway has it, else what it serves), wearing that agent's name, personality and recent work. It is not the coding agent itself, because a coding agent takes seconds to minutes per reply. The extractor is **GPT 5.6 Terra on the same gateway** (`gpt-5.6-terra`): one structured-output call at hang-up that takes the transcript and returns the summary and the tasks. It was Sonnet 5.5 until 2026-11-25, when the gateway turned out not to serve 5.5 and to send Sonnet 5's structured-output calls to a broken Azure key. It picks its model itself rather than through a task-model slot, because a slot inherits the assistant model and wouldn't guarantee this one: Terra if the gateway serves it, else the newest Sonnet it does, and the assistant model when the person isn't signed in to Rowboat. A settings slot comes when someone needs to change it.

**The talker starts with only what can't go stale, and looks the rest up** (2026-12-05, Gagan: a huddle started weeks after the last one shouldn't open on old context). The briefing (spaces-client's `huddle-briefing.ts`, shared with the phone since 2026-12-12) is the agent's title and instructions, what it can reach, today's date, and a pointer to the last huddle: when it was and how many messages came since, not what it said. No messages, sessions or summaries. What was said, past huddles, the Space's tasks, calendar, files and people come from its tools when the talk needs them. During the call its history is the transcript so far, kept in the desktop app.

The model keeps nothing between turns: every turn the desktop app sends the instructions and briefing (the same for the whole call, so the provider's prompt cache makes them cheap and fast), then the whole transcript, then what you just said. A 30-minute call is under about 10,000 tokens, so nothing is trimmed. When you cut it off, the transcript keeps only the part it actually said. Memory across huddles is the earlier huddles' summaries in the Space, looked up with `last_huddle` and `list_huddles`; there is no separate memory store.

**The talker's tools** (2026-11-30, spaces-client's `huddle-tools.ts`). Its own, below, read or change only the call's own list. Since 2026-12-10 it also has the space agent's tools (Gagan: the huddle and the space agent are equal), listed after the table.

| Tool | What it does |
|---|---|
| `recent_messages` | The newest messages in the Space's stream, or those since a date, with thread ids and reply counts (2026-12-05) |
| `search_space`, `read_thread` | Reads messages in this Space, as the person |
| `agent_status` | What the agent is running here, and what it lately finished or failed |
| `last_huddle`, `list_huddles` | A huddle's summary and tasks, and which the agent reported done: the latest, or an earlier one from the list (2026-12-05) |
| `space_tasks` | The Space's own tasks (not the call's list): status, who has them, why one is blocked; or the finished ones (2026-12-05) |
| `calendar` | The Space's calendar, a day back to a week ahead by default (2026-12-05) |
| `list_files`, `read_file` | The Space's files, and one read by its path (2026-12-05) |
| `members` | Who is in the Space, people and agents, with titles (2026-12-05) |
| `add_task`, `edit_task`, `remove_task` | The call's task list, which the person also edits by hand. A task needs the person's own words; the agent's, or words nobody said, are refused in code |
| `ask_agent`, `cancel_question` | A question to the agent in the background, and stopping one |
| `end_call` | Ends the call (2026-12-10). Only on a yes to the voice's own "want me to end the call?": checked in code, the person's latest line must hold the quote and the voice's line before it must ask about ending. A bare "bye" gets the question, not a hang-up. The call then says a short goodbye and hangs up once it has been said: GPT-Live when its voice falls quiet, the classic voice when its speech ends. The task list is reviewed after as on any hang-up. |

**The space agent's tools** (2026-12-10). Every agent-face tool the space agent has (the protocol's `mcpTools`, less `spaceWorkWithheldToolNames`, which both leave out) that a person may use (not the agent-only ones), less `search_space` and `read_thread`, which the huddle has its own versions of. A tool Spaces adds shows up with no change here. They run as the person, "via Huddle", through Harbor's `POST /v1/tools/:name` (the same path as /mcp, which the browser can't reach on its cookie). spaceId is the call's Space unless the model names another. A read gets fifteen seconds, since one can reach a connected app. A tool that changes the Space (post a message, make a task or calendar entry, write a file) runs only on the person's own words from the call, checked in code as `add_task` is, and never times out, since one that ran late still happened. Two of the space agent's things a person can't do, so the huddle can't either: the agent-only tools (creating and deleting agents), and changes in a connected app, which need an approval card on an agent's turn. A read in a connected app works: GitHub's latest PRs take seconds this way, against minutes through `ask_agent`. For any app the person names, the space's connections are checked first, and `ask_agent` only gets an app the space hasn't connected (2026-12-10: "check Discord" went to the agent, which can't reach it). An app's tools are searched at most twice a turn, and a turn has six steps, since a connected app's read alone takes three. When none of an app's tools reads what was asked (Discord's can't read messages), the huddle says so rather than filling it in: it once made up a Discord update. Not copied: the space agent's `file_*` (the agent face's file tools do the same) and `wait_for_reply` (up to fifteen minutes, too long for a voice turn).

A lookup gets six seconds and answers in words when it fails, so the call goes on. A turn takes at most four steps. What it does reaches the window as it does it (`huddle:tool`) and again with the result, counted once by id, and stands even if the person then talks over the turn. The list and the questions out are told to the talker after the transcript each turn, so the long part before them stays cached.

At hang-up the list goes to the review first, approved. The extractor is told the list and returns only what it missed: on the list, marked Suggested, when asked for outright, and otherwise offered under it. Nothing taken off the list in the call is suggested again. With no list, what it picks out is the list.

**Questions about code go to the agent, in the background.** `ask_agent` posts the question in the owner's DM with the agent, with the last few lines of the talk, and the conversation carries on. The answer is the agent's reply in that thread, read every second for up to five minutes; a run that fails or stops without one ends the wait and says why, and so does one that finishes without posting anything (2026-12-10: a cloud agent answers only by posting with its Spaces tools, so one without them finishes "done" in silence; Gagan's huddle waited five minutes on each question). A run waiting for the person's OK says so ("waiting for your OK in the DM"). What the agent is doing meanwhile comes from its invocation's activity: the talker is told, and "still on it" says it when a check runs long. Stopping a question cancels the agent's run. When the answer comes back, it is added to the transcript and the talker says it at the next pause, never over the person. Several questions can be out at once. The agent answers with its own access to its own repo, so the desktop needs no GitHub connection. The DM keeps the huddle private and reuses how agents are already invoked. It is read-only: the agent is told not to change anything, and the question carries the invocation option `huddle: question`, under which a local agent may read and use `post_message` to answer in the original DM thread (2026-12-03). Other writes wait for the approved task list. An offline agent can't answer, and the talker says so.

**The speech loop**, one turn of talking:

1. The mic stays open, with echo cancelling on so the agent doesn't hear its own voice. Muted sends silence.
2. Deepgram reads live audio at [1.25× at most](https://developers.deepgram.com/docs/recovering-from-connection-errors-and-timeouts-when-live-streaming-audio), so audio saved up and sent in one go leaves every later caption late. The call shows Connecting until the socket is up and saves nothing before then; a reconnect keeps your words but not your silences, and while captions are behind, silences are skipped until they aren't (`lib/huddle-catchup.ts`, 2026-11-30). Deepgram Flux (`flux-general-en`, through Rowboat's `/deepgram/v2/listen`) turns speech into words as you speak, about every quarter second, and they appear as captions. It is given the names in the Space to spell (people, agents, linked repos). On a server without that route the call moves to Nova (`nova-3`, what dictation and meetings use), which is slower to show words and to end a turn (`lib/huddle-stt.ts`, 2026-11-30).
3. Flux says when you have finished; on Nova it is about a second of quiet. If you go on talking before the reply starts, that turn is taken back and your next full one is answered.
4. The talker reads the transcript so far and either replies or stays quiet. It listens while you are partway through a report, and replies when you ask or tell it something, when you answer its question, when something is unclear, or when an answer from the agent is waiting. A turn is never left without a reply: if it stayed quiet, or a stray sound took the turn back, and nobody speaks for about four seconds, it says one short line to keep the standup going, once (2026-11-30).
5. Its reply is streamed and cut into sentences (`TalkerStream` in spaces-client's `huddle-talker.ts`), and the first goes to the voice at once. `SILENT` is held back, never spoken, and what it says before a tool is spoken before the tool runs.
6. ElevenLabs (`eleven_flash_v2_5`, through Rowboat's streaming voice route, or the older one on a server without it) streams the audio to the speaker (the `voice:tts-chunk` stream in `useVoiceTTS.ts`).

**Quick responses** (2026-11-30, spaces-client's `huddle-quick.ts`): silence after a question feels like a dropped call, so the agent says a short line while the answer is on its way.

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

If you start talking while it speaks, the audio stops and its reply is cut where you interrupted. The mic stays open while it speaks so you can cut in, so it also hears the agent whenever echo cancelling misses: words that mostly match what the agent is saying count as echo, and three or more words that don't, or one like "wait", count as you cutting in (spaces-client's `huddle-voice.ts`). "Yeah" or "okay" doesn't stop it, and is your answer when it was finishing a question. The transcript keeps the sentences it had finished, and an estimate of the one it was in. The goal is its first word within about 1.5 seconds of your last.

**No orchestrator in v1.** The agent you @ when you start is the one that does the work, so the tasks message mentions it and nothing needs routing. A super agent can't hand work to a local agent ([Harbor spec §4](../apps/harbor/SPEC.md)), so it couldn't reach a Claude Code agent on your machine anyway. With several agents later, the review screen picks the agent per task first.

| Piece | Runs in | New or reused |
|---|---|---|
| Huddle button, agent picker, call view, captions | Desktop screens | New; the call view builds on `apps/x/apps/renderer/src/components/video-call-view.tsx` |
| Speech-to-text (Deepgram), text-to-speech (ElevenLabs) | Desktop | Reused: `apps/x/apps/renderer/src/hooks/useVoiceMode.ts`, `useVoiceTTS.ts`, `apps/x/packages/core/src/voice/` |
| Talker | Desktop main process | New |
| Talker's tools | Desktop main process → the org; questions → agent | New (2026-11-30) |
| Extractor (transcript → summary + tasks) | Desktop main process | New; one structured-output call |
| Review screen | Desktop screens | New |
| Session thread with summary and tasks | Harbor | Reused: Sessions ([design language](spaces-design-language.md), Threads and Sessions) |
| Agent picking up and doing the tasks | Agent | Reused: mentions to agent members; local agents in `apps/x/packages/core/src/spaces/local-agents.ts` |
| Task card | Desktop and web screens + agent replies | New: in the thread it stands in for the tasks message (which agents, the phone and older apps read as text; it is behind ⋯). Progress comes from the agent's `Done: <number>. <title>` lines and their links (shared's `huddle-tasks.ts`) and from its runs in the thread (`lib/huddle-progress.ts`); nothing is stored |

**On the web** (2026-12-01) the talker and the extractor run in the page, over the same gateway and as the same person. What they are told and what the tools do is one copy, in `packages/spaces-client` (`huddle-talker.ts`, `huddle-tools.ts`), which core uses too; calling the model is each app's own. The huddle's window runs the same screens ([WEB.md](../apps/x/apps/renderer/WEB.md)).

**What is shared** (2026-12-12, for the phone). Everything about a huddle that isn't a screen, the microphone or the model call is one copy in `packages/spaces-client`: what the voice and the talker are told (`huddle-live.ts`, `huddle-talker.ts`, `huddle-briefing.ts`), the tools (`huddle-tools.ts`), questions to the agent and reading its answer (`huddle-ask.ts`), the call's lines, list and results (`huddle-live-lines.ts`, `huddle-live-tasks.ts`, `huddle-live-results.ts`, `huddle-quick.ts`, `huddle-voice.ts`), and what is posted at the end (`huddle-post.ts`). Those that reach the org take a `HuddleSpaces` (`huddle-spaces.ts`): the desktop and the web hand it their IPC (`lib/huddle-spaces.ts`), the phone its own client.

**The tasks in the thread** (2026-12-01, `components/spaces/huddle-task-card.tsx`). The card says what the agent is doing now, and lists the tasks with what came of each.

| It shows | When |
|---|---|
| The task it is on, its activity, and Stop | Its run on the tasks is working. The agent doesn't report which task, so it is the first one left; a run that only answers a question in the thread names none |
| What it wants to do, with Allow and Deny | It is waiting on an approval. The approval's own card stays in the thread, with every choice |
| Waiting, and Cancel | It hasn't picked the tasks up |
| Why, and Try again | Its run failed |
| Carry on | It was stopped, or ended with tasks left |
| All done, with each link | Every task has a `Done:` line |

A task can be added on the card: it is posted in the thread for the agent, numbered after the rest, and joins the list (`withHuddleMore` in shared's `huddle-tasks.ts`). Adding it is approving it. The message shows as one line.

The summary that starts the thread, and a question in the DM, are cards too (`components/spaces/huddle-message.tsx`). One that was edited shows as text, so a card never leaves out what someone wrote (`lib/huddle-message.ts`).

Try again and Carry on post a message in the thread handing the agent the tasks that are left. A reply of the agent's that only says a task is done is one line, which opens the reply; one that says more is an ordinary message.

## The huddle window

The huddle has a window of its own since 2026-11-25 (`apps/x/apps/main/src/huddle-window.ts`): the Huddle button opens it with your agents in the space and their briefings. It starts on the agent and a Start button, floats above other windows during the call, grows for the review, and closes after posting, opening the Huddle thread in the main window. Closing it mid-call hangs up rather than dropping the call. A repeated question to the agent while one is out is checked once. A huddle's questions share one thread in the DM, so a local agent answers them in one coding session and keeps what it already read. The call starts that thread with a warm-up (2026-12-07): a read-only message asking the agent to reply "Ready.", so a hosted agent's machine and harness start during the hellos rather than on the first question, which took 30 s to 4 min cold. Since 2026-12-10 questions don't wait for the warm-up's reply: they go into the thread at once and the agent takes them up as soon as it can (an early question used to sit through the whole warm-up turn, and a warm-up that got no reply held every question for five minutes). A reply counts as a question's answer only once every earlier run in the thread has ended, so the warm-up's reply is never taken for one; a question folded into the running turn takes that turn's reply. If the warm-up can't be posted, the first question starts the thread as before.

**The look** (2026-12-01). Its colours and motion are in `apps/x/apps/renderer/src/styles/huddle.css`, scoped to the window. The one colour in it is the agent's, from the avatar palette, and red is only for hanging up.

| Part | What it is |
|---|---|
| The orb (`lib/huddle-orb.ts`) | The agent: silk moving inside glass, drawn by one WebGL shader. It draws in with your voice, sweeps while it thinks, and swells with the agent's voice; levels come from the mic and the speaker. Changes are eased. Reduced motion holds it still; without WebGL it is the agent's face |
| The words (`components/spaces/huddle-stage.tsx`) | What is being said now is large; what came before fades behind it and scrolls. What the talker did sits where it happened as small outlined chips on a row of their own, so it doesn't read as part of the conversation (2026-12-05); each answer sits there with its thread |
| The checks | One line each: what the agent is doing, for how long, and Stop. The line opens its thread |
| The tasks (`components/spaces/huddle-panel.tsx`) | One row that opens where it is; over it the orb shrinks and only the current words stay. Edit, switch PR/issue, remove, undo, add. In full view they have a panel of their own, which can be put away |
| The review (`components/spaces/huddle-review.tsx`) | The summary and the tasks; side by side in full view. What was only suggested is offered under the list |

Full view is the expand button or maximizing the window: past 880 px wide the same screens are laid out larger (`hooks/use-huddle-wide.ts`).

**Mine and Shared** (2026-12-10). The picker has two tabs. Mine is Rowboat and your own agents. Shared is the channel agents someone else owns, each with whose it is; not their personal agents (only the owner invokes those), their local ones (they answer only while the owner's computer runs), connections or the space agent (`huddleWindowAgents` in spaces-client's `huddle-briefing.ts`). A shared agent isn't woken at the start: a warm-up is a run on its owner's setup, so its first answer comes cold.

**The manager** (2026-12-10). Rowboat in the picker talks for the team rather than as one agent. Its briefing names each agent and what it is for (the member's title, else its instructions' first sentence), and the voice is told the names (`huddleTeam`, `buildManagerBriefing`). The team is the space's cloud agents you may invoke: yours first, then the channel agents of others; never a local agent, a connection or the space agent. The backend picks who: `ask_agent`, `add_task`, `edit_task` and `agent_status` take an agent's name (`teamMember` in spaces-client's `huddle-tools.ts`), and a question about code goes to an agent at once, your own coding agent when it isn't clear whose. The voice names an agent only once a result says who. Each task is for one agent, changeable in the review; on posting, each agent gets its own message with its tasks in the huddle's thread. Agreeing to what an answer suggested ("we'll take this up today") puts each suggestion on the list. The warm-up wakes up to three of your own agents on the team.

A thread opens in the main window and the call goes on (`huddle:openThread`). A change made by hand is on the list the talker gets with its next turn. It is also told what was taken off and what was stopped; a task taken off is refused in code until the person asks for it again in words said since. Nothing in the window starts work.

## GPT-Live as the voice

Since 2026-12-02 a huddle uses OpenAI's [GPT-Live](https://developers.openai.com/api/docs/guides/live) (`gpt-live-1.1`) in place of the speech loop above wherever it is offered, and the speech loop where it isn't. Nothing on screen names either or offers a choice: to the person it is just a huddle (the user, 2026-12-02: "we're not gonna tell anything to the user about this"). Messages a person can see say "voice" or "huddle", never the model; the gateway's own error text isn't shown.

**Where it is offered.** The start screen waits to learn which voice it has before Start is enabled. GPT-Live is used wherever a call can be started one of two ways:

- **Rowboat's gateway** (2026-12-02), when signed in and `GET /v1/config` says `liveVoice`: the websocket service's `/openai/live` starts the call on Rowboat's OpenAI key and bills the person's credits (`OPENAI_LIVE_USAGE`, GPT-Live's $0.05 a minute, $0.02 on standby). Its contract and limits are rowboatx-backend's `packages/websocket/README.md`; the client is spaces-client's `huddle-live-gateway.ts`, shared by the desktop's main process and the web. Its socket stays open for the call, and closing it is how the call is hung up: the gateway holds no connection to the call while it runs (that would carry copies of its audio), so it learns of every end through the socket, then ends the call at OpenAI and bills it. Every way a call ends in the window closes it (`huddle:liveEnd`), and so does the huddle window closing on the desktop, since OpenAI keeps a call going after its WebRTC peer vanishes. The gateway says when it ends one itself (out of credits, its 35-minute limit) and when it is shutting down for a deploy (`restart`), or its socket goes without a word: on those two the window lets the call go and starts it again. Only OpenAI's nine built-in voices. This is how the web gets GPT-Live huddles.
- **The person's own OpenAI key** in `~/.rowboat/config/openai-live.json` (`{ "apiKey": "sk-…" }`), on the desktop: for developers, where the gateway doesn't serve it, and as the fallback when the gateway can't start a call. It is read only in the main process.

Either way the key never reaches a window: the window sends its WebRTC offer through `huddle:liveSession` (core's `voice/live.ts` on the desktop, `web/huddle-handlers.ts` in the browser), and audio goes straight between the window and OpenAI.

**Connecting** (2026-12-07, fix/huddle-connect-latency; Gagan: "makes sense, yeah build"). Connecting was about 3.5 s of round trips one after another (the gateway's socket, the call started at OpenAI, the WebRTC handshake, `session.started`), and none of it can overlap a click. So **the call is made while the start screen shows** (`prestartLive` in `lib/huddle-live-connection.ts`), for the agent and voice on screen, and Start takes it: Start then only gets the mic. The call made ahead has no mic until Start (its audio sender is empty, filled with `replaceTrack`), so nothing is heard and the mic light stays off, and it is muted at GPT-Live, which bills standby ($0.02 a minute). Start unmutes it before the greeting is sent. Picking another agent or voice hangs it up and makes another; one not taken within 25 seconds is hung up, as it is when the window closes. GPT-Live expires a call with no mic after about 30 seconds, and the gateway only learns a call ended when its socket closes, billing by its own clock at the active rate until then; so the cap stays under that, and a call GPT-Live ends first is hung up at the gateway at once (sparta's real calls, 2026-12-07: left at 60 s it cost ~4.8¢). A window opened and left costs about OpenAI's 15-second minimum, 1–2¢; Start after that connects the usual way. A reconnect makes its own call. When a call is made without one ahead, the gateway's socket opens as the call starts (`huddle:livePrepare`), so its sign-in and credit checks run while the mic and offer are got ready; one not used within 10 seconds is closed with nothing started. The offer waits at most a second for its network candidates and then goes with those it has. Each call logs how long each step took, as `[huddle] connected in …ms: mic, offer, answer, started`, or `mic, made ahead, started` for a call made ahead.

**While it connects** (2026-12-07, Gagan: "pulsating, different states … so that the users doesnt feel waiting"), the orb breathes (a slow swell and glow, one breath every 1.8 s; still under reduced motion) and the words under it shimmer, as Thinking does, naming the step it is on: Getting your mic…, Calling <agent>…, Joining… (the audio handshake), Almost there… (connected, waiting for `session.started`). Each changes when that step finishes, never on a timer, and stays up at least 0.6 s so one that finishes at once is read rather than flickered past; the call itself never waits on the words, and once it is up the stage shows it at once. With a call made ahead, Start usually skips straight to the call. A reconnect says Reconnecting… throughout, and the classic call, which has no steps, says Connecting…

**What changes.** GPT-Live listens while it speaks and does the turn-taking, interruptions and echo itself, so a GPT-Live call (`components/spaces/huddle-live-call.tsx`, `hooks/use-huddle-live.ts`) has no Deepgram, no ElevenLabs, no `SILENT`, no echo rules and no quick lines. It is told who it is, when to speak and when to hand work over (spaces-client's `huddle-live.ts`, in the layout OpenAI's [prompting guide](https://developers.openai.com/api/docs/guides/live-prompting) asks for), with the briefing.

**What the agent can reach** (2026-12-03, the user: "it should know what the selected agent is capable of"). The briefing says it under *What you can reach* (`agentReach` in spaces-client's `huddle-briefing.ts`), so "check my Gmail" goes to the agent instead of being refused, and an app it lacks is said plainly. No record says which apps an agent connected: only the agent can list its own accounts, when it runs. So the briefing says what kind of agent it is and whether it can have apps at all. Rowboat-hosted agents (Maritime, managed Hermes) can, so app lookups go to them and they say if one isn't connected. Local agents and agents hosted elsewhere have none through Rowboat. It also lists the Space's connected apps that agents may use (active, agent access on), read when the huddle opens. Questions to the agent stay read-only: it looks things up during the call and never sends, books or changes anything.

**An answer is known at once** (2026-12-03, the user: "the coding agent came back with an answer, but the voice agent couldn't pick it up"). The moment the agent's answer comes back, the voice is told it as context and it goes into the transcript, so "has it got back?" gets the answer; it is still said out loud at the next pause, unless the voice just said it.

**How it opens and sounds** (2026-12-03). The voice says hi first (`liveOpener` in `huddle-live.ts`), like anyone opening a call, and nothing about work yet. Once the hellos are done, a turn or two in, it hands over to look up the last huddle (the briefing only says there was one, 2026-12-05) and brings up what came of it in a sentence, as the way into today (the user: "let it be normal greet and treat"). The hello is only on the first call; after a dropped connection it carries on. Small talk gets a real answer and a question back, never a word or two (the user: "this convo is so dead"). Every agent starts on Meridian (North American, masculine; Pearl until 2026-12-10); the picker still changes it, and a voice picked by hand is remembered per agent.

**What stays.** Everything after the voice: the tools, the task list and the questions to the agent (`hooks/use-huddle-work.ts`, shared by both calls), the review, the extractor and posting.

**Tools.** GPT-Live hands work over with no words attached ([client delegation](https://developers.openai.com/api/docs/guides/live-delegation)). The call then runs the talker as a backend (`backend: true` on the turn): it reads the transcript, does what was asked with the same tools and checks, and returns a sentence that GPT-Live says. Handovers run one at a time, because GPT-Live can hand the same request over twice. What a tool did to the list, or a question sent to the agent, is told to the voice the moment the tool is done (spaces-client's `huddle-live-results.ts`), without waiting for the backend to put it into words; those words follow as context, or are said when they ask something. The backend's model is made ready while the call connects (`huddle:warm`), so the first handover doesn't wait for the gateway's model list. Answers from the agent are told at a pause, as above. The list and the questions out are given to it as context (said by nobody) when they change, so it can answer about them without a handover.

**Transcript.** GPT-Live sends each side's words in pieces and never says a turn is over; spaces-client's `huddle-live-lines.ts` puts them into the same lines, new when a speaker pauses 1.5 s or the other side takes a turn. GPT-Live takes no list of words to spell, so the names the classic call gives Deepgram are told to the voice and the backend instead (`namesNote` in spaces-client's `huddle-live.ts`).

**The voice is picked before the call** (2026-12-02). With GPT-Live chosen, the start screen offers the agent's voice: OpenAI's nine English voices, and any made with OpenAI's [prompt-to-voice](https://developers.openai.com/api/docs/guides/custom-voices) that `openai-live.json` names. The agent's default is chosen to begin with and marked: the config's (`"voice"` for every agent, or `"voices": { "<agent id or name>": "halo" }` for one), else its own from the nine, picked from its id so it is always the same (`voiceFor` and `liveVoices` in core's `voice/live.ts`). A pick is kept per agent in the window; picking the default again forgets it, so the default follows the config. The call has no way to change it, and a reconnect asks for the same one: GPT-Live fixes a call's voice when it starts.

**A dropped connection** is a new GPT-Live call, started with the conversation so far (the newest that fits in the 128 messages and about 8,000 tokens it takes) and a note that it is the same call, so it doesn't greet them again. The window says Reconnecting…; the words, the list and the questions out stay. What is told to it while it is down waits until it is back, and a handover's result from before the drop is told as such, since the new call doesn't know that handover. After three tries in a row, waiting 1, 2 and 3 s, the call ends and the review gets what was said. Something else taking the microphone ends it at once.

**Measuring.** Both calls log, at hang-up, the wait from the moment the person goes quiet to the agent's first sound, read off the two sound levels so both are measured alike (`lib/huddle-latency.ts`). The GPT-Live call adds how long handovers took, how long answers waited to be told, and the seconds billed (GPT-Live is $0.05 a minute, plus the talker's tokens).

First checks against the API (2026-12-02, synthesized speech, quiet-room noise): handover 1.3–1.6 s after the request ended, its voice within 0.5 s of that, and an answer sent to it spoken 0.5 s later. Fed digital silence instead of a mic's noise, it waited 6.8 s and handed one request over twice.

Through the gateway (2026-12-02, its `/openai/live` handler run locally on the real OpenAI API, driven by Chromium's WebRTC with a recorded request as the microphone): the offer was answered in 0.6–2.9 s, the request was heard and handed over, the result was spoken ("Got it, 'Fix the Safari login bug' is on the list."), an event outside the allowed five was refused (`event_not_allowed`), hanging up billed OpenAI's 18 s, and dropping the gateway's socket mid-call ended the call within half a second.


## On the phone

Since 2026-12-12 the iPhone app has huddles (`apps/x/apps/mobile`). The Huddle button (a waveform) in a space's header, not a DM's, in Search's place, with Search first in the ⋯ menu so the title stays centred (2026-12-12), opens the huddle over the screen, as a call does (`src/app/spaces/huddle.tsx`).

- **GPT-Live only, through Rowboat's gateway.** The phone signs in at the same login desk as the desktop and the web, so its token is a Rowboat account token: it starts the call at `/openai/live` and calls the model gateway (`/v1/llm`) for the backend turn and the extractor, billed to the person's credits as theirs are. There is no classic voice on the phone (no Deepgram, no ElevenLabs) and no own OpenAI key; when `GET /v1/config` doesn't offer `liveVoice`, the start screen says huddles aren't available.
- **Start.** The desktop's lobby: Mine and Shared, Rowboat first when there is a team, and the voice, picked from the nine with the system's action sheet and remembered per agent. The call is made while it shows, as on the desktop (Connecting, above; 2026-12-12, `prestartLive` in `lib/huddle/live-connection.ts`): no mic and WebRTC's audio off (its manual audio, the switch CallKit apps use) until Start, muted at GPT-Live, hung up after 25 seconds if not taken, when the agent or voice changes, and when the screen closes or the app goes to the background, since a suspended app's timer can't. Start then only gets the mic, fills the empty sender with `replaceTrack` and turns the audio on. Start before it is made, or after it is hung up, connects the usual way, with the same step words under the orb.
- **The call** is the desktop's GPT-Live call (`lib/huddle/use-huddle-call.ts`) on react-native-webrtc; everything that isn't the screen, the microphone or the model call is spaces-client's (What is shared, above). The backend turn calls the gateway's chat route directly rather than through the AI SDK (`lib/huddle/brain.ts`): it needs no streaming, since GPT-Live says the result. The orb is drawn in the agent's metal, the desktop's sixteen (`huddle-orb-tint.ts` in spaces-client, 2026-12-12), and moves with WebRTC's own audio levels. The captions, the tool chips, the questions out with Stop, and the task list in a sheet; Mute, where the sound goes, and End.
- **Audio** (`modules/huddle-audio`, a local Expo module). Before the call connects it sets WebRTC's audio session to play-and-record in voice-chat mode on the speaker, with Bluetooth (HFP and A2DP) and AirPlay allowed, so AirPods or a headset take over when connected. The route button is iOS's own picker, as FaceTime's is. Background audio (`UIBackgroundModes`) keeps the call going with the screen locked or the app in the background. Nothing in it waits on app or scene life-cycle events.
- **Review and posting** are the desktop's (`components/huddle/review-view.tsx`): it opens at once on the list from the call; the summary and anything missed join it when the extractor is done, or it says the read failed and offers Try again. Approve, edit, switch PR and issue, hand a task to another agent with the manager, add, or post the summary only. Posting is spaces-client's `postHuddle`, the same messages as the desktop's, and the huddle's thread opens.
- **Not on the phone yet:** Android (its microphone permission is blocked in `app.json`) and the latency log.

Spaces PRs for the call now say what happens on the phone like any other Spaces PR.

