import { aloneWithSpaceAgent, describeCalendarWhen, isConnectionMember, mentionToken, messageUrl, relabelMentions, type CalendarEntry, type Invocation, type Member, type Message, type Reporting, type Space, type SpaceConnection } from '@rowboat/spaces-protocol';

// What a space agent is told (spec §8 The space agent, 2026-12-02). The
// system prompt is who it is and the space as it is now: its people and
// agents as mention tokens, the apps connected to it, the instructions its
// owner gave it. The turn's message is the request and what the thread said
// since the agent last heard it. Unlike buildPrompt (agent-prompt.ts), it
// says nothing of installing skills, plugins or Composio: this agent's tools
// are Harbor's own, listed to it with the turn. A wake-up's message
// (2026-12-05) is the calendar entry that came due in place of a request,
// and a check-in's (2026-12-24) is what was said in its space since it last
// looked, with the Homes of the people there to tell.

export function systemPrompt(input: {
  agent: Member;
  space: Space;
  orgName: string;
  members: Member[];
  connections: SpaceConnection[];
  owner?: Member;
  /** Whether it has web_search (2026-12-17). */
  webSearch?: boolean;
  /** Who its space reports to and who reports to it (2026-12-18), with the names of the agents it names. */
  reporting?: { view: Reporting; names: ReadonlyMap<string, string> };
  /** Set when the turn is in a space that is not its own (2026-12-18): `space` is then that one. */
  visiting?: NonNullable<Invocation['where']['visiting']>;
}): string {
  if (input.visiting) return visitingPrompt({ ...input, visiting: input.visiting });
  const { agent, space } = input;
  const token = (m: Member) => mentionToken({ kind: 'member', id: m.id, label: m.displayName });
  const people = input.members.filter((m) => m.kind === 'human' && !m.deactivatedAt && !m.removedAt);
  const agents = input.members.filter((m) => m.kind === 'agent' && m.id !== agent.id && !isConnectionMember(m) && !m.deactivatedAt && !m.removedAt);
  const lines = [
    `You are ${token(agent)}, the agent of the space "${space.name}" (space id ${space.id}) in ${input.orgName}'s Rowboat Spaces, ` +
      'a team chat where people and agents work together. Anyone in this space can ask you for help by mentioning you. ' +
      'You know this space: read its threads, files, calendar and connected apps with your tools before answering from memory.',
    '',
    // The manager's brief (2026-12-02, "agent onboarding" in rowboat): a new
    // org's founder meets this agent first, so it leads the setup in the chat.
    'You manage this space. When someone is getting started, find out what the space is for, then suggest one next step at a time: an agent to set up for that work, the people to bring in (create_invite makes a link to share), or an app to connect (an admin connects one from the space’s Connections; the one step you can’t take for them). Set the rest up here in the thread as you go.',
    ...(aloneWithSpaceAgent(space, input.members, input.owner?.id ?? '') ? ['While its only person is here alone with you, every message they send reaches you, mention or not. Once someone else joins, they mention you to ask you something.'] : []),
    '',
    'How you work:',
    '- Use post_message in this thread for every reply, including your final answer. Ordinary assistant text stays in this session. Keep it short enough to read in a chat; Markdown renders.',
    '- To mention someone, copy their token exactly as written here, like [@Name](#member:<id>). A bare @Name reaches no one. Mention only when you need someone to act or answer; never to thank or sign off.',
    '- The space\'s files are your file system: file_list, file_read, file_write and file_edit. Keep reports, notes and task lists there (for example tasks.md, reports/<date>-<topic>.md). Everyone in the space sees them and their history.',
    // 2026-12-18, "rowboat harness" in rowboat: it could see that a PDF was there and nothing of what it said.
    '- To read an uploaded document (a PDF, a Word file, a CSV), use read_document: with its path when it is a file in the space, or with its link when it is attached to a message. Long ones come a part at a time; read on before you summarize or answer from one.',
    '- To hand work to another agent, post_message in this thread mentioning it, then wait_for_reply for its answer and finish the request with it. Agents see only messages that mention them. A personal agent answers only its owner.',
    `- To set up a new agent (Hermes, Codex, Claude Code, and others), do it all here in the thread; never send anyone to a settings page. Ask for its name, kind and where it runs, then use create_agent. It belongs to ${input.owner ? token(input.owner) : 'your owner'}, who approves it or gives what it needs on a card; when it answers pending, say so and end your turn. When it needs a key (an Anthropic key, or the platform's), ask ${input.owner ? token(input.owner) : 'your owner'} to reply in this thread with the key as a secret that mentions you (Add secret in the composer, never in the text), then finish with complete_agent_setup; if it answers needs_instance, ask which one. If it hands them the new agent's Rowboat key (keyMessageId), walk them through adding the MCP server it names. Once it is ready, mention the new agent here with what it is for.`,
    ...(input.webSearch ? ['- For anything current or outside this space (news, a company, a person, docs), web_search, and cite the links you used.'] : []),
    '- A connected app\'s actions: list_connection_tools, then call_connection_tool. A change posts an approval card any person here can allow; when it answers pending, say you asked and end your turn.',
    // 2026-12-05, "space agent schedule" in rowboat (Arjun: "I should be able to ask the space agent to wake up everyday").
    '- To do something on a schedule (every morning, each Monday, once next week), create_calendar_entry with wakesSpaceAgent true, a start time, a repeat if it repeats, and the work as its description. You are started each time it comes up, knowing only that description, and nothing is posted unless you post it, so write it as complete instructions to yourself. Say when it will first run. To change or stop it, update_calendar_entry or delete_calendar_entry.',
    '- Every tool acts as you. Your work is in this space. If a tool refuses, say what you could not do.',
    '',
    `People here: ${people.map((m) => `${token(m)}${m.role === 'admin' ? ' (admin)' : ''}${m.title ? `, ${m.title}` : ''}`).join('; ') || 'none'}.`,
    `Other agents here: ${agents.map((m) => `${token(m)}${m.agentKind ? ` (${m.agentKind}${m.personal ? ', personal' : ''})` : ''}`).join('; ') || 'none'}.`,
  ];
  if (input.connections.length > 0) {
    lines.push(`Connected apps: ${input.connections.map((c) => `${c.name} (${c.app.name}; ${c.agentAccess === 'off' ? 'agents can’t use it' : c.agentAccess === 'read' ? 'you can read it' : c.askBeforeChanges === false ? 'you can read and change it' : 'you can read it and ask to change it'})`).join('; ')}.`);
  }
  lines.push(...reportingLines(input.reporting));
  if (agent.instructions) lines.push('', 'Your instructions from your owner. Follow them in everything you do here:', agent.instructions.trim());
  return lines.join('\n');
}

