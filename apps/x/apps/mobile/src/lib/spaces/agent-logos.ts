// Official marks for agent kinds and the platforms they run on (2026-12-16,
// Gagan: the create-agent screen shows the real logos). The same files as the
// desktop's assets/agents (renderer lib/agent-kinds.ts), each folder with a
// SOURCE.md saying where they came from. A kind or place without one keeps
// its SF Symbol.

type Logo = { light: number; dark: number };

const LOGOS: Record<string, Logo> = {
  'claude-code': { light: require('../../../assets/images/agents/claude-code/logo.png'), dark: require('../../../assets/images/agents/claude-code/logo-dark.png') },
  codex: { light: require('../../../assets/images/agents/codex/logo.png'), dark: require('../../../assets/images/agents/codex/logo-dark.png') },
  hermes: { light: require('../../../assets/images/agents/hermes/logo.png'), dark: require('../../../assets/images/agents/hermes/logo-dark.png') },
  openclaw: { light: require('../../../assets/images/agents/openclaw/logo.png'), dark: require('../../../assets/images/agents/openclaw/logo-dark.png') },
  cursor: { light: require('../../../assets/images/agents/cursor/logo.png'), dark: require('../../../assets/images/agents/cursor/logo-dark.png') },
  opencode: { light: require('../../../assets/images/agents/opencode/logo.png'), dark: require('../../../assets/images/agents/opencode/logo-dark.png') },
  pi: { light: require('../../../assets/images/agents/pi/logo.png'), dark: require('../../../assets/images/agents/pi/logo-dark.png') },
  // Meta's mark: Muse Code has none of its own (assets/images/agents/muse-code/SOURCE.md).
  'muse-code': { light: require('../../../assets/images/agents/muse-code/logo.png'), dark: require('../../../assets/images/agents/muse-code/logo-dark.png') },
  replicas: { light: require('../../../assets/images/agents/replicas/logo.png'), dark: require('../../../assets/images/agents/replicas/logo-dark.png') },
  conductor: { light: require('../../../assets/images/agents/conductor/logo.png'), dark: require('../../../assets/images/agents/conductor/logo-dark.png') },
  maritime: { light: require('../../../assets/images/agents/maritime/logo.png'), dark: require('../../../assets/images/agents/maritime/logo-dark.png') },
  agent37: { light: require('../../../assets/images/agents/agent37/logo.png'), dark: require('../../../assets/images/agents/agent37/logo-dark.png') },
};

/** The official mark for a kind or platform id, for the scheme on screen; undefined when there is none. */
export function agentLogo(id: string, dark: boolean): number | undefined {
  const logo = LOGOS[id];
  return logo ? (dark ? logo.dark : logo.light) : undefined;
}
