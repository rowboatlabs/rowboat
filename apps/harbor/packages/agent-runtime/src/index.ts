// The agent loop the desktop app and Harbor's space agent both run
// (2026-12-02). Two halves, imported by path:
//
// - the turn's types and reducers (`turns.js`, `message.js`, `analytics.js`,
//   `origins.js`, `reasoning.js`): zod only, safe in a browser;
// - the loop itself (`runtime/`): Node, because a turn's use case rides
//   AsyncLocalStorage.
//
// This entry is the loop. A browser imports the type modules by their own
// paths and never this file.
export * from "./runtime/index.js";