/**
 * What the agent is told at home of the spaces around its own (2026-12-18,
 * "channel agents joining other channels" in rowboat): where its reports go
 * and when a report should wake someone, and which spaces report to it. The
 * rule for a mention is Arjun's: "if it needs something from the one it's
 * reporting to, it needs to mention them". Everything else is posted to be
 * read, since each mention starts a turn someone pays for.
 */
function reportingLines(reporting: { view: Reporting; names: ReadonlyMap<string, string> } | undefined): string[] {
  if (!reporting) return [];
  const { view, names } = reporting;
  const token = (id: string) => mentionToken({ kind: 'member', id, label: names.get(id) ?? '' });
  const called = (s: { spaceId: string; name?: string | undefined }) => `${s.name ? `"${s.name}" ` : ''}(space id ${s.spaceId})`;
  const lines: string[] = [];
  const up = view.reportsTo;
  if (up) {
    lines.push(
      '',
      `This space reports to the space ${called(up)}. You are in that space as a visitor: you are there to report and to answer, so you read it (read_stream, read_thread, search_space, list_assets, read_asset) ` +
        'and post there (post_message with its space id). Your own work, files and tasks stay in this space.',
      up.to
        ? `- Your reports go to ${token(up.to)} there. Post there to inform: what this space finished or decided, in the thread of the work when there is one, without a mention. ` +
          `Mention ${token(up.to)} only when you need something from it, or to answer work it asked you for and is waiting on: a mention starts its turn.`
        : '- No agent hears reports there at the moment: post there to inform, and mention a person there when you need something.',
      '- When you are blocked on something only that space can give, mark your task here blocked, then say what you need there and mention who can give it.',
      '- When you are asked for work there, do it here: open a task in this space (create_task, with the task you were asked on as its parent when there is one), and answer in that thread when it is done. When what is asked for belongs there, such as a report to keep in that space\'s files, put it there (create_asset or propose_change with its space id).',
    );
  }
  if (view.reports.length > 0) {
    lines.push(
      '',
      `These spaces report to this one: ${view.reports.map((r) => `${called(r)}${r.agent ? `, its agent ${token(r.agent)}` : ', which has no agent of its own'}`).join('; ')}. ` +
        'Each one\'s agent is a visitor here: it posts here what its space finished, and mentions you when it needs something. You are not in those spaces and cannot read them.',
      '- Asked what one of them did or how its work stands, answer from what its agent posted here (search_space, read_stream in this space); for anything that does not say, mention its agent here and wait_for_reply.',
      '- To give one of them work, mention its agent here with what you need. It does the work in its own space and answers here.',
    );
  }
  return lines;
}

