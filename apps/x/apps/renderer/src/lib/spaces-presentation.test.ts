import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { assetWireUrl, blobAppUrl, blobWireUrl, buildFileTree, decorateMentions, encodeSpaceLinkTarget, formatBytes, imageDimsFromUrl, formatFeedTime, initials, isUnreadChange, joinImageEmbeds, splitImageEmbeds, orgMonogram, parseAssetWireUrl, parseMemberWireUrl, parseMessageWireUrl, parseBlobAppUrl, parseSpaceFileAppUrl, parseSpaceMemberAppUrl, parseSpaceRefAppUrl, parseSpaceWireUrl, rewriteMentionLinks, resolveMentions, resolveSpaceLink, rewriteBlobLinks, rewriteFileLinks, rewriteRelativeImages, separateImageParagraphs, spaceFileAppUrl, spacePathAppUrl, parseSpacePathAppUrl, toggleTaskAt, ancestorsOf, collapsedExcept } from './spaces-presentation'

function cs(over: Partial<spaces.ChangeSet> & { id: string; committedAt: string }): spaces.ChangeSet {
    return {
        spaceId: 's1',
        assetId: 'A-roadmap',
        assetPath: 'roadmap.md',
        baseVersion: 1,
        resultVersion: 2,
        attribution: { memberId: 'ramnique', actingMode: 'agent', agentName: 'Rowboat' },
        offset: 1,
        ...over,
    }
}

describe('initials / monograms', () => {
    it('derives two-letter initials', () => {
        expect(initials('Ramnique Sharma')).toBe('RS')
        expect(initials('arjun')).toBe('AR')
        expect(initials('')).toBe('?')
    })
    it('derives an org monogram from the address, falling back to the name', () => {
        expect(orgMonogram({ name: 'Rowboat Labs', address: 'rowboat.team' })).toBe('RT')
        expect(orgMonogram({ name: 'Rowboat Labs (dev)', address: 'localhost:4272' })).toBe('RL')
    })
})

describe('formatFeedTime', () => {
    const now = new Date('2026-08-19T15:00:00')
    it('shows clock time today, Yesterday for yesterday, a date otherwise', () => {
        expect(formatFeedTime('2026-08-19T09:04:00', now)).toBe('09:04')
        expect(formatFeedTime('2026-08-18T17:20:00', now)).toBe('Yesterday 17:20')
        expect(formatFeedTime('2026-08-12T10:00:00', now)).toMatch(/Aug/)
    })
})

describe('buildFileTree', () => {
    it('nests folders, README first, files before folders', () => {
        const tree = buildFileTree([
            { id: 'A1', path: 'decisions/sso.md', version: 1, updatedAt: '' },
            { id: 'A2', path: 'roadmap.md', version: 1, updatedAt: '' },
            { id: 'A3', path: 'README.md', version: 1, updatedAt: '' },
            { id: 'A4', path: 'decisions/migration.md', version: 1, updatedAt: '' },
            { id: 'A5', path: 'briefs/onboarding.md', version: 1, updatedAt: '' },
        ])
        expect(tree.map((n) => n.name)).toEqual(['README.md', 'roadmap.md', 'briefs', 'decisions'])
        expect(tree[3]!.children.map((n) => n.name)).toEqual(['migration.md', 'sso.md'])
        expect(tree[3]!.children[0]!.path).toBe('decisions/migration.md')
        // The row's identity is the entry's id; the path is its label.
        expect(tree[3]!.children[0]!.entry?.id).toBe('A4')
    })
    it('adds draft folders as empty dirs, nested paths included, without duplicating real ones', () => {
        const tree = buildFileTree(
            [{ id: 'A1', path: 'decisions/sso.md', version: 1, updatedAt: '' }],
            ['design/screens', 'decisions'],
        )
        expect(tree.map((n) => n.name)).toEqual(['decisions', 'design'])
        const design = tree[1]!
        expect(design.children.map((n) => n.name)).toEqual(['screens'])
        expect(design.children[0]!.kind).toBe('dir')
        expect(design.children[0]!.children).toEqual([])
        // "decisions" was already real — one node, file intact.
        expect(tree[0]!.children.map((n) => n.name)).toEqual(['sso.md'])
    })
})

