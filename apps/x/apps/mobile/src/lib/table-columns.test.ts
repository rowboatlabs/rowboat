import { describe, expect, it } from 'vitest';

import { columnWidths, type TableNode } from './table-columns';

const text = (content: string): TableNode => ({ type: 'text', content, children: [] });
const cell = (type: 'th' | 'td', content: string): TableNode => ({
  type,
  children: [{ type: 'inline', children: [text(content)] }],
});
const row = (type: 'th' | 'td', cells: string[]): TableNode => ({ type: 'tr', children: cells.map((c) => cell(type, c)) });

describe('columnWidths', () => {
  it('sizes each column by its longest cell, within bounds', () => {
    const table: TableNode = {
      type: 'table',
      children: [
        { type: 'thead', children: [row('th', ['#', 'Harness + model', 'Overall'])] },
        { type: 'tbody', children: [row('td', ['1', 'Antigravity', '80.3']), row('td', ['2', 'x'.repeat(200), '7'])] },
      ],
    };
    const [num, name, overall] = columnWidths(table);
    expect(num).toBe(44);
    expect(name).toBe(220);
    expect(overall).toBeGreaterThan(44);
    expect(overall).toBeLessThan(name);
  });

  it('counts text inside inline formatting', () => {
    const bold: TableNode = { type: 'td', children: [{ type: 'strong', children: [text('a much longer value')] }] };
    const table: TableNode = { type: 'table', children: [{ type: 'tr', children: [bold] }] };
    expect(columnWidths(table)[0]).toBeGreaterThan(44);
  });
});
