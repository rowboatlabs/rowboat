// Whether a list that follows its newest message should scroll to its end again
// (2026-12-16, Gagan's recording: a thread opened from a notification, and a
// space, jumped between the same few scroll positions several times a second).
//
// A space's chat and a thread scroll to the end each time their content's
// height changes, while they follow the newest message. A scroll moves which
// rows are mounted, and a row that mounts can change the height again, so the
// two can feed each other: the screen flips between positions and draws blank
// frames. Two rules make that impossible:
//  - the end is followed only to a height not followed before (a loop comes
//    back to heights it has had; images and previews loading only grow it).
//    New rows start the count again;
//  - more than BURST scrolls within BURST_MS stop following altogether, until
//    you scroll back down or tap the arrow.

export const BURST = 16;
export const BURST_MS = 2000;

export type BottomPin = {
  /** The content is `height` tall and holds `rows` rows, at `now`: scroll to its end? */
  shouldPin: (height: number, rows: number, now: number) => boolean;
  /** Following again from here (you scrolled to the bottom, tapped the arrow, sent). */
  reset: () => void;
  /** Stopped by too many scrolls in a row. */
  tripped: () => boolean;
};

export function bottomPin(): BottomPin {
  let highest = -1;
  let rowCount = -1;
  let pins: number[] = [];
  let stopped = false;
  return {
    shouldPin(height, rows, now) {
      if (stopped) return false;
      if (rows !== rowCount) {
        rowCount = rows;
        highest = -1;
      }
      if (height <= highest) return false;
      highest = height;
      pins = pins.filter((at) => now - at < BURST_MS);
      pins.push(now);
      if (pins.length > BURST) {
        stopped = true;
        return false;
      }
      return true;
    },
    reset() {
      highest = -1;
      rowCount = -1;
      pins = [];
      stopped = false;
    },
    tripped: () => stopped,
  };
}
