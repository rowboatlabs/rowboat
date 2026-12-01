import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { generateObject, isStepCount, NoObjectGeneratedError, streamText, type LanguageModel, type ToolSet } from 'ai'
import { HuddleExtract, type HuddleExtract as HuddleExtractT, type HuddleLiveTask, type HuddleToolEvent, type HuddleTurnRequest, type HuddleTurnResult } from '@x/shared/dist/huddle.js'
import { EXTRACTOR_SYSTEM, MAX_STEPS, TALKER_MAX_TOKENS, TalkerStream, extracted, extractorPrompt, pickExtractor, pickFlash, talkerTurn } from '@x/spaces-client/dist/huddle-talker.js'
import { huddleTools } from '@x/spaces-client/dist/huddle-tools.js'
import { getClient } from './orgs'
import { ROWBOAT_API, apiError, isPage, rowboatFetch } from './rowboat-api'

// A huddle's talker and extractor in the browser (2026-12-01): what core's
// spaces/huddle.ts does on the desktop, over the same gateway and as the same
// person. What they are told, and what they may do, is shared with it.

const LOW_EFFORT = { openrouter: { reasoning: { effort: 'low' as const } } }

const gateway = (use: string) => createOpenRouter({
    baseURL: `${window.location.origin}${ROWBOAT_API}/llm`,
    apiKey: 'managed-by-rowboat',
    fetch: (input, init) => {
        const headers = new Headers(init?.headers)
        headers.set('x-rowboat-use-case', 'copilot_chat')
        headers.set('x-rowboat-sub-use-case', use)
        return rowboatFetch(new URL(String(input instanceof Request ? input.url : input)).pathname, { ...init, headers })
    },
})

// Read once a page: a huddle asks on every turn, and the list rarely changes.
let ids: Promise<string[]> | null = null
async function modelIds(): Promise<string[]> {
    ids ??= rowboatFetch('llm/models').then(async (response) => {
        if (!response.ok || isPage(response)) throw await apiError(response, 'Couldn’t list the models')
        const body = (await response.json()) as { data: Array<{ id: string }> }
        return body.data.map((m) => m.id)
    }).catch((err) => { ids = null; throw err })
    return ids
}

/** Tests put a model of their own here. */
export const models = {
    async get(use: string, pick: (ids: readonly string[]) => string | null): Promise<LanguageModel> {
        const id = pick(await modelIds())
        if (!id) throw new Error('No model for huddles is available right now')
        return gateway(use)(id)
    },
}

/** One turn: streamed, a sentence at a time, using its tools on the way. A stopped one resolves with what it got out. */
export async function huddleTurn(
    input: HuddleTurnRequest,
    opts: { onSentence?: (text: string) => void; onEvent?: (event: HuddleToolEvent) => void; signal?: AbortSignal } = {},
): Promise<HuddleTurnResult> {
    const turn = talkerTurn(input)
    if (!turn) return { reply: '' }
    const model = await models.get('huddle_talker', pickFlash)
    const talk = new TalkerStream()
    const said: string[] = []
    const say = (sentences: string[]) => {
        for (const s of sentences) {
            said.push(s)
            opts.onSentence?.(s)
        }
    }
    const events: HuddleToolEvent[] = []
    const tools = huddleTools({
        input,
        lines: turn.lines,
        ...(input.where ? { client: clientOf(input.where.orgId) } : {}),
        emit: (event) => {
            // A turn that was taken back does nothing more.
            if (opts.signal?.aborted) return
            const full = { ...event, id: `${input.turnId ?? 'turn'}:${events.length}` } as HuddleToolEvent
            events.push(full)
            opts.onEvent?.(full)
        },
    }) as unknown as ToolSet
    const result = streamText({
        model,
        instructions: turn.system,
        messages: turn.messages,
        tools,
        stopWhen: isStepCount(MAX_STEPS),
        maxOutputTokens: TALKER_MAX_TOKENS,
        ...(opts.signal ? { abortSignal: opts.signal } : {}),
        providerOptions: LOW_EFFORT,
        // Errors are read off the stream below; the default prints them.
        onError: () => {},
    })
    for await (const part of result.stream) {
        if (part.type === 'text-delta') say(talk.push(part.text))
        // "Sure, let me look" is said before the lookup, not after it.
        else if (part.type === 'tool-call' || part.type === 'finish-step') say(talk.flush())
        else if (part.type === 'error') {
            if (opts.signal?.aborted) break
            throw part.error instanceof Error ? part.error : new Error(String(part.error))
        } else if (part.type === 'abort') break
    }
    if (!opts.signal?.aborted) say(talk.flush())
    return { reply: said.join(' '), ...(events.length > 0 ? { events } : {}) }
}

function clientOf(orgId: string): ReturnType<typeof getClient> | undefined {
    try {
        return getClient(orgId)
    } catch {
        return undefined
    }
}

/** The summary and the tasks the call's own list missed. */
export async function extractHuddle(input: { agentName: string; transcript: string; tasks?: readonly HuddleLiveTask[] }): Promise<HuddleExtractT> {
    const asked = extractorPrompt(input)
    if (!asked) throw new Error('There is nothing to read.')
    const model = await models.get('huddle_extract', pickExtractor)
    const read = async (instructions: string) => (await generateObject({ model, instructions, prompt: asked.prompt, schema: HuddleExtract, providerOptions: LOW_EFFORT })).object
    let object: HuddleExtractT
    try {
        object = await read(EXTRACTOR_SYSTEM)
    } catch (err) {
        // Asked once more when what came back wasn't the JSON it was asked for, as on the desktop.
        if (!NoObjectGeneratedError.isInstance(err)) throw err
        object = await read(`${EXTRACTOR_SYSTEM}\n\nReturn ONLY a single valid JSON value that matches the requested schema. No prose, no markdown fences, no explanations.`)
    }
    return extracted(object, asked.transcript, input.tasks)
}