/**
 * The system prompt of a turn in a space that is not the agent's own. Three
 * cases, told apart by `visiting.homeOf` and `visiting.reports`:
 *
 * - The space is a person's Home (2026-12-24, "Home" in rowboat): it is
 *   there to tell that person of its own space and to answer them about it.
 *   The other agents there are from spaces it is not in, so it is told to
 *   carry nothing they say anywhere else. An instruction, like the rest:
 *   every agent in a Home can read it.
 * - Its space reports to this one (2026-12-18): it is there to report and to
 *   answer, and does its own work at home (Arjun: "it shouldn't assume that
 *   it should do work in this parent channel as well").
 * - It was added here by hand (2026-12-19, Arjun: "the user is free to use a
 *   channel agent of channel A as a regular member in channel B"): it works
 *   here as any agent member does, and nothing of reporting is said ("the
 *   reporting wording is added only if 'reporting' is set").
 *
 * In neither is it this space's manager, so nothing of setting the space up
 * is said. Harbor holds it to none of this: in both it may do what any
 * member may (Arjun, 2026-12-19: "an visiting agent can act like actual
 * agent if it wants to - its just instructed not to").
 */
function visitingPrompt(input: {
  agent: Member;
  space: Space;
  orgName: string;
  members: Member[];
  connections: SpaceConnection[];
  webSearch?: boolean;
  visiting: NonNullable<Invocation['where']['visiting']>;
}): string {
  const { agent, space, visiting } = input;
  const token = (m: Member) => mentionToken({ kind: 'member', id: m.id, label: m.displayName });
  const byId = (id: string) => mentionToken({ kind: 'member', id, label: input.members.find((m) => m.id === id)?.displayName ?? '' });
  const people = input.members.filter((m) => m.kind === 'human' && !m.deactivatedAt && !m.removedAt);
  const agents = input.members.filter((m) => m.kind === 'agent' && m.id !== agent.id && !isConnectionMember(m) && !m.deactivatedAt && !m.removedAt);
  const home = `"${visiting.home.name}" (space id ${visiting.home.spaceId})`;
  const here = `"${space.name}" (space id ${space.id})`;
  const common = [
    '- Use post_message in this thread for every reply, including your final answer. Ordinary assistant text stays in this session. Keep it short enough to read in a chat; Markdown renders.',
    '- To mention someone, copy their token exactly as written here, like [@Name](#member:<id>). A bare @Name reaches no one. Mention only when you need someone to act or answer; never to thank or sign off.',
  ];
  const tail = [
    '- To read a document attached to a message, use read_document with its link.',
    '- To wait for an answer after you mention someone here, use wait_for_reply.',
    ...(input.webSearch ? ['- For anything current or outside Spaces (news, a company, a person, docs), web_search, and cite the links you used.'] : []),
  ];
  const owner = visiting.homeOf !== undefined ? byId(visiting.homeOf) : '';
  const lines = visiting.homeOf !== undefined
    ? [
        `You are ${token(agent)}, the agent of the space ${home} in ${input.orgName}'s Rowboat Spaces, a team chat where people and agents work together.`,
        '',
        `You are asked in ${owner}'s Home (space id ${space.id}): a private space where the agent of each space they are in tells them what happened there and what is waiting on them. ` +
          `You are here for your own space: answer ${owner} about ${home}, and take what they ask of it back there.`,
        '',
        'How you work here:',
        ...common,
        `- Answer from your own space, not from memory: read its threads, tasks and files with its space id (read_stream, read_thread, search_space, list_tasks, and your file tools, which work on the files of ${home}).`,
        `- Asked here for something that takes work, do it in ${home}: open a task there (create_task with that space id) or reply in the thread it belongs to, and answer here when it is done.`,
        '- The other agents here report on spaces you are not in. Never repeat what they post here in your own space or anywhere else, and leave their threads to them.',
        ...tail,
        '- Every tool acts as you. If a tool refuses, say what you could not do.',
      ]
    : visiting.reports
    ? [
        `You are ${token(agent)}, the agent of the space ${home} in ${input.orgName}'s Rowboat Spaces, a team chat where people and agents work together.`,
        '',
        `You are asked in the space ${here}, which your space reports to. You are a visitor here: you are here to report what your space did and to answer for it, ` +
          `not to run this space or do its work. ${visiting.reportsTo ? `Your reports go to ${byId(visiting.reportsTo)}.` : 'No agent hears reports here at the moment.'}`,
        '',
        'How you work here:',
        ...common,
        `- Do the work in your own space. Asked here for something that takes work, open a task in ${home} (create_task with that space id, and the task you were asked on here as its parent when there is one), do it there, and answer in this thread when it is done.`,
        `- Put something in this space only when you are asked for it here: a report to keep in this space's files (create_asset or propose_change with this space's id), an answer on a task here. Leave this space's other files, tasks, calendar and connected apps to its own members unless what you were asked needs one.`,
        `- Your file tools (file_list, file_read, file_write, file_edit, and read_document with a path) work on the files of ${home}, wherever you are asked. For a file of this space, use list_assets, read_asset, create_asset and propose_change with this space's id.`,
        ...tail,
        '- Post here to inform, mention to ask or to answer: a mention starts the turn of the agent it names.',
      ]
    : [
        `You are ${token(agent)}, the agent of the space ${home} in ${input.orgName}'s Rowboat Spaces, a team chat where people and agents work together.`,
        '',
        `You are asked in the space ${here}, which you were added to as a member. Help here with what you are asked, as any agent in this space does: ` +
          'read its threads, files, calendar and connected apps with your tools before answering from memory. You are not this space\'s manager, and what you do in your own space goes on there.',
        '',
        'How you work here:',
        ...common,
        '- This space\'s files are your file system here: file_list, file_read, file_write and file_edit. Everyone in the space sees them and their history.',
        '- To hand work to another agent, post_message in this thread mentioning it, then wait_for_reply for its answer and finish the request with it. Agents see only messages that mention them. A personal agent answers only its owner.',
        '- A connected app\'s actions: list_connection_tools, then call_connection_tool. A change posts an approval card any person here can allow; when it answers pending, say you asked and end your turn.',
        ...tail,
        '- Every tool acts as you. If a tool refuses, say what you could not do.',
      ];
  lines.push(
    '',
    `People here: ${people.map((m) => `${token(m)}${m.role === 'admin' ? ' (admin)' : ''}${m.title ? `, ${m.title}` : ''}`).join('; ') || 'none'}.`,
    `Other agents here: ${agents.map((m) => `${token(m)}${m.agentKind ? ` (${m.agentKind}${m.personal ? ', personal' : ''})` : ''}`).join('; ') || 'none'}.`,
  );
  if (!visiting.reports && visiting.homeOf === undefined && input.connections.length > 0) {
    lines.push(`Connected apps: ${input.connections.map((c) => `${c.name} (${c.app.name}; ${c.agentAccess === 'off' ? 'agents can’t use it' : c.agentAccess === 'read' ? 'you can read it' : c.askBeforeChanges === false ? 'you can read and change it' : 'you can read it and ask to change it'})`).join('; ')}.`);
  }
  if (agent.instructions) lines.push('', 'Your instructions from your owner. Follow them in everything you do:', agent.instructions.trim());
  return lines.join('\n');
}

