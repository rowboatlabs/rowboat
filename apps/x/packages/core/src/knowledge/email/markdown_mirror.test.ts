import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { writeEmailMarkdownIfChanged } from './markdown_mirror.js';

const BODY = '# Subject\n\n**Thread ID:** t1\n';

describe('writeEmailMarkdownIfChanged', () => {
    it('writes a new mirror', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-mirror-new-'));
        const mdPath = path.join(dir, 't1.md');

        expect(writeEmailMarkdownIfChanged(mdPath, BODY)).toBe(true);
        expect(fs.readFileSync(mdPath, 'utf-8')).toBe(BODY);
    });

    it('preserves frontmatter and mtime when only classified_at would change', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-mirror-same-'));
        const mdPath = path.join(dir, 't1.md');
        const stamped = `---\nimportance: important\ncategory: correspondence\nknowledge: extract\nclassified_at: "sentinel"\n---\n\n${BODY}`;
        fs.writeFileSync(mdPath, stamped);
        const oldMtime = new Date('2026-01-01T00:00:00Z');
        fs.utimesSync(mdPath, oldMtime, oldMtime);

        expect(writeEmailMarkdownIfChanged(mdPath, BODY)).toBe(false);
        expect(fs.readFileSync(mdPath, 'utf-8')).toBe(stamped);
        expect(fs.statSync(mdPath).mtime).toEqual(oldMtime);
    });

    it('rewrites a changed body', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-mirror-changed-'));
        const mdPath = path.join(dir, 't1.md');
        fs.writeFileSync(mdPath, `---\nclassified_at: "sentinel"\n---\n\n${BODY}`);
        const nextBody = `${BODY}\nNew reply\n`;

        expect(writeEmailMarkdownIfChanged(mdPath, nextBody)).toBe(true);
        expect(fs.readFileSync(mdPath, 'utf-8')).toBe(nextBody);
    });
});
