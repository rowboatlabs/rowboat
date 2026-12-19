import { Component, memo, useMemo, type ReactNode } from 'react';
import { Image, Platform, ScrollView, Text, View } from 'react-native';
import * as markdownDisplay from 'react-native-markdown-display';
import { AstRenderer, MarkdownIt, parser, renderRules, type ASTNode } from 'react-native-markdown-display';
// @ts-expect-error no types shipped
import texmath from 'markdown-it-texmath';

import { columnWidthsCached, type TableNode } from '@/lib/table-columns';
import { useColors, type Colors } from '@/theme/colors';

// Math pipeline (the ChatterUI recipe): texmath tokenizes $…$/$$…$$ and
// \(…\)/\[…\] into math_* tokens; MathJax→SVG typesets them natively (no
// WebView, Expo Go safe). The stub engine stops texmath require()-ing katex —
// markdown-display walks tokens itself and never calls md.renderer.
// `breaks` because typed line breaks reach here as plain newlines — the mobile
// composer is a TextInput and the desktop one serializes Shift+Enter the same
// way — and a chat line break has to survive without a blank line after it.
const markdownIt = MarkdownIt({ typographer: true, breaks: true }).use(texmath, {
  delimiters: ['dollars', 'brackets'],
  engine: { renderToString: () => '' },
});
// Notes are documents, not chat (2026-10-28): a single newline joins lines
// into one paragraph, as on the desktop editor.
const documentMarkdownIt = MarkdownIt({ typographer: true, breaks: false }).use(texmath, {
  delimiters: ['dollars', 'brackets'],
  engine: { renderToString: () => '' },
});

// The renderer has a known crash on pathological TeX — fail soft to raw text.
class MathBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// Typesetting is CPU-heavy — memo on the TeX string so streaming re-renders
// don't re-typeset every earlier equation.
const MathSegment = memo(function MathSegment({ tex, fontSize, color, block }: {
  tex: string;
  fontSize: number;
  color: string;
  block?: boolean;
}) {
  const fallback = (
    <Text selectable style={{ fontFamily: MONO, fontSize: 13.5, color }}>
      {tex}
    </Text>
  );
  // Loaded with the first equation (2026-12-14): MathJax is most of what the
  // chat screen loads, and it was loaded on the first chat you opened, in the
  // middle of the push, for messages that nearly never hold one.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const MathJaxSvg = (require('react-native-mathjax-svg') as typeof import('react-native-mathjax-svg')).default;
  const svg = (
    <MathBoundary fallback={fallback}>
      <MathJaxSvg fontSize={fontSize} color={color}>
        {tex}
      </MathJaxSvg>
    </MathBoundary>
  );
  if (!block) return svg;
  // Wide equations scroll sideways instead of clipping at the screen edge.
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // width 100% claims a full row inside a wrapping paragraph, so promoted
      // inline math never shares a line (and never overlaps) with prose.
      style={{ marginVertical: 10, width: '100%' }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: 2 }}
    >
      {svg}
    </ScrollView>
  );
});

