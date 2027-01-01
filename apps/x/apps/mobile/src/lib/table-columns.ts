// Column widths for a markdown table on the phone (2026-12-15). The renderer's
// default gives every cell flex: 1, so a wide table squeezed into the screen
// and wrapped a letter per line. Each column now gets a width from its longest
// cell, and the table scrolls sideways when the columns add up past the screen.

/** The parts of a react-native-markdown-display AST node this reads. */
export interface TableNode {
  type: string;
  content?: string;
  children: TableNode[];
}

// Cell text is 14pt: about 8.5pt a character leaves room for bold headers and
// wide glyphs ($, ~, digits), plus the cell's padding.
const CHAR_WIDTH = 8.5;
const PADDING = 20;
// A column never narrower than a short number, nor wider than reads well;
// longer cells wrap inside it.
const MIN_WIDTH = 44;
const MAX_WIDTH = 220;

function textOf(node: TableNode): string {
  return (node.content ?? '') + node.children.map(textOf).join('');
}

function rowsOf(node: TableNode): TableNode[] {
  if (node.type === 'tr') return [node];
  return node.children.flatMap(rowsOf);
}

/** One width per column, from the longest cell in it. */
export function columnWidths(table: TableNode): number[] {
  const longest: number[] = [];
  for (const row of rowsOf(table)) {
    row.children.forEach((cell, i) => {
      longest[i] = Math.max(longest[i] ?? 0, textOf(cell).length);
    });
  }
  return Array.from(longest, (chars = 0) =>
    Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(chars * CHAR_WIDTH) + PADDING)),
  );
}

const cache = new WeakMap<TableNode, number[]>();

/** The same, kept per parsed table, since every cell asks. */
export function columnWidthsCached(table: TableNode): number[] {
  let widths = cache.get(table);
  if (!widths) {
    widths = columnWidths(table);
    cache.set(table, widths);
  }
  return widths;
}
