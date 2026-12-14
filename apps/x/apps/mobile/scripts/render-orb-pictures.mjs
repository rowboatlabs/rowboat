#!/usr/bin/env node
// The still pictures of the agent orb the phone shows as an agent's avatar (2026-12-12, desktop #1609
// "agents are their orb everywhere"). A list can hold dozens, too many for a live GL view each (the
// call's big orb is live, components/huddle/orb.tsx), so the desktop's own shader (spaces-client
// huddle-orb.ts, through the renderer's lib/huddle-orb.ts) draws each of the sixteen metals
// (spaces-client huddle-orb-tint.ts) in both themes here, in headless Chrome, the way the desktop's orbPicture does it: 90 frames of a
// listening orb, from the same start. The phone ships the pictures, so the same agent wears the same
// metal, drawn the same way, on both.
//
// Each picture is the avatar's square of the orb, as the desktop's MemberAvatar clips it: the orb's
// square is half again the avatar, so the middle two thirds. Two sizes, so a list's small avatars
// don't decode the profile screen's big one.
//
// Run from apps/x/apps/mobile after changing the shader or the tints:
//   node scripts/render-orb-pictures.mjs [path to chrome]
// and commit assets/orbs/ (src/components/orb-pictures.ts lists them).

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const x = join(here, '../../..');
const out = join(here, '../assets/orbs');
const chrome = process.argv[2] ?? process.env.CHROME ?? 'google-chrome';

// Avatar sides in pixels: 36pt at 3x covers every list row; 96pt at 3x the profile screen.
const SIZES = { sm: 108, lg: 288 };

const js = (path) => ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const tint = js(join(x, 'packages/spaces-client/src/huddle-orb-tint.ts'));
const shader = js(join(x, 'packages/spaces-client/src/huddle-orb.ts'));
const orb = js(join(x, 'apps/renderer/src/lib/huddle-orb.ts'));

const page = `<!doctype html><html><body><pre id="out"></pre>
<script type="importmap">${JSON.stringify({
  imports: {
    '@x/spaces-client/dist/huddle-orb-tint.js': dataUrl(tint),
    '@x/spaces-client/dist/huddle-orb.js': dataUrl(shader),
    // Only the huddle's text accent reads it, which the pictures don't use.
    '@/lib/spaces-presentation': dataUrl('export const avatarIndex = () => 0;'),
  },
})}</script>
<script type="module">
import { LiquidOrb } from ${JSON.stringify(dataUrl(orb))};
import { ORB_TINTS } from '@x/spaces-client/dist/huddle-orb-tint.js';
const sizes = ${JSON.stringify(SIZES)};
const pictures = {};
for (const [name, side] of Object.entries(sizes)) {
  const square = Math.round(side * 1.5);
  const canvas = document.createElement('canvas');
  // Kept, so the 2D copy below reads the frame just drawn.
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
  const orb = gl && LiquidOrb.on(canvas);
  if (!orb) throw new Error('no WebGL');
  ORB_TINTS.forEach((tint, i) => {
    for (const light of [false, true]) {
      orb.begin();
      for (let f = 0; f < 90; f++) orb.frame(f * 16, { mode: 'listening', muted: false, level: 0, tint, light, still: false, size: square });
      const crop = document.createElement('canvas');
      crop.width = crop.height = side;
      crop.getContext('2d').drawImage(canvas, (square - side) / 2, (square - side) / 2, side, side, 0, 0, side, side);
      pictures[i + '-' + (light ? 'light' : 'dark') + '-' + name] = crop.toDataURL('image/webp', 0.9);
    }
  });
}
document.getElementById('out').textContent = JSON.stringify(pictures);
</script></body></html>`;

const dir = mkdtempSync(join(tmpdir(), 'orb-'));
try {
  const file = join(dir, 'orbs.html');
  writeFileSync(file, page);
  const dom = execFileSync(chrome, [
    '--headless', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist',
    '--allow-file-access-from-files', '--virtual-time-budget=20000', `--user-data-dir=${join(dir, 'profile')}`, '--dump-dom', `file://${file}`,
  ], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' });
  const json = /<pre id="out">([^<]*)<\/pre>/.exec(dom)?.[1];
  if (!json) throw new Error('Chrome drew no pictures');
  const pictures = JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  mkdirSync(out, { recursive: true });
  for (const [name, url] of Object.entries(pictures)) writeFileSync(join(out, `${name}.webp`), Buffer.from(url.split(',')[1], 'base64'));
  console.log(`${Object.keys(pictures).length} pictures in ${out}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
