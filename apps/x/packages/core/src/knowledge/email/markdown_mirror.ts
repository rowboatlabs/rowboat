import fs from 'fs';

/** Drop a leading YAML frontmatter block, returning just the document body. */
export function stripLeadingFrontmatter(content: string): string {
    if (!content.startsWith('---\n')) return content;
    const end = content.indexOf('\n---', 4);
    if (end === -1) return content;
    const afterClose = content.indexOf('\n', end + 4);
    if (afterClose === -1) return '';
    return content.slice(afterClose + 1).replace(/^\n+/, '');
}

/**
 * Rewrite an email markdown mirror only when its rendered body changed.
 * Classification frontmatter is not part of the provider-rendered body.
 */
export function writeEmailMarkdownIfChanged(mdPath: string, body: string): boolean {
    try {
        const existing = fs.readFileSync(mdPath, 'utf-8');
        if (stripLeadingFrontmatter(existing) === body) return false;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    fs.writeFileSync(mdPath, body);
    return true;
}
