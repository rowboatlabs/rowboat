import { SecretName, type ApprovalAction } from '@rowboat/spaces-protocol';

import { mentionedIds } from './agent-options';

// Secrets in a thread on the phone (2026-12-12, #1477; Harbor spec §8, the
// desktop's message-secrets.tsx since 2026-11-04): a person hands an API key
// to the people and agents a message mentions, and the rest of the space sees
// only its name. It is how an owner gives a super agent the key a setup card
// needs (#1476). A draft secret lives in the composer's memory only: never in
// the saved draft (lib/spaces/unsent.ts), never logged, never shown again once
// sent. The card on a posted message shows names and readers, not values.

/** A secret waiting in the composer, value and all, until the message is sent. */
export interface DraftSecret {
  name: string;
  value: string;
}

/** The wire's name rule (protocol SecretName): an environment variable's. */
export function validSecretName(name: string): boolean {
  return SecretName.safeParse(name).success;
}

/** Who a draft's secrets go to, as Harbor decides it at post: the members it mentions, and in a DM the other member. */
export function secretReaders(body: string, directWith?: string): string[] {
  return [...new Set([...mentionedIds(body), ...(directWith ? [directWith] : [])])];
}

/** "Harsh, Gagan and Scout". */
export function readersLabel(readers: readonly string[], names: ReadonlyMap<string, string>, me?: string): string {
  const labels = readers.map((id) => (id === me ? 'you' : names.get(id) ?? 'a member'));
  return labels.length <= 1 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** Add one, replacing a draft secret of the same name (names are unique on a message). */
export function withSecret(all: readonly DraftSecret[], added: DraftSecret): DraftSecret[] {
  return [...all.filter((s) => s.name !== added.name), added];
}

/** The post's share of them: nothing when none were added. */
export function secretsPayload(secrets: readonly DraftSecret[]): { secrets?: DraftSecret[] } {
  return secrets.length > 0 ? { secrets: secrets.map(({ name, value }) => ({ name, value })) } : {};
}

/** A sent value pasted into the text too is refused by Harbor; say so before sending. */
export function valueInBody(body: string, secrets: readonly DraftSecret[]): boolean {
  return secrets.some((s) => s.value.length >= 4 && body.includes(s.value));
}

const KEY_NAMES: Record<string, string> = {
  replicas: 'REPLICAS_API_KEY',
  agent37: 'AGENT37_API_KEY',
  conductor: 'CONDUCTOR_API_KEY',
  maritime: 'MARITIME_API_KEY',
  posthog: 'POSTHOG_API_KEY',
  cal: 'CAL_API_KEY',
  attio: 'ATTIO_API_KEY',
};

/**
 * The key a setup card waits for, as a secret's suggested name (#1476):
 * Claude Code on Rowboat runs on an Anthropic key; an agent on a platform
 * needs that platform's key.
 */
export function setupSecretName(action: Extract<ApprovalAction, { kind: 'create_agent' }>): string {
  if (!action.connection) return action.agentKind === 'claude-code' ? 'ANTHROPIC_API_KEY' : 'API_KEY';
  return KEY_NAMES[action.connection] ?? 'API_KEY';
}

/** A pending row shows the card at once: names and readers only, never a value. */
export function withPendingSecrets<M extends { secrets?: { names: string[]; readers: string[] } }>(message: M, secrets: readonly DraftSecret[] | undefined, readers: string[]): M {
  return secrets && secrets.length > 0 && readers.length > 0 ? { ...message, secrets: { names: secrets.map((s) => s.name), readers } } : message;
}