// Tall constructs (fractions, big operators, matrices) can't sit inside a
// text line without colliding with neighbors — promote them to display math,
// like the big chat apps do.
const TALL_TEX = /\\frac|\\dfrac|\\sum|\\prod|\\int|\\begin\{|\\over(?![a-z])|\\stackrel|\\substack|\\binom/;


// Chat markdown, tuned to read like the top chat apps: comfortable body
// leading, quiet mono code surfaces, restrained headings, minimal quote bar.
// One component so every markdown surface (chat, notes) renders identically.

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

const stylesFor = (colors: Colors) => ({
  body: { color: colors.label, fontSize: 16, lineHeight: 24 },
  // row+wrap so inline math SVGs sit inside the text line (plain
  // paragraphs have a single Text child and are unaffected).
  // flex-end (not center) — centering tall children makes wrapped rows
  // overlay their neighbors.
  paragraph: { marginTop: 0, marginBottom: 10, flexDirection: 'row' as const, flexWrap: 'wrap' as const, alignItems: 'flex-end' as const },
  heading1: { fontSize: 22, fontWeight: '700' as const, lineHeight: 28, marginTop: 18, marginBottom: 8, color: colors.label },
  heading2: { fontSize: 19, fontWeight: '700' as const, lineHeight: 25, marginTop: 16, marginBottom: 6, color: colors.label },
  heading3: { fontSize: 17, fontWeight: '600' as const, lineHeight: 23, marginTop: 14, marginBottom: 4, color: colors.label },
  heading4: { fontSize: 16, fontWeight: '600' as const, marginTop: 12, marginBottom: 4, color: colors.label },
  heading5: { fontSize: 15, fontWeight: '600' as const, marginTop: 10, marginBottom: 2, color: colors.label },
  heading6: { fontSize: 14, fontWeight: '600' as const, marginTop: 10, marginBottom: 2, color: colors.secondaryLabel },
  strong: { fontWeight: '600' as const },
  em: { fontStyle: 'italic' as const },
  link: { color: colors.label, textDecorationLine: 'underline' as const },
  bullet_list: { marginBottom: 10 },
  ordered_list: { marginBottom: 10 },
  list_item: { marginBottom: 4, flexDirection: 'row' as const },
  bullet_list_icon: { color: colors.tertiaryLabel, fontSize: 16, lineHeight: 24, marginLeft: 2, marginRight: 8 },
  ordered_list_icon: { color: colors.tertiaryLabel, fontSize: 15, lineHeight: 24, marginLeft: 2, marginRight: 8, fontVariant: ['tabular-nums'] as const },
  code_inline: {
    fontFamily: MONO, fontSize: 13.5,
    backgroundColor: colors.secondaryBackground, color: colors.label,
    borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1,
    borderWidth: 0,
  },
  code_block: {
    fontFamily: MONO, fontSize: 13, lineHeight: 19,
    backgroundColor: colors.secondaryBackground, color: colors.label,
    borderRadius: 10, borderCurve: 'continuous' as const, borderWidth: 0,
    padding: 12, marginBottom: 10,
  },
  fence: {
    fontFamily: MONO, fontSize: 13, lineHeight: 19,
    backgroundColor: colors.secondaryBackground, color: colors.label,
    borderRadius: 10, borderCurve: 'continuous' as const, borderWidth: 0,
    padding: 12, marginBottom: 10,
  },
  blockquote: {
    backgroundColor: 'transparent',
    borderLeftWidth: 3, borderLeftColor: colors.separator,
    paddingLeft: 12, paddingVertical: 2, marginLeft: 0, marginBottom: 10,
  },
  hr: { backgroundColor: colors.separator, height: 1, marginVertical: 16 },
  table: { borderWidth: 1, borderColor: colors.separator, borderRadius: 8, marginBottom: 10, overflow: 'hidden' as const },
  thead: {},
  // No flex: 1 (the library's default): the table rules below size columns.
  th: { flex: undefined, padding: 8, fontSize: 14, lineHeight: 20, fontWeight: '600' as const },
  td: { flex: undefined, padding: 8, fontSize: 14, lineHeight: 20, borderTopWidth: 1, borderColor: colors.separator },
  tr: { borderBottomWidth: 0, flexDirection: 'row' as const },
});

const rulesFor = (colors: Colors) => {
  const inline = (node: { key: string; content: string }) =>
    TALL_TEX.test(node.content) ? (
      <MathSegment key={node.key} tex={node.content} fontSize={15} color={colors.label} block />
    ) : (
      <MathSegment key={node.key} tex={node.content} fontSize={15} color={colors.label} />
    );
  const block = (node: { key: string; content: string }) => (
    <MathSegment key={node.key} tex={node.content} fontSize={16} color={colors.label} block />
  );
  // All four texmath token types — an unregistered type renders as NOTHING
  // (markdown-display's `unknown` rule returns null), which silently eats
  // chat content.
  // Default image rule: plain RN Image with the key passed directly —
  // the library's own rule spreads {key} into JSX (React 19 warning).
  // Screens with authed sources override this via extraRules.
  const image = (node: { key: string; attributes: { src?: string } }) =>
    node.attributes.src ? (
      <Image
        key={node.key}
        source={{ uri: node.attributes.src }}
        style={{ width: '100%', height: 200, borderRadius: 8, marginVertical: 6 }}
        resizeMode="contain"
      />
    ) : null;
  // Tables (2026-12-15): every column as wide as its longest cell and the
  // table scrolling sideways, instead of squeezed to the screen. A cell's basis
  // is its column's width, so rows line up; flexGrow lets a narrow table still
  // fill the message width.
  const table = (node: ASTNode, children: ReactNode, _parent: ASTNode[], styles: Record<string, object>) => (
    <View key={node.key} style={styles._VIEW_SAFE_table}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: '100%' }}>
        <View style={{ flexGrow: 1 }}>{children}</View>
      </ScrollView>
    </View>
  );
  const cell = (kind: 'th' | 'td') => (node: ASTNode, children: ReactNode, parent: ASTNode[], styles: Record<string, object>) => {
    const tableNode = parent.find((p) => p.type === 'table');
    const width = tableNode ? columnWidthsCached(tableNode as unknown as TableNode)[node.index] : undefined;
    return (
      <View key={node.key} style={[styles[`_VIEW_SAFE_${kind}`], width ? { flexBasis: width, flexGrow: 1, flexShrink: 0 } : { flex: 1 }]}>
        {children}
      </View>
    );
  };
  return {
    table,
    th: cell('th'),
    td: cell('td'),
    math_inline: inline,
    math_inline_double: block,
    math_block: block,
    math_block_eqno: block,
    image,
  };
};

