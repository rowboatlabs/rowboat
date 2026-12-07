import { DEV_SERVER_URL } from './dev-server.js';
import { app, BrowserWindow, nativeTheme, screen } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { HuddleWindowPayload } from "@x/shared/dist/huddle.js";
import { dispatchUrl } from "./deeplink.js";
import { endAllLiveSessions } from "@x/core/dist/voice/live.js";

/**
 * The huddle window (2026-11-25, the user: "i want huddle to be a separate
 * window"): the whole huddle — pick the agent, the call, the review — in a
 * small window of its own, so the call stays in view while the person works
 * in the main window or elsewhere. One at a time: opening it again brings the
 * open one forward. During the call it floats above other windows; on the
 * review it grows and stops floating. Posting opens the thread in the main
 * window and closes this one.
 */

type Layout = "lobby" | "call" | "review";

const SIZES: Record<Layout, { width: number; height: number; minWidth: number; minHeight: number }> = {
    // The start is the call's size, so starting moves nothing (2026-12-01).
    lobby: { width: 400, height: 720, minWidth: 360, minHeight: 560 },
    // Tall enough for the panel under the face (2026-11-30).
    call: { width: 400, height: 720, minWidth: 360, minHeight: 560 },
    review: { width: 600, height: 760, minWidth: 480, minHeight: 560 },
};

let huddleWin: BrowserWindow | null = null;
let currentPayload: HuddleWindowPayload | null = null;

export function getHuddlePayload(): HuddleWindowPayload | null {
    return currentPayload;
}

export function openHuddleWindow(payload: HuddleWindowPayload): void {
    if (huddleWin && !huddleWin.isDestroyed()) {
        // A huddle is already open: bring it forward rather than drop it.
        if (huddleWin.isMinimized()) huddleWin.restore();
        huddleWin.show();
        huddleWin.focus();
        return;
    }
    currentPayload = payload;
    currentLayout = "lobby";

    const dir = path.dirname(fileURLToPath(import.meta.url));
    const preloadPath = app.isPackaged
        ? path.join(dir, "../preload/dist/preload.js")
        : path.join(dir, "../../../preload/dist/preload.js");

    // Top-right of the display the person is on, clear of the menu bar.
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const size = SIZES.lobby;
    const win = new BrowserWindow({
        ...size,
        x: workArea.x + workArea.width - size.width - 24,
        y: workArea.y + 24,
        show: false,
        title: "Huddle",
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 14, y: 16 },
        // The window's background per appearance, so nothing flashes before the first paint: the theme's --background (renderer styles/theme.css; the huddle's own palette went 2026-12-07).
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#212121" : "#ffffff",
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            preload: preloadPath,
        },
    });
    win.once("ready-to-show", () => win.show());
    win.on("closed", () => {
        if (huddleWin === win) {
            huddleWin = null;
            currentPayload = null;
        }
        // A window that closes mid-call never hangs up itself, and OpenAI keeps a call going
        // after its WebRTC peer vanishes (checked 2026-12-02): hang up what the gateway runs.
        endAllLiveSessions();
    });
    huddleWin = win;

    if (app.isPackaged) win.loadURL("app://-/index.html#huddle");
    else win.loadURL(`${DEV_SERVER_URL}/#huddle`);
}

let currentLayout: Layout = "lobby";

/** Fits the window to a step: floating during the call, larger for the review. */
export function setHuddleLayout(layout: Layout): void {
    currentLayout = layout;
    const win = huddleWin;
    if (!win || win.isDestroyed()) return;
    // Full view (2026-11-25) is the person's choice: a step change keeps it.
    if (win.isMaximized() || win.isFullScreen()) {
        win.setMinimumSize(SIZES[layout].minWidth, SIZES[layout].minHeight);
        win.setAlwaysOnTop(false);
        return;
    }
    fit(win, layout);
}

function fit(win: BrowserWindow, layout: Layout): void {
    const size = SIZES[layout];
    win.setMinimumSize(size.minWidth, size.minHeight);
    const bounds = win.getBounds();
    if (bounds.width !== size.width || bounds.height !== size.height) {
        // Grow from the same top-right corner, kept on screen.
        const { workArea } = screen.getDisplayMatching(bounds);
        const right = bounds.x + bounds.width;
        const x = Math.max(workArea.x, Math.min(right - size.width, workArea.x + workArea.width - size.width));
        const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - size.height));
        win.setBounds({ x, y, width: size.width, height: size.height }, true);
    }
    win.setAlwaysOnTop(layout === "call", "floating");
}

/** Opens a thread in the main window; the call goes on. */
export function openHuddleThread(args: { orgId: string; spaceId: string; rootMessageId: string }): void {
    const target = new URLSearchParams({ type: "spaces", orgId: args.orgId, spaceId: args.spaceId, threadRootId: args.rootMessageId });
    dispatchUrl(`rowboat://open?${target.toString()}`);
}

/** The huddle was posted: open its thread in the main window, then close this one. */
export function huddlePosted(args: { orgId: string; spaceId: string; rootMessageId: string }): void {
    openHuddleThread(args);
    const win = huddleWin;
    if (win && !win.isDestroyed()) win.destroy();
}

/**
 * Full view (2026-11-25, the user: "add an option to maximise that huddle
 * into full view"): fill the screen, or go back to the small floating call.
 * The renderer lays itself out by the window's width, so maximizing from the
 * green button or a title-bar double-click looks the same.
 */
export function setHuddleExpanded(expanded: boolean): void {
    const win = huddleWin;
    if (!win || win.isDestroyed()) return;
    if (expanded) {
        win.setAlwaysOnTop(false);
        win.maximize();
        return;
    }
    // Back to the step's own size, from a maximize or from a window dragged wide.
    if (win.isMaximized()) {
        win.once("unmaximize", () => { if (!win.isDestroyed()) fit(win, currentLayout); });
        win.unmaximize();
        return;
    }
    fit(win, currentLayout);
}