describe('file links — relative markdown resolves against the tree', () => {
    it('resolves plain, ./, ../ and root-anchored targets', () => {
        expect(resolveSpaceLink('sso.md', 'decisions')).toBe('decisions/sso.md')
        expect(resolveSpaceLink('./sso.md', 'decisions')).toBe('decisions/sso.md')
        expect(resolveSpaceLink('../roadmap.md', 'decisions')).toBe('roadmap.md')
        expect(resolveSpaceLink('/issues.md', 'decisions/deep')).toBe('issues.md')
        expect(resolveSpaceLink('screens/home.png', '')).toBe('screens/home.png')
    })
    it('decodes escapes and strips query/fragment', () => {
        expect(resolveSpaceLink('design%20notes.md', '')).toBe('design notes.md')
        expect(resolveSpaceLink('sso.md#approval', 'decisions')).toBe('decisions/sso.md')
        expect(resolveSpaceLink('sso.md?v=2', 'decisions')).toBe('decisions/sso.md')
    })
    it('leaves absolute URLs, anchors, mailto and root escapes alone', () => {
        expect(resolveSpaceLink('https://example.com/a.md', '')).toBeNull()
        expect(resolveSpaceLink('mailto:a@b.c', '')).toBeNull()
        expect(resolveSpaceLink('#heading', 'decisions')).toBeNull()
        expect(resolveSpaceLink('//cdn.example.com/x', '')).toBeNull()
        expect(resolveSpaceLink('../../escape.md', 'decisions')).toBeNull()
        expect(resolveSpaceLink('', 'decisions')).toBeNull()
        expect(resolveSpaceLink('/', 'decisions')).toBeNull()
    })
    it('encodeSpaceLinkTarget round-trips spaces and parens through resolveSpaceLink', () => {
        const path = 'design/screens (v2)/home page.png'
        const target = encodeSpaceLinkTarget(path)
        expect(target).not.toMatch(/[ ()]/)
        expect(resolveSpaceLink(target, '')).toBe(path)
    })
    it('space-file app URLs round-trip by asset id (the render form that survives Streamdown hardening)', () => {
        const refs = { orgId: 'o1', spaceId: 's1' }
        const url = spaceFileAppUrl(refs, '01HXAMPLEASSET0000000000A1')
        expect(url).toBe('app://space-file/o1/s1/01HXAMPLEASSET0000000000A1')
        expect(parseSpaceFileAppUrl(url)).toEqual({ orgId: 'o1', spaceId: 's1', assetId: '01HXAMPLEASSET0000000000A1' })
        // Pre-2026-09-14 ids are UUIDs — opaque strings, encoded on the way in.
        expect(parseSpaceFileAppUrl(spaceFileAppUrl(refs, 'a3f1-uuid'))).toEqual({ orgId: 'o1', spaceId: 's1', assetId: 'a3f1-uuid' })
        expect(parseSpaceFileAppUrl('app://space-blob/o1/s1/abc')).toBeNull()
        expect(parseSpaceFileAppUrl('app://space-file/o1/s1/a/b.md')).toBeNull()
        expect(parseSpaceFileAppUrl('https://x.com/a')).toBeNull()
    })
    it('space-path app URLs keep a dangling relative link\u2019s path for the anchor to retry', () => {
        const refs = { orgId: 'o1', spaceId: 's1' }
        const url = spacePathAppUrl(refs, 'design/notes (v2).md')
        expect(url.startsWith('app://space-path/o1/s1/')).toBe(true)
        expect(url).not.toMatch(/[ ()]/)
        expect(parseSpacePathAppUrl(url)).toEqual({ orgId: 'o1', spaceId: 's1', path: 'design/notes (v2).md' })
        expect(parseSpacePathAppUrl(spaceFileAppUrl(refs, 'A1'))).toBeNull()
    })
    it('rewriteFileLinks: relative links resolve through the listing to app://space-file by id, else keep their path; images, absolute URLs, code stay', () => {
        const refs = { orgId: 'o1', spaceId: 's1' }
        const ids = new Map([['decisions/sso.md', 'A-sso'], ['design notes.md', 'A-notes']])
        const resolve = (path: string) => ids.get(path) ?? null
        expect(rewriteFileLinks('see [sso](decisions/sso.md)', refs, resolve))
            .toBe('see [sso](app://space-file/o1/s1/A-sso)')
        expect(rewriteFileLinks('see [n](design%20notes.md)', refs, resolve))
            .toBe('see [n](app://space-file/o1/s1/A-notes)')
        expect(rewriteFileLinks('see [gone](missing/old.md "t")', refs, resolve))
            .toBe('see [gone](app://space-path/o1/s1/missing/old.md "t")')
        const untouched = [
            '![img](shot.png)',
            '[ext](https://example.com/a)',
            '[canon](https://rowboat.team/s/01HXAMPZESPACE00000000000A/a/A-sso)',
            '[m](mailto:a@b.c)',
            '`[c](a.md)`',
            '```\n[c](a.md)\n```',
        ]
        for (const body of untouched) expect(rewriteFileLinks(body, refs, resolve)).toBe(body)
    })
    it('mints and parses the canonical asset URL (…/s/<spaceId>/a/<assetId>) for any space on any org', () => {
        const refs = { orgId: 'o1', orgAddress: 'rowboat.team', spaceId: '01HXAMPZESPACE00000000000A' }
        const url = assetWireUrl(refs, '01HXAMPLEASSET0000000000A1')
        expect(url).toBe('https://rowboat.team/s/01HXAMPZESPACE00000000000A/a/01HXAMPLEASSET0000000000A1')
        expect(parseAssetWireUrl(url)).toEqual({ orgAddress: 'rowboat.team', spaceId: '01HXAMPZESPACE00000000000A', assetId: '01HXAMPLEASSET0000000000A1' })
        // Another space, another org: still a parse — whether it opens is the anchor's call.
        expect(parseAssetWireUrl('https://other.org/s/01HXAMPZESPACE00000000000B/a/A2'))
            .toEqual({ orgAddress: 'other.org', spaceId: '01HXAMPZESPACE00000000000B', assetId: 'A2' })
        // Fragments and queries ride along without changing the identity.
        expect(parseAssetWireUrl(`${url}#section?x=1`)?.assetId).toBe('01HXAMPLEASSET0000000000A1')
        // The retired /f/<path> form, blob links and anything else are not asset links.
        expect(parseAssetWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/f/decisions/sso.md')).toBeNull()
        expect(parseAssetWireUrl(`https://rowboat.team/s/01HXAMPZESPACE00000000000A/b/${'a'.repeat(64)}`)).toBeNull()
        expect(parseAssetWireUrl('https://rowboat.team/s/not-a-space/a/A1')).toBeNull()
        expect(parseAssetWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/a/')).toBeNull()
    })
})

describe('rewriteRelativeImages', () => {
    const srcFor = (p: string) => (p === 'screens/home.png' ? 'app://space-blob/o/s/hash' : null)
    it('rewrites references that resolve to a real image asset', () => {
        expect(rewriteRelativeImages('see ![home](home.png "the shot")', 'screens', srcFor))
            .toBe('see ![home](app://space-blob/o/s/hash "the shot")')
        expect(rewriteRelativeImages('![x](/screens/home.png)', 'docs', srcFor))
            .toBe('![x](app://space-blob/o/s/hash)')
    })
    it('leaves external URLs, unknown paths, and code regions literal', () => {
        expect(rewriteRelativeImages('![x](https://a.com/i.png)', '', srcFor)).toBe('![x](https://a.com/i.png)')
        expect(rewriteRelativeImages('![x](missing.png)', '', srcFor)).toBe('![x](missing.png)')
        const code = '```\n![x](home.png)\n```\nand `![x](home.png)`'
        expect(rewriteRelativeImages(code, 'screens', srcFor)).toBe(code)
    })
})

describe('toggleTaskAt', () => {
    const doc = [
        '# Plan',
        '- [ ] first',
        '',
        '```md',
        '- [ ] not a task (code)',
        '```',
        '- [x] second',
        '> - [ ] quoted third',
        '3. [ ] ordered fourth',
    ].join('\n')
    it('flips the Nth task in document order, skipping fenced code', () => {
        expect(toggleTaskAt(doc, 0)!.split('\n')[1]).toBe('- [x] first')
        expect(toggleTaskAt(doc, 1)!.split('\n')[6]).toBe('- [ ] second')
        expect(toggleTaskAt(doc, 2)!.split('\n')[7]).toBe('> - [x] quoted third')
        expect(toggleTaskAt(doc, 3)!.split('\n')[8]).toBe('3. [x] ordered fourth')
        // The fenced line never changes.
        expect(toggleTaskAt(doc, 1)!.split('\n')[4]).toBe('- [ ] not a task (code)')
    })
    it('returns null out of range', () => {
        expect(toggleTaskAt(doc, 4)).toBeNull()
        expect(toggleTaskAt('no tasks here', 0)).toBeNull()
    })
})

describe('mentions — tokens carry ids, the roster supplies names', () => {
    const names = new Map([
        ['01HXAMPLEULIDRAMNIQUE0000', 'Ramnique Singh'],
        ['01HXAMPLEULIDHARSH000000', 'Harsh'],
    ])
    const tok = (id: string, label: string) => `[@${label}](#member:${id})`

    it('decorateMentions bolds the current name; resolveMentions renders it plain', () => {
        const body = `hey ${tok('01HXAMPLEULIDRAMNIQUE0000', 'Ram')} and [@here](#here)`
        expect(decorateMentions(body, names)).toBe('hey **@Ramnique Singh** and **@here**')
        expect(resolveMentions(body, names)).toBe('hey @Ramnique Singh and @here')
        expect(resolveMentions('`' + tok('01HXAMPLEULIDHARSH000000', 'H') + '` in code, @unknown alone', names))
            .toBe('`' + tok('01HXAMPLEULIDHARSH000000', 'H') + '` in code, @unknown alone')
    })

    it('rewriteMentionLinks turns tokens into the app links the anchor renders as chips', () => {
        expect(rewriteMentionLinks(`ping ${tok('01HXAMPLEULIDHARSH000000', 'Harsh')} [@here](#here) [@rowboat](#rowboat)`))
            .toBe('ping [@Harsh](app://space-member/01HXAMPLEULIDHARSH000000) [@here](app://space-mention/here) [@rowboat](app://space-mention/rowboat)')
        expect(rewriteMentionLinks('`' + tok('x', 'X') + '` stays')).toBe('`' + tok('x', 'X') + '` stays')
        expect(parseSpaceMemberAppUrl('app://space-member/01HXAMPLEULIDHARSH000000')).toBe('01HXAMPLEULIDHARSH000000')
        expect(parseSpaceMemberAppUrl('app://space-file/o/s/a.md')).toBeNull()
    })

    it('a space token maps to its own app link, keeping the # sigil; a mismatched sigil is prose', () => {
        expect(rewriteMentionLinks('moved to [#General](#space:01HXAMPZESPACE00000000000A) — ask [@Harsh](#member:01HXAMPLEULIDHARSH000000)'))
            .toBe('moved to [#General](app://space-ref/01HXAMPZESPACE00000000000A) — ask [@Harsh](app://space-member/01HXAMPLEULIDHARSH000000)')
        // The grammar pairs the sigil with the href kind: neither of these is a token.
        for (const prose of ['[#word](#member:x)', '[@x](#space:01HXAMPZESPACE00000000000A)']) expect(rewriteMentionLinks(prose)).toBe(prose)
        expect(parseSpaceRefAppUrl('app://space-ref/01HXAMPZESPACE00000000000A')).toBe('01HXAMPZESPACE00000000000A')
        expect(parseSpaceRefAppUrl('app://space-member/01HXAMPLEULIDHARSH000000')).toBeNull()
        expect(resolveMentions('see [#General](#space:S1) and [#Old](#space:S9)', names, new Map([['S1', 'general-chat']]))).toBe('see #general-chat and #Old')
    })

    it('parseSpaceWireUrl takes the canonical space link and nothing under it', () => {
        expect(parseSpaceWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A')).toEqual({ orgAddress: 'rowboat.team', spaceId: '01HXAMPZESPACE00000000000A' })
        expect(parseSpaceWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/')?.spaceId).toBe('01HXAMPZESPACE00000000000A')
        expect(parseSpaceWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/a/01HXAMPLEASSET0000000000A1')).toBeNull()
        expect(parseSpaceWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/m/01HXAMPLEMSG00000000000001')).toBeNull()
        expect(parseSpaceWireUrl('https://rowboat.team/s/not-a-space')).toBeNull()
        expect(parseSpaceWireUrl('http://rowboat.team/s/01HXAMPZESPACE00000000000A')).toBeNull()
    })
})

describe('blob links', () => {
    const HASH = 'a'.repeat(64)
    // A valid Crockford ULID — no I/L/O/U (the rewrite matches real ids only).
    const SPACE = '01HXAMPZESPACE00000000000A'
    const refs = { orgId: 'org-1', orgAddress: 'rowboat.spaces.example.com', spaceId: SPACE }

    it('wire and app URL forms round-trip through the rewrite', () => {
        const wire = blobWireUrl(refs, HASH, 'design doc.pdf')
        expect(wire).toBe(`https://rowboat.spaces.example.com/s/${SPACE}/b/${HASH}?name=design%20doc.pdf`)
        const body = `see this: ![shot](${blobWireUrl(refs, HASH)}) and [doc](${wire})`
        const rewritten = rewriteBlobLinks(body, refs)
        expect(rewritten).toContain(`![shot](app://space-blob/org-1/${SPACE}/${HASH})`)
        // The ?name= query survives the rewrite (it trails the matched prefix).
        expect(rewritten).toContain(`[doc](app://space-blob/org-1/${SPACE}/${HASH}?name=design%20doc.pdf)`)
    })

    it('carries image dimensions as display-only ?w=&h= and parses them back', () => {
        const wire = blobWireUrl(refs, HASH, 'shot.png', { width: 1920, height: 1080 })
        expect(wire).toContain('?name=shot.png&w=1920&h=1080')
        expect(imageDimsFromUrl(wire)).toEqual({ width: 1920, height: 1080 })
        const app = blobAppUrl({ orgId: 'org-1', spaceId: SPACE }, HASH, { width: 640, height: 480 })
        expect(imageDimsFromUrl(app)).toEqual({ width: 640, height: 480 })
        // The dims survive the wire→app rewrite like ?name= does.
        expect(imageDimsFromUrl(rewriteBlobLinks(`![x](${wire})`, refs).slice(5, -1))).toEqual({ width: 1920, height: 1080 })
    })
    it('imageDimsFromUrl rejects missing, partial, and garbage dims', () => {
        expect(imageDimsFromUrl(blobWireUrl(refs, HASH, 'x.png'))).toBeNull()
        expect(imageDimsFromUrl(`https://a.com/x?w=100`)).toBeNull()
        expect(imageDimsFromUrl(`https://a.com/x?w=100&h=abc`)).toBeNull()
        expect(imageDimsFromUrl(`https://a.com/x?w=-5&h=10`)).toBeNull()
        expect(imageDimsFromUrl('not a url')).toBeNull()
    })

    it('rewrites only this org, leaves code regions and foreign hosts alone', () => {
        const foreign = `![x](https://other.org/s/${SPACE}/b/${HASH})`
        expect(rewriteBlobLinks(foreign, refs)).toBe(foreign)
        const code = `\`https://rowboat.spaces.example.com/s/${SPACE}/b/${HASH}\``
        expect(rewriteBlobLinks(code, refs)).toBe(code)
    })

    it('parseBlobAppUrl inverts blobAppUrl', () => {
        const url = blobAppUrl({ orgId: 'org-1', spaceId: SPACE }, HASH, { thumb: 320 })
        expect(url).toBe(`app://space-blob/org-1/${SPACE}/${HASH}?thumb=320`)
        expect(parseBlobAppUrl(url)).toEqual({ orgId: 'org-1', spaceId: SPACE, hash: HASH })
        expect(parseBlobAppUrl('app://space-blob/org-1/only-two-parts')).toBeNull()
    })

    it('formatBytes reads like a file card', () => {
        expect(formatBytes(532)).toBe('532 B')
        expect(formatBytes(1536)).toBe('1.5 KB')
        expect(formatBytes(1_258_291)).toBe('1.2 MB')
        expect(formatBytes(104_857_600)).toBe('100 MB')
    })
})

describe('unread changes', () => {
    it('marks a change unread when it landed after the mark (an offset) and was not my own direct edit', () => {
        const theirs = cs({ id: 'c2', committedAt: '2026-08-19T18:04:00Z', offset: 20 })
        const mine = cs({ id: 'self', committedAt: '2026-08-19T17:00:00Z', offset: 10, attribution: { memberId: 'me', actingMode: 'direct' } })
        const myAgent = cs({ id: 'agent', committedAt: '2026-08-19T17:30:00Z', offset: 15, attribution: { memberId: 'me', actingMode: 'agent', agentName: 'Rowboat' } })
        expect(isUnreadChange(theirs, 5, 'me')).toBe(true)
        expect(isUnreadChange(theirs, 20, 'me')).toBe(false)
        expect(isUnreadChange(mine, 0, 'me')).toBe(false)
        expect(isUnreadChange(myAgent, 0, 'me')).toBe(true)
    })
})

describe('separateImageParagraphs — old messages get the tile-row layout too', () => {
    const img = (n: string) => `![${n}](app://space-blob/o/s/${'a'.repeat(64)}?name=${n})`
    it('splits text and a trailing image run into separate paragraphs', () => {
        expect(separateImageParagraphs(`look at these\n${img('a.png')}\n${img('b.png')}`))
            .toBe(`look at these\n\n${img('a.png')}\n${img('b.png')}`)
    })
    it('separates in both directions and leaves image runs together', () => {
        expect(separateImageParagraphs(`${img('a.png')}\ngIF TEST`))
            .toBe(`${img('a.png')}\n\ngIF TEST`)
        expect(separateImageParagraphs(`before\n${img('a.png')}\n${img('b.png')}\nafter`))
            .toBe(`before\n\n${img('a.png')}\n${img('b.png')}\n\nafter`)
    })
    it('already-separated messages are unchanged', () => {
        const body = `text\n\n${img('a.png')}\n${img('b.png')}`
        expect(separateImageParagraphs(body)).toBe(body)
    })
    it('leaves inline images mid-sentence and fenced code alone', () => {
        const inline = `see ${img('a.png')} here`
        expect(separateImageParagraphs(inline)).toBe(inline)
        const fenced = '```\ntext\n![x](y.png)\n```'
        expect(separateImageParagraphs(fenced)).toBe(fenced)
    })
})

describe('parseMemberWireUrl / parseMessageWireUrl', () => {
    it('read the contract\'s person and message links, and only those', () => {
        expect(parseMemberWireUrl('https://rowboat.team/u/google%7C123')).toEqual({ orgAddress: 'rowboat.team', memberId: 'google|123' })
        expect(parseMessageWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/m/01HXAMPZEMSG000000000000A1')).toEqual({
            orgAddress: 'rowboat.team',
            spaceId: '01HXAMPZESPACE00000000000A',
            messageId: '01HXAMPZEMSG000000000000A1',
        })
        expect(parseMemberWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A')).toBeNull()
        expect(parseMessageWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/a/x')).toBeNull()
        expect(parseMessageWireUrl('https://rowboat.team/s/01HXAMPZESPACE00000000000A/m/not-a-ulid')).toBeNull()
        expect(parseMemberWireUrl('https://rowboat.team/u/')).toBeNull()
    })
})

describe('splitImageEmbeds / joinImageEmbeds — the inline editor round trip', () => {
    const img = (n: string) => `![${n}](https://org.example/s/${'A'.repeat(26)}/b/${'a'.repeat(64)}?name=${n})`
    it('a composer-shaped body round-trips byte-identical', () => {
        const body = `some text\n\n${img('a.png')}\n${img('b.png')}`
        const { text, images } = splitImageEmbeds(body)
        expect(text).toBe('some text')
        expect(images.map((i) => i.alt)).toEqual(['a.png', 'b.png'])
        expect(joinImageEmbeds(text, images)).toBe(body)
    })
    it('an image-only body leaves the text empty', () => {
        const body = img('a.png')
        const { text, images } = splitImageEmbeds(body)
        expect(text).toBe('')
        expect(images).toHaveLength(1)
        expect(joinImageEmbeds(text, images)).toBe(body)
    })
    it('removing every image leaves just the text', () => {
        const { text } = splitImageEmbeds(`keep me\n\n${img('a.png')}`)
        expect(joinImageEmbeds(text, [])).toBe('keep me')
    })
    it('inline images move to trailing lines; interleaved text collapses cleanly', () => {
        const { text, images } = splitImageEmbeds(`before\n${img('a.png')}\nafter`)
        expect(text).toBe('before\nafter')
        expect(joinImageEmbeds(text, images)).toBe(`before\nafter\n\n${img('a.png')}`)
    })
    it('embeds inside code regions stay literal text', () => {
        const fenced = '```\n![x](y.png)\n```'
        const { text, images } = splitImageEmbeds(fenced)
        expect(images).toHaveLength(0)
        expect(text).toBe(fenced)
        const cite = 'see `![x](y.png)` for the syntax'
        expect(splitImageEmbeds(cite).text).toBe(cite)
    })
    it('a markdown title suffix survives the round trip', () => {
        const body = `![a](https://x.example/a.png "hover text")`
        const { images } = splitImageEmbeds(body)
        expect(images[0]!.url).toBe('https://x.example/a.png')
        expect(joinImageEmbeds('', images)).toBe(body)
    })
})

// Every message from before 2026-11-09 links its attachments on an org host,
// `<org>.<address>`; the one server still serves them, so they still render.
describe('blob links on an old org host', () => {
    it('rewrite like links on the server address itself', () => {
        const refs = { orgId: 'server', orgAddress: 'spaces.x.rowboatlabs.com', spaceId: '01HXSPACE00000000000000000' } as unknown as Parameters<typeof rewriteBlobLinks>[1]
        const hash = 'a'.repeat(64)
        const old = `![shot](https://rowboat.spaces.x.rowboatlabs.com/s/01HXSPACE00000000000000000/b/${hash}?name=shot.png)`
        expect(rewriteBlobLinks(old, refs)).not.toContain('https://rowboat.spaces.x.rowboatlabs.com')
        expect(rewriteBlobLinks(old, refs)).toContain(hash)
        // Another server's link is left alone.
        const other = `![x](https://spaces.x.rowboatlabs.com.evil.example/s/01HXSPACE00000000000000000/b/${hash})`
        expect(rewriteBlobLinks(other, refs)).toBe(other)
    })
})

// Every message from 2026-11-09 to 2026-11-24 links its attachments on the
// deployment's apex, where the one server lived; the org under it serves them.
describe('blob links on the deployment apex', () => {
    const refs = { orgId: 'org-rowboat', orgAddress: 'rowboat.spaces.x.rowboatlabs.com', spaceId: '01HXSPACE00000000000000000' } as unknown as Parameters<typeof rewriteBlobLinks>[1]
    const hash = 'b'.repeat(64)
    it('rewrite to this org, keeping the display query', () => {
        const flat = `[clip.mp4](https://spaces.x.rowboatlabs.com/s/01HXSPACE00000000000000000/b/${hash}?name=clip.mp4)`
        expect(rewriteBlobLinks(flat, refs)).toBe(`[clip.mp4](app://space-blob/org-rowboat/01HXSPACE00000000000000000/${hash}?name=clip.mp4)`)
        // The org's own links and a dev address with a port still rewrite.
        expect(rewriteBlobLinks(`![x](https://rowboat.spaces.x.rowboatlabs.com/s/01HXSPACE00000000000000000/b/${hash})`, refs)).toContain('app://space-blob/')
        const dev = { ...refs, orgAddress: 'rowboat.localhost:4272' }
        expect(rewriteBlobLinks(`![x](https://localhost:4272/s/01HXSPACE00000000000000000/b/${hash})`, dev)).toContain('app://space-blob/')
    })
    it('leave another org and anything above the apex alone', () => {
        for (const host of ['acme.spaces.x.rowboatlabs.com', 'x.rowboatlabs.com', 'spaces.x.rowboatlabs.com.evil.example']) {
            const body = `![x](https://${host}/s/01HXSPACE00000000000000000/b/${hash})`
            expect(rewriteBlobLinks(body, refs)).toBe(body)
        }
    })
})

// File mode's tree (2026-12-17, spaces-ux plans/files-view-two-modes.md): only the open file's folders open.
describe('the tree beside an open file', () => {
    const tree = buildFileTree([
        { id: '1', path: 'qa/code-block-copy/report.md', version: 1, updatedAt: '' },
        { id: '2', path: 'qa/scroll/report.md', version: 1, updatedAt: '' },
        { id: '3', path: 'plans/launch.md', version: 1, updatedAt: '' },
    ] as Parameters<typeof buildFileTree>[0])

    it('names a file\'s folders, outermost first', () => {
        expect(ancestorsOf('qa/code-block-copy/report.md')).toEqual(['qa', 'qa/code-block-copy'])
        expect(ancestorsOf('README.md')).toEqual([])
        expect(ancestorsOf(undefined)).toEqual([])
    })

    it('folds every folder except the open file\'s path', () => {
        expect([...collapsedExcept(tree, 'qa/code-block-copy/report.md')].sort()).toEqual(['plans', 'qa/scroll'])
        expect([...collapsedExcept(tree, undefined)].sort()).toEqual(['plans', 'qa', 'qa/code-block-copy', 'qa/scroll'])
    })
})
