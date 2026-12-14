import { useCallback, useEffect, useState } from 'react';
import { AppState, PixelRatio, View, type StyleProp, type ViewStyle } from 'react-native';
import * as Device from 'expo-device';
import { GLView, getWorkletContext, type ExpoWebGLRenderingContext } from 'expo-gl';
import { useIsFocused } from 'expo-router';
import { runOnJS, useFrameCallback, useSharedValue } from 'react-native-reanimated';

import { agentTint, orbTintIndex } from '@x/spaces-client/dist/huddle-orb-tint.js';
import { orbBegin, orbDraw, orbProgram, orbStep, type OrbInput, type OrbMode, type OrbProgram, type OrbState } from '@x/spaces-client/dist/huddle-orb.js';

import { useReduceMotion } from '@/components/huddle/reduce-motion';
import { ORB_PICTURES } from '@/components/orb-pictures';
import { Image } from '@/components/sf-image';
import { useColors } from '@/theme/colors';

// The agent in a huddle on the phone (2026-12-14, Gagan: the phone's orb "looks similar, but not
// exactly like web"): the desktop's own shader and easing (spaces-client huddle-orb.ts), run live in
// an expo-gl view. Only the big orbs are live (the call, the start screen, the intro); an avatar is
// the shader's still picture (assets/orbs, avatar.tsx), since a list can hold dozens.
//
// Each frame is drawn on the UI thread by a Reanimated frame callback: the JS thread only writes
// shared values when the call's state changes, and the voice level ten-odd times a second, as the
// call measures it. It stops off screen, in the background, and under Reduce Motion once it has
// drawn its still frame. Until the first frame, and wherever GL fails, it is the still picture.

export type { OrbMode };

// Under Reduce Motion it runs this long after a change, so the colour eases to its new state and holds.
const STILL_SETTLE_MS = 1500;
// The orb's level is read this often; the call measures it every 100 ms (use-huddle-call.ts).
const LEVEL_MS = 50;
// At most 30 fps (2026-12-14, Gagan: the live orb's CPU cost on a call): every second frame of a 60 Hz
// screen and every fourth of a ProMotion 120 Hz one. The gate sits between the two tick counts (27.8 ms,
// against 16.7/25 below and 33.3 above) so frame jitter can't drop it to 20 fps. Motion follows the
// timestamp, so the silk moves at the same speed, in fewer steps; the desktop draws at the display's rate.
const FRAME_MS = 1000 / 36;

// Live only on a device (2026-12-14, Gagan: the start screen's orb was blank in the simulator). The
// simulator has no GPU for GL, so the shader runs on the CPU: a frame took 145 ms (1.5 s for the first),
// against FRAME_MS. expo-gl queues every frame without waiting, so the queue only grew, no frame reached
// the screen, and the CPU stayed pinned. There it is the still picture, as where GL fails.
const LIVE = Device.isDevice;

type Drawn = { ctx: number; at: OrbProgram; state: OrbState; lastMs: number };

const silent = () => 0;

// The drawing buffer is at most 2x, as desktop caps its canvas (lib/huddle-orb.ts), so a 3x phone works
// out the shader for 2.25x fewer pixels (2026-12-14, review of #1693). expo-gl sizes its buffer from
// the screen's scale and the view's own frame, so the view is laid out smaller (2/3 on a 3x screen) and scaled up by a
// transform, which iOS applies to the finished layer, as a browser upscales the desktop's canvas.
const BUFFER_SCALE = Math.min(2, PixelRatio.get());
const SHRINK = BUFFER_SCALE / PixelRatio.get();