// Exported by the library, missing from its types.
const { styles: baseStyles, removeTextStyleProps } = markdownDisplay as unknown as { styles: Record<string, object>; removeTextStyleProps: (style: object) => object };

// One set per theme (2026-12-14). markdown-display merges its styles with ours
// and strips the text ones, for each message it draws, always to the same
// result: while scrolling that cost more than parsing the messages.
const themes = new Map<Colors, { styles: object; rules: ReturnType<typeof rulesFor> }>();

function themeFor(colors: Colors) {
  let theme = themes.get(colors);
  if (!theme) {
    const ours = stylesFor(colors) as Record<string, object>;
    const merged: Record<string, object> = { ...ours };
    for (const [name, style] of Object.entries(baseStyles)) merged[name] = { ...style, ...ours[name] };
    // The library's own names for a style with the text properties taken out, for its View parts.
    for (const [name, style] of Object.entries(merged)) merged[`_VIEW_SAFE_${name}`] = removeTextStyleProps(style);
    theme = { styles: merged, rules: rulesFor(colors) };
    themes.set(colors, theme);
  }
  return theme;
}

// Parsed bodies, the newest few screens' worth: a row scrolled back to mounts
// again, and its text has not changed.
const PARSED_MAX = 200;
const parsed = { chat: new Map<string, ASTNode>(), document: new Map<string, ASTNode>() };

function parse(body: string, variant: 'chat' | 'document'): ASTNode {
  const kept = parsed[variant];
  let nodes = kept.get(body);
  if (nodes) kept.delete(body);
  else nodes = parser(body, ((ast: ASTNode) => ast) as never, variant === 'document' ? documentMarkdownIt : markdownIt) as ASTNode;
  kept.set(body, nodes);
  if (kept.size > PARSED_MAX) kept.delete(kept.keys().next().value!);
  return nodes;
}

const IMAGE_HANDLERS = ['data:image/png;base64', 'data:image/gif;base64', 'data:image/jpeg;base64', 'https://', 'http://'];
// The library's types leave out what its own Markdown component passes.
const Renderer = AstRenderer as unknown as new (
  rules: object, styles: object, onLinkPress: ((url: string) => boolean) | undefined, maxTopLevelChildren: null, topLevelMaxExceededItem: null, allowedImageHandlers: string[], defaultImageHandler: string, debugPrintTree: boolean,
) => { render: (nodes: ASTNode) => ReactNode };

// Memoized (2026-11-30, #1449): markdown-display parses again whenever its
// rules object changes, and a fresh merged object every render meant every
// row re-parsed on every list update.
export const ChatMarkdown = memo(function ChatMarkdown({ children, extraRules, onLinkPress, variant = 'chat' }: {
  children: string;
  /** 'document' for notes: newlines don't break lines. */
  variant?: 'chat' | 'document';
  /** Screen-specific render-rule overrides (e.g. authed images in notes). */
  extraRules?: Record<string, unknown>;
  /** Return false to claim a tapped link (the default opens it in the browser). */
  onLinkPress?: (url: string) => boolean;
}) {
  const colors = useColors();
  const renderer = useMemo(() => {
    const { styles, rules } = themeFor(colors);
    return new Renderer({ ...renderRules, ...rules, ...extraRules }, styles, onLinkPress, null, null, IMAGE_HANDLERS, 'https://', false);
  }, [colors, extraRules, onLinkPress]);
  return useMemo(() => renderer.render(parse(children, variant)), [renderer, children, variant]);
});