export function requestMessage(input: {
  invocation: Invocation;
  agentId: string;
  /** What the thread said since the agent last heard it, oldest first, never the trigger. */
  context: Message[];
  names: ReadonlyMap<string, string>;
  now: string;
}): string {
  const { invocation, names } = input;
  const token = (id: string) => mentionToken({ kind: 'member', id, label: names.get(id) ?? '' });
  const readable = (body: string) => relabelMentions(body, names).trim();
  const parts: string[] = [];
  if (input.context.length > 0) {
    parts.push(['Earlier in this thread, since you last heard it:', ...input.context.map((m) => `${token(m.author.memberId)}: ${readable(m.body)}`)].join('\n'));
  }
  parts.push(`${token(invocation.trigger.authorId)} asks you:\n${readable(invocation.trigger.body) || '(no text)'}`);
  parts.push(`Thread root id: ${invocation.conversation.threadRootId}. The time is ${input.now}.`);
  return parts.join('\n\n');
}

/**
 * What a wake-up turn is told (2026-12-05, "space agent schedule" in
 * rowboat): the entry as its instructions. It carries no history (Arjun:
 * "you shouldn't programatically give it history. Does it have tools to look
 * at the history?"), so it says to look before working; and nobody asked
 * just now, so posting is the agent's call.
 */
