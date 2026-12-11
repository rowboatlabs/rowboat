import { resolveMentions } from '@/lib/spaces-presentation'

// What a search result says, as plain words (2026-12-11, "search" in rowboat).
// A message's snippet arrives as raw wire text: Markdown, mention tokens, and
// an excerpt cut out of the middle of the body, which can start inside a word,
// a link or a mention. Shown as is, a result read as
// "…:01M0HWBJQ…DB7) did you **make** the [#1610](https://github.com/…)".
// This turns it into the sentence a person wrote.

/**
 * Drops what a cut left broken at either end of an excerpt (`…` marks a cut):
 * the tail of a token or a word at the start, the head of one at the end.
 */
export function dropCutEdges(raw: string): string {
    let text = raw.trim()
    if (text.startsWith('…')) {
        text = text.slice(1)
        // Cut inside a token: drop through its closing `](#…)` or `)`, when that comes before any `[`.
        const close = /^[^[]*?(?:\]\(#[^)\s]*\)|^[^[\s]*\(#[^)\s]*\)|^[^[\s(]*\))/.exec(text)
        if (close) text = text.slice(close[0].length)
        // Then the word it cut through, unless it starts on a boundary.
        else if (/^[\p{L}\p{N}_]/u.test(text)) text = text.replace(/^\S*\s*/u, '')
        text = `…${text.trimStart()}`
    }
    if (text.endsWith('…')) {
        text = text.slice(0, -1)
        // Cut inside a token: drop from its `[` (one with no `)` after it).
        const open = text.lastIndexOf('[')
        if (open !== -1 && !text.slice(open).includes(')')) text = text.slice(0, open)
        else if (/[\p{L}\p{N}_]$/u.test(text)) text = text.replace(/\s*\S*$/u, '')
        text = `${text.trimEnd()}…`
    }
    return text
}

/** A long address, shortened to its host and its last part: `github.com/…/pull/1610`. */
function shortUrl(url: string): string {
    const bare = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/[/?#]+$/, '')
    if (bare.length <= 36) return bare
    const parts = bare.split('/')
    const tail = parts.slice(-2).join('/')
    return parts.length > 3 ? `${parts[0]}/…/${tail}` : bare.slice(0, 35) + '…'
}

/** Markdown to the words it shows: links become their text, marks and markup go. */
export function plainMarkdown(text: string): string {
    return text
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt || 'image')
        .replace(/\[([^\]]+)\]\((?:[^)\s]+)\)/g, '$1')
        .replace(/https?:\/\/[^\s)\]|>]+/gi, (url) => shortUrl(url))
        .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
        .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
        .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, '$1$2')
        .replace(/(^|\s)#{1,6}\s+/g, '$1')
        .replace(/(^|\s)>\s+/g, '$1')
        // Table rows and separators: their cells, a dot between.
        .replace(/\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?/g, ' ')
        .replace(/\s*\|(\s*\|)*\s*/g, ' · ')
        .replace(/^\s*·\s*|\s*·\s*$/g, '')
        .replace(/\*\*|__/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

/** A snippet or a name as a person reads it: cut edges dropped, mentions as names, Markdown as words. */
export function searchText(raw: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
    return plainMarkdown(resolveMentions(dropCutEdges(raw), memberNames, spaceNames))
}

/** A thread named by its first message: the first line, as words. */
export function firstLineName(rootText: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
    const line = rootText.split('\n').find((l) => l.trim() !== '') ?? rootText
    return plainMarkdown(resolveMentions(line, memberNames, spaceNames))
}
