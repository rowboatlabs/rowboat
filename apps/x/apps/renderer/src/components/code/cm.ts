import { EditorView, lineNumbers } from '@codemirror/view'
import { EditorState, type Extension } from '@codemirror/state'
import {
  HighlightStyle,
  LanguageDescription,
  bracketMatching,
  syntaxHighlighting,
} from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { tags } from '@lezer/highlight'

// Shared CodeMirror setup for the Code section's read-only viewers
// (file viewer + diff viewer). Every colour is a theme role (2026-12-07,
// consistent-ui theme): CodeMirror takes var() strings, so one definition
// serves both appearances and a theme switch restyles without a rebuild.
// `isDark` only picks CodeMirror's own base defaults.

// Syntax hues are the theme's, by what they mean where that lines up: strings
// are success, keywords progress, literals and types warning, calls and links
// link, comments muted ink. Names stay plain ink.
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: 'var(--progress)' },
  { tag: [tags.string, tags.special(tags.string), tags.character, tags.inserted, tags.processingInstruction], color: 'var(--success)' },
  {
    tag: [
      tags.number, tags.bool, tags.atom, tags.color, tags.constant(tags.name), tags.standard(tags.name),
      tags.special(tags.variableName), tags.typeName, tags.className, tags.namespace, tags.annotation,
      tags.self, tags.changed, tags.regexp, tags.escape,
    ],
    color: 'var(--warning)',
  },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName, tags.macroName, tags.url], color: 'var(--link)' },
  { tag: tags.link, color: 'var(--link)', textDecoration: 'underline' },
  { tag: [tags.meta, tags.comment], color: 'var(--muted-foreground)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--ink-secondary)' },
  { tag: [tags.deleted, tags.invalid], color: 'var(--destructive)' },
  { tag: [tags.heading, tags.strong], fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
])

const wash = (role: string, percent: number) => `color-mix(in srgb, var(${role}) ${percent}%, transparent)`

export function cmBaseExtensions(isDark: boolean): Extension[] {
  const bg = 'var(--background)'
  const panelBg = 'var(--muted)'
  const text = 'var(--foreground)'
  const muted = 'var(--muted-foreground)'
  const border = 'var(--border)'

  return [
    lineNumbers(),
    bracketMatching(),
    syntaxHighlighting(highlight, { fallback: true }),
    EditorView.lineWrapping,
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    EditorView.theme(
      {
        '&': {
          backgroundColor: bg,
          color: text,
          fontSize: 'var(--text-sm)',
          height: '100%',
        },
        '.cm-editor': {
          backgroundColor: bg,
          color: text,
        },
        '.cm-content': {
          caretColor: text,
        },
        '.cm-scroller': {
          fontFamily: 'var(--font-code)',
          overflow: 'auto',
        },
        '.cm-line': {
          color: text,
        },
        '.cm-gutters': {
          backgroundColor: panelBg,
          borderRight: `1px solid ${border}`,
          color: muted,
        },
        '.cm-activeLine': {
          backgroundColor: 'var(--accent)',
        },
        '.cm-activeLineGutter': {
          backgroundColor: 'var(--accent)',
        },
        '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
          backgroundColor: wash('--link', 25),
        },
        '.cm-panels, .cm-panel': {
          backgroundColor: panelBg,
          color: text,
          borderColor: border,
        },
        '.cm-mergeView': {
          backgroundColor: bg,
          color: text,
        },
        '.cm-mergeViewEditors': {
          backgroundColor: bg,
        },
        '.cm-mergeView .cm-editor': {
          borderColor: border,
        },
        '.cm-changedLine': {
          backgroundColor: wash('--link', 10),
        },
        '.cm-deletedChunk': {
          backgroundColor: wash('--destructive', 12),
        },
        '.cm-insertedLine, .cm-insertedChunk': {
          backgroundColor: wash('--success', 12),
        },
        '&.cm-focused': { outline: 'none' },
        // GitHub-style expander bar for folded unchanged regions (@codemirror/merge).
        '.cm-collapsedLines': {
          backgroundColor: wash('--link', 10),
          backgroundImage: 'none',
          color: 'var(--link)',
          padding: '4px 12px',
          fontSize: 'var(--text-xs)',
          cursor: 'pointer',
        },
        '.cm-collapsedLines:hover': {
          backgroundColor: wash('--link', 18),
        },
      },
      { dark: isDark },
    ),
  ]
}

// Resolve a language extension from the filename (lazy-loaded; Vite splits
// each language into its own chunk).
export async function cmLanguageFor(filename: string): Promise<Extension | null> {
  const desc = LanguageDescription.matchFilename(languages, filename)
  if (!desc) return null
  try {
    return await desc.load()
  } catch {
    return null
  }
}