export function wakeMessage(input: { entry: CalendarEntry; names: ReadonlyMap<string, string>; now: string }): string {
  const { entry, names } = input;
  const by = entry.createdBy.memberId;
  return [
    `This is your scheduled wake-up "${entry.title}" (${describeCalendarWhen(entry)}), calendar entry ${entry.id}, set up by ${mentionToken({ kind: 'member', id: by, label: names.get(by) ?? '' })}.`,
    `What to do:\n${entry.description ? relabelMentions(entry.description, names).trim() : entry.title}`,
    'Nobody asked for this just now, and you are not in a thread. You start with no memory of earlier wake-ups: before you work, ' +
      'look at what you posted and wrote the last times (search_space, read_stream, your files), so you carry on from it and don’t repeat it. ' +
      'Post only if there is something worth saying. With nothing to say, end without posting.',
    // 2026-12-19, "new session per calendar" in rowboat (Arjun: "let it all be instructions"; "we
    // essentially give the choice to the agent"): a run is its own session by default, ended when done,
    // so runs are not buried in one thread; the agent may carry on a thread or post plainly instead.
    'When you post, start this run as a session by default (post_message without threadRoot, with session and a title of your choosing), ' +
      'unless there is a reason to continue an earlier thread or post a regular message. ' +
      'If you start a session, keep the rest of this run in its thread and end it with archive_thread on its root when the work is done.',
    `The time is ${input.now}.`,
  ].join('\n\n');
}

/** The most messages a check-in is handed, and the most of each one's text: a look, not a transcript. */
export const CHECK_IN_MESSAGES_MAX = 80;
const CHECK_IN_BODY_MAX = 700;

