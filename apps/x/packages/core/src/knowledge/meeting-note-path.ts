import fs from 'fs';
import path from 'path';

/**
 * Where to write a synced meeting's note: `<name>.md`, unless that file does not
 * contain `idLine`, the line that names the meeting in its note. Such a file is
 * another meeting's or the user's own, and writing to it would lose it, so the
 * end of the meeting id is added to the name (2026-12-30, #1930).
 */
export function meetingNotePath(dir: string, name: string, meetingId: string, idLine: string): string {
    const nameWithId = `${name}-${meetingId.replace(/[^A-Za-z0-9]/g, '').slice(-8)}`;
    let free: string | undefined;
    for (let n = 1; ; n++) {
        const candidate = n === 1 ? name : n === 2 ? nameWithId : `${nameWithId}-${n}`;
        const filePath = path.join(dir, `${candidate}.md`);
        if (fs.existsSync(filePath)) {
            if (fs.readFileSync(filePath, 'utf-8').includes(idLine)) return filePath;
            continue;
        }
        // The plain name can be free again (its note was deleted) while this
        // meeting already has a note under the longer one, so look there first.
        free ??= filePath;
        if (n > 1) return free;
    }
}
