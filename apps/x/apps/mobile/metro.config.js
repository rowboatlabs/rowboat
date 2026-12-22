// Expo's defaults (they cover the pnpm monorepo), plus one rule.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// markdown-it-texmath requires katex unless an engine is passed. We pass a stub
// (components/markdown.tsx: MathJax typesets instead), so katex is never run,
// but Metro resolved it anyway: the bundle carried it, and it only resolved
// because the desktop app happens to install it (2026-12-20, #1449).
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) =>
  moduleName === 'katex' ? { type: 'empty' } : (resolveRequest ?? context.resolveRequest)(context, moduleName, platform);

module.exports = config;