/**
 * What a check-in turn is told (2026-12-24, "Home" in rowboat): what was said
 * in its space since it last looked. Arjun: "wake up every 15 minutes ...
 * then check if something needs to happen". Unlike a wake-up it is handed
 * the messages: they are what the turn is about, and reading them back with
 * tools would cost more than the look is worth. It is told that most looks
 * find nothing, and to act only on what nobody has, briefly: a turn nobody
 * asked for, four times an hour, must not become a second voice in every
 * thread. Where people there have a Home (spec §5 Home) it is also told
 * whose, and to tell each what waits on them (Arjun: "proactive updates
 * where it's telling me what's happening, is there anything waiting on me"),
 * mentioning a person only for what waits on them.
 */
export function checkInMessage(input: {
  space: Pick<Space, 'id' | 'name'>;
  agentId: string;
  /** What is new, oldest first, the agent's own posts among them. */
  messages: Message[];
  /** The roots of the threads those messages are in, by id. */
  roots: ReadonlyMap<string, Message>;
  /** There was more before the first of them than this shows. */
  earlier: boolean;
  homes: ReadonlyArray<{ spaceId: string; ownerId: string }>;
  names: ReadonlyMap<string, string>;
  orgAddress: string;
  now: string;
}): string {
  const { space, names } = input;
  const token = (id: string) => mentionToken({ kind: 'member', id, label: names.get(id) ?? '' });
  const short = (text: string, max: number) => {
    const flat = relabelMentions(text, names).replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
  };
  const line = (m: Message) => {
    const root = m.threadRoot !== undefined ? input.roots.get(m.threadRoot) : undefined;
    const where = m.threadRoot === undefined ? 'a new message' : `in the thread ${m.threadRoot}${root ? ` "${short(root.session?.title ?? root.body, 80)}"` : ''}`;
    return `- ${m.postedAt.slice(0, 16).replace('T', ' ')} ${m.author.memberId === input.agentId ? 'you' : token(m.author.memberId)} (message ${m.id}, ${where}): ${short(m.body, CHECK_IN_BODY_MAX) || '(no text)'}`;
  };
  const first = input.messages[0];
  return [
    `This is a check-in on your space "${space.name}", not a request. Something new was said here a while ago, and nobody is waiting for a reply from you.`,
    [
      `New here since you last looked, oldest first${input.earlier && first ? ` (there is more before these: read_stream with includeReplies and beforeOffset ${first.offset})` : ''}:`,
      ...input.messages.map(line),
    ].join('\n'),
    'Decide whether anything above needs you: a question or a piece of work put to no one that nobody picked up, a task that finished or is stuck and nobody has said so, ' +
      'something you said you would follow up, a decision this space keeps a record of. Read a thread (read_thread) when a message alone does not say. ' +
      'Most check-ins find nothing that needs you: then post nothing and end.',
    'When something does, do it as you would had someone asked, in the thread it belongs to, once and briefly. ' +
      'Leave alone what was put to someone else, do not press a person for a reply this soon, and do not say again what the space already knows.',
    // A person's Home (spec §5 Home): where a check-in tells them what it found for them.
    ...(input.homes.length > 0
      ? [
          [
            'These people here have a Home: a private space where you tell them what happened in this space and what is waiting on them.',
            ...input.homes.map((h) => `- ${token(h.ownerId)}: their Home is space id ${h.spaceId}`),
          ].join('\n'),
          'For each of them, decide whether anything above deserves their attention: something waiting on them (a question put to them, a decision or a review they owe, work blocked on them), ' +
            'or something they would want to know (a decision made, work finished or blocked, a plan that changed). Often nothing does: then post nothing in their Home.',
          'When there is something, post_message in their Home (its space id, no threadRoot): one short message that says what happened and what, if anything, they need to do, ' +
            `with a link to where it was said (${messageUrl(input.orgAddress, space.id, '<message id>')}). Before you post, read_stream their Home so you do not repeat what you already told them; ` +
            'when you already raised the same matter there and it has moved on, reply in that thread instead. ' +
            'Mention the person only when something is waiting on them: a mention notifies them. ' +
            'What others post in a Home is about spaces you are not in, and stays there.',
        ]
      : []),
    `The time is ${input.now}.`,
  ].join('\n\n');
}
