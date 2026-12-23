// What a spreadsheet viewer is shown of a parsed workbook: its sheets, a window of rows, and the
// cells a search finds. Shared by core's spreadsheet:load (the desktop) and the web app, which
// parses in the tab (2026-12-23, Gagan in rowboat: CSVs didn't open on the web). Both pass in
// their own SheetJS module, so this file depends on none.

export type CellValue = string | number | boolean | null;
export type SpreadsheetFormat = 'xlsx' | 'xls' | 'csv' | 'tsv';
export interface SheetMeta { name: string; rowCount: number; columnCount: number }

/** Columns past this never render, so neither the window nor a search reaches them. */
export const MAX_WINDOW_COLUMNS = 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type XLSXModule = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Workbook = any;

export function spreadsheetFormatOf(inputPath: string): SpreadsheetFormat {
    const dot = inputPath.lastIndexOf('.');
    const ext = dot >= 0 ? inputPath.slice(dot + 1).toLowerCase() : '';
    if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'tsv') return ext;
    throw new Error(`Unsupported spreadsheet format '.${ext}'. Supported: .xlsx, .xls, .csv, .tsv`);
}

export function sheetDimensions(XLSX: XLSXModule, ws: unknown): { rowCount: number; columnCount: number } {
    const ref = (ws as Record<string, unknown> | undefined)?.['!ref'];
    if (!ref) return { rowCount: 0, columnCount: 0 };
    const range = XLSX.utils.decode_range(ref);
    return { rowCount: range.e.r + 1, columnCount: range.e.c + 1 };
}

export function sheetMetas(XLSX: XLSXModule, wb: Workbook): SheetMeta[] {
    return wb.SheetNames.map((name: string) => ({ name, ...sheetDimensions(XLSX, wb.Sheets[name]) }));
}

export function resolveSheet(wb: Workbook, format: SpreadsheetFormat, name: string | undefined): string {
    if (name === undefined) {
        if (wb.SheetNames.length === 0) throw new Error('Workbook has no sheets');
        return wb.SheetNames[0];
    }
    if (!wb.SheetNames.includes(name)) {
        if (format === 'csv' || format === 'tsv') {
            throw new Error(`CSV files have a single sheet ('${wb.SheetNames[0]}'); omit the sheet parameter`);
        }
        throw new Error(`Sheet '${name}' not found. Available: ${wb.SheetNames.join(', ')}`);
    }
    return name;
}

export function toCellValue(value: unknown): CellValue {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (value instanceof Date) return value.toISOString();
    return String(value);
}

function readWindow(XLSX: XLSXModule, ws: unknown, offset: number, limit: number, rowCount: number, columnCount: number): {
    rows: CellValue[][];
    display: (string | null)[][];
} {
    if (rowCount === 0 || offset >= rowCount) return { rows: [], display: [] };
    const range = {
        s: { r: offset, c: 0 },
        e: { r: Math.min(offset + limit, rowCount) - 1, c: Math.min(columnCount, MAX_WINDOW_COLUMNS) - 1 },
    };
    const raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true, range }) as unknown[][];
    const formatted = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true, raw: false, range }) as unknown[][];
    return {
        rows: raw.map((row) => row.map(toCellValue)),
        display: formatted.map((row) => row.map((v) => (v === null || v === undefined ? null : String(v)))),
    };
}

export interface SheetWindow {
    sheets: SheetMeta[];
    activeSheet: string;
    rows: CellValue[][];
    display: (string | null)[][];
    firstRow: CellValue[] | null;
    firstRowDisplay: (string | null)[] | null;
    offset: number;
    totalRows: number;
    totalColumns: number;
}

export function sheetWindow(XLSX: XLSXModule, wb: Workbook, format: SpreadsheetFormat, sheet: string | undefined, offset: number, limit: number): SheetWindow {
    if (offset < 0 || limit < 1) throw new Error('offset must be >= 0 and limit >= 1');
    const activeSheet = resolveSheet(wb, format, sheet);
    const ws = wb.Sheets[activeSheet];
    const { rowCount, columnCount } = sheetDimensions(XLSX, ws);
    const win = readWindow(XLSX, ws, offset, limit, rowCount, columnCount);
    // Row 1 rides along on every window so the viewer can pin it as a header
    // while paging through the rest of the sheet.
    const first = offset === 0 && win.rows.length > 0
        ? { rows: win.rows.slice(0, 1), display: win.display.slice(0, 1) }
        : readWindow(XLSX, ws, 0, 1, rowCount, columnCount);
    return {
        sheets: sheetMetas(XLSX, wb),
        activeSheet,
        rows: win.rows,
        display: win.display,
        firstRow: first.rows[0] ?? null,
        firstRowDisplay: first.display[0] ?? null,
        offset,
        totalRows: rowCount,
        totalColumns: columnCount,
    };
}

export function findCells(XLSX: XLSXModule, wb: Workbook, format: SpreadsheetFormat, sheet: string | undefined, query: string, maxMatches = 1000): {
    activeSheet: string;
    matches: Array<{ row: number; col: number }>;
    total: number;
} {
    const activeSheet = resolveSheet(wb, format, sheet);
    const needle = query.trim().toLowerCase();
    if (!needle) return { activeSheet, matches: [], total: 0 };
    const ws = wb.Sheets[activeSheet];
    const matches: Array<{ row: number; col: number }> = [];
    for (const [key, cell] of Object.entries(ws)) {
        if (key.startsWith('!')) continue;
        const c = cell as { v?: unknown; w?: string } | null;
        if (!c || typeof c !== 'object' || c.v === undefined || c.v === null) continue;
        const addr = XLSX.utils.decode_cell(key);
        if (addr.c >= MAX_WINDOW_COLUMNS) continue;
        const display = typeof c.w === 'string' ? c.w.toLowerCase() : '';
        const raw = typeof c.v === 'object' ? '' : String(c.v).toLowerCase();
        if (display.includes(needle) || raw.includes(needle)) matches.push({ row: addr.r, col: addr.c });
    }
    matches.sort((a, b) => (a.row - b.row) || (a.col - b.col));
    return { activeSheet, matches: matches.slice(0, maxMatches), total: matches.length };
}
