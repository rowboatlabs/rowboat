import { webContents } from 'electron';
import { createQuitDrain, type DrainOutcome } from '@x/shared/dist/email-quit-drain.js';

// Flush on quit (2026-12-21): before-quit waits for the email view's held
// triage actions (undo window) and any mailbox call still running, so a quit
// right after `e`/`#`/`h`/Shift+M no longer drops the action. The pure part
// lives in @x/shared/email-quit-drain; this is the Electron glue.

export const emailQuitDrain = createQuitDrain();

const flushWaiters = new Map<string, () => void>();
let nextRequestId = 0;
const watchedSenders = new Set<number>();

/** The email view's report of how much it holds or is still sending. */
export function reportHeld(sender: Electron.WebContents, count: number): void {
  emailQuitDrain.setHeld(sender.id, count);
  if (watchedSenders.has(sender.id)) return;
  // A page that is gone (reloaded, crashed, closed) holds nothing: it sent
  // what it could on pagehide, and those calls are tracked on their own.
  watchedSenders.add(sender.id);
  const forget = () => emailQuitDrain.forget(sender.id);
  sender.on('did-navigate', forget);
  sender.on('render-process-gone', forget);
  sender.once('destroyed', () => {
    forget();
    watchedSenders.delete(sender.id);
  });
}

/** The email view's answer to email:flushPending. */
export function flushAcknowledged(requestId: string): void {
  flushWaiters.get(requestId)?.();
  flushWaiters.delete(requestId);
}

function askRenderersToFlush(rendererIds: number[]): Promise<void> {
  const asks = rendererIds.map((id) => {
    const contents = webContents.fromId(id);
    if (!contents || contents.isDestroyed()) {
      emailQuitDrain.forget(id);
      return Promise.resolve();
    }
    const requestId = `flush-${++nextRequestId}`;
    return new Promise<void>((resolve) => {
      flushWaiters.set(requestId, resolve);
      contents.send('email:flushPending', { requestId });
    });
  });
  return Promise.all(asks).then(() => undefined);
}

/** Wait for held and in-flight email actions; resolves within the drain's timeout. */
export function drainEmailBeforeQuit(): Promise<DrainOutcome> {
  return emailQuitDrain.drain(askRenderersToFlush).finally(() => flushWaiters.clear());
}