export function HuddleOrb({ id, size, mode = 'idle', muted = false, level = silent, active = true, style }: {
  id: string;
  /** The square's side; the sphere is two thirds of it. */
  size: number;
  mode?: OrbMode;
  muted?: boolean;
  /** Read every LEVEL_MS, so it stays out of React. */
  level?: () => number;
  /** False while its page is off screen (the intro's pager). */
  active?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const still = useReduceMotion();
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [ready, setReady] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(!LIVE);
  const [settling, setSettling] = useState(true);

  const ctx = useSharedValue(-1);
  const px = useSharedValue(Math.round(size * BUFFER_SCALE));
  const input = useSharedValue<OrbInput>({ mode, muted, level: 0, tint: agentTint(id), light: !colors.isDark, still });
  const loud = useSharedValue(0);
  const orb = useSharedValue<Drawn | null>(null);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    px.value = Math.round(size * BUFFER_SCALE);
  }, [size, px]);
  useEffect(() => {
    input.value = { mode, muted, level: 0, tint: agentTint(id), light: !colors.isDark, still };
  }, [mode, muted, id, colors.isDark, still, input]);

  // Under Reduce Motion it draws while a change eases in, then holds that frame.
  useEffect(() => {
    if (!still) return;
    setSettling(true);
    const timer = setTimeout(() => setSettling(false), STILL_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [still, mode, muted, id, colors.isDark, foreground, ready]);

  const running = focused && foreground && active && !failed && (!still || settling);

  useEffect(() => {
    if (!running || still) return;
    const timer = setInterval(() => {
      loud.value = level();
    }, LEVEL_MS);
    return () => clearInterval(timer);
  }, [running, still, level, loud]);

  const onDrawn = useCallback(() => setDrawn(true), []);
  const onFailed = useCallback(() => setFailed(true), []);

  const frame = useFrameCallback(
    useCallback(
      (info: { timestamp: number }) => {
        'worklet';
        const id = ctx.value;
        if (id < 0) return;
        const gl = getWorkletContext(id);
        if (!gl) {
          // No GL on the UI thread (worklet support missing): the still picture stays.
          ctx.value = -1;
          runOnJS(onFailed)();
          return;
        }
        let o = orb.value;
        if (!o || o.ctx !== id) {
          try {
            o = { ctx: id, at: orbProgram(gl), state: orbBegin(), lastMs: -1 };
          } catch {
            ctx.value = -1;
            runOnJS(onFailed)();
            return;
          }
          orb.value = o;
        }
        if (o.lastMs >= 0 && info.timestamp - o.lastMs < FRAME_MS) return;
        const first = o.lastMs < 0;
        o.lastMs = info.timestamp;
        const now = input.value;
        const values = orbStep(o.state, info.timestamp, { mode: now.mode, muted: now.muted, level: loud.value, tint: now.tint, light: now.light, still: now.still });
        orbDraw(gl, o.at, values, px.value);
        gl.endFrameEXP();
        if (first) runOnJS(onDrawn)();
      },
      [ctx, orb, input, loud, px, onDrawn, onFailed],
    ),
    false,
  );

  useEffect(() => {
    frame.setActive(running);
  }, [frame, running]);

  const onContextCreate = useCallback((gl: ExpoWebGLRenderingContext) => {
    ctx.value = gl.contextId;
    setReady(true);
  }, [ctx]);

  const picture = ORB_PICTURES[orbTintIndex(id)]![colors.isDark ? 'dark' : 'light'].lg;
  // The picture is the sphere's square, the middle two thirds of the orb's (scripts/render-orb-pictures.mjs),
  // clipped round as an avatar clips it, so its glow's square edge doesn't show.
  const side = size * (2 / 3);
  return (
    <View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {!drawn || failed ? (
        <Image source={picture} style={{ position: 'absolute', width: side, height: side, borderRadius: side / 2 }} contentFit="cover" accessibilityIgnoresInvertColors />
      ) : null}
      {failed ? null : (
        <GLView style={{ position: 'absolute', width: size * SHRINK, height: size * SHRINK, transform: [{ scale: 1 / SHRINK }] }} msaaSamples={0} enableExperimentalWorkletSupport onContextCreate={onContextCreate} />
      )}
    </View>
  );
}
