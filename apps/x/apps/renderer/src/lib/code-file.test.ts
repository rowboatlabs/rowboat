import { describe, expect, it } from 'vitest'
import { isCodePath, isTextMime } from './code-file'

// Which space files show as code (2026-12-23).
describe('code files', () => {
    it('knows code and plain text, and leaves files with their own viewer alone', () => {
        expect(['src/server.ts', 'a.py', 'config.json', 'notes.txt', 'Dockerfile', 'ci.yaml', 'x.go'].map(isCodePath)).toEqual([true, true, true, true, true, true, true])
        expect(['README.md', 'page.html', 'data.csv', 'data.tsv', 'deck.pptx', 'photo.png', 'report.pdf'].map(isCodePath)).toEqual([false, false, false, false, false, false, false])
    })

    it('reads only text-shaped uploads', () => {
        expect(['text/plain', 'application/json', 'application/octet-stream', 'text/x-python; charset=utf-8'].map(isTextMime)).toEqual([true, true, true, true])
        expect(['image/png', 'application/pdf', 'application/zip'].map(isTextMime)).toEqual([false, false, false])
    })
})
