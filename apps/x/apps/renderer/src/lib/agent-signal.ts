// A Muse's connection (2026-12-17, Harshvardhan's plan): Muse can't be called,
// so it checks its agent's signal and signs in with its key. The rules moved to
// @x/shared's muse-agent.ts (2026-12-21, #1808) so the phone shares them.
export { WATCH_CONNECTION, STOPPED_AFTER_MS, ago, freshSignIn, signalStatus, type SignalStatus } from '@x/shared/dist/muse-agent.js'
