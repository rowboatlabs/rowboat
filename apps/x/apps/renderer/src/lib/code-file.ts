import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/**
 * Which space files show as code (2026-12-23, Gagan in rowboat: a .ts or .py went through the
 * markdown viewer, which lost its indentation). Anything CodeMirror has a language for, plus
 * plain-text files, except the ones with a viewer of their own: Markdown renders as a page,
 * and HTML, CSV and TSV have their own viewers.
 */

const PLAIN_TEXT = new Set(['txt', 'text', 'log', 'env', 'ini', 'cfg', 'conf', 'gitignore', 'dockerignore', 'editorconfig', 'lock'])
const NOT_CODE = new Set(['md', 'markdown', 'mdx', 'html', 'htm', 'csv', 'tsv'])

function nameAndExt(path: string): { name: string; ext: string } {
    const name = path.split('/').pop() ?? path
    const dot = name.lastIndexOf('.')
    return { name, ext: dot >= 0 ? name.slice(dot + 1).toLowerCase() : '' }
}

export function isCodePath(path: string): boolean {
    const { name, ext } = nameAndExt(path)
    if (NOT_CODE.has(ext)) return false
    if (PLAIN_TEXT.has(ext)) return true
    return LanguageDescription.matchFilename(languages, name) !== null
}

/** The largest code file shown highlighted; past it the file is offered as a download. */
export const MAX_CODE_BYTES = 2 * 1024 * 1024

/**
 * Whether an uploaded file's bytes can be read as text. Harbor sniffs the mime from the bytes,
 * so a code file arrives as text/*, one of the text-shaped application types, or, when the
 * sniff finds nothing, octet-stream, which the extension then vouches for.
 */
export function isTextMime(mime: string): boolean {
    return mime.startsWith('text/')
        || /^application\/(json|javascript|ecmascript|typescript|xml|yaml|x-yaml|toml|x-sh|x-httpd-php|sql|graphql|octet-stream)(;|$)/.test(mime)
}
