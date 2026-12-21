import type { OrgModel, OrgModelKey, Routes } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import { OPENROUTER_AUTO, pickModel, type OpenRouterApi } from '../openrouter.js';
import { canSetOrgSettings, enforce } from '../policy.js';
import { assertSealingConfigured, seal, unseal } from '../sealing.js';
import type { StoredOrgModelKey } from '../store.js';
import type { ActorCtx, Kernel } from './kernel.js';

// The org's own model key (spec §8 The space agent, 2026-12-20, Arjun: "each
// org can set its own OpenRouter key, and then they would skip the Rowboat
// billing"). An admin hands the org an OpenRouter key; while it is set, every
// space agent in the org calls OpenRouter with it, on the model kept beside
// it, and Rowboat's gateway is not called for those turns, so nothing bills
// to the Rowboat account of whoever turned the agent on.
//
// The key is a secret Harbor must present, so it is sealed like a platform
// agent's credential (sealing.ts), bound to the org and to this one use.
// Nothing here is a space fact: no event, no log. It is read when a turn
// starts, so a change takes effect on the next turn.

export type SetOrgModelKeyInput = z.infer<Routes['setOrgModelKey']['request']>;

/** What the sealed value is bound to in place of an agent id: a key copied to another row does not open. */
const BINDING = 'org-model-key';

const shown = ({ sealed: _sealed, ...key }: StoredOrgModelKey): OrgModelKey => key;

export class OrgModelKeys {
  private deps: { orgId: string; openRouter: OpenRouterApi } | undefined;

  constructor(private readonly k: Kernel) {}

  attach(deps: { orgId: string; openRouter: OpenRouterApi }): void {
    this.deps = deps;
  }

  async get(ctx: ActorCtx): Promise<OrgModelKey | undefined> {
    await this.admin(ctx);
    const stored = await this.k.store.getOrgModelKey();
    return stored ? shown(stored) : undefined;
  }

  async set(ctx: ActorCtx, input: SetOrgModelKeyInput): Promise<OrgModelKey> {
    await this.admin(ctx);
    this.k.guardWrite();
    const deps = this.attached();
    assertSealingConfigured();
    const current = await this.k.store.getOrgModelKey();
    if (input.key === undefined && !current) throw new HarborError('invalid_request', 'this org has no OpenRouter key yet: set a key first');
    const key = input.key ?? unseal(current!.sealed, deps.orgId, BINDING);
    // Asked of OpenRouter each time: it is what says the key is good, and that the model is still one it reaches.
    const models = await deps.openRouter.models(key);
    // A new key keeps the org's model when it reaches it; otherwise one is chosen for it.
    const model = input.model ?? (current && reaches(models, current.model) ? current.model : pickModel(models));
    if (input.model !== undefined && !reaches(models, model)) {
      throw new HarborError('invalid_request', `this key does not reach a model named ${model} that can call tools`);
    }
    const next: StoredOrgModelKey = {
      provider: 'openrouter',
      sealed: input.key === undefined ? current!.sealed : seal(key, deps.orgId, BINDING),
      keyHint: input.key === undefined ? current!.keyHint : `…${key.slice(-4)}`,
      model,
      setBy: ctx.memberId,
      setAt: this.k.now(),
    };
    if (current && input.key === undefined && current.model === model) return shown(current); // idempotent, nothing written
    await this.k.store.putOrgModelKey(next);
    return shown(next);
  }

  async clear(ctx: ActorCtx): Promise<void> {
    await this.admin(ctx);
    this.k.guardWrite();
    await this.k.store.deleteOrgModelKey();
  }

  async models(ctx: ActorCtx): Promise<OrgModel[]> {
    await this.admin(ctx);
    const deps = this.attached();
    const current = await this.k.store.getOrgModelKey();
    if (!current) throw new HarborError('invalid_request', 'this org has no OpenRouter key');
    return deps.openRouter.models(unseal(current.sealed, deps.orgId, BINDING));
  }

  /** What a space agent's turn calls with, when the org has a key of its own: the key itself, for the connector alone. */
  async forTurn(): Promise<{ key: string; model: string; baseUrl: string } | undefined> {
    const deps = this.deps;
    const current = deps ? await this.k.store.getOrgModelKey() : undefined;
    if (!deps || !current) return undefined;
    return { key: unseal(current.sealed, deps.orgId, BINDING), model: current.model, baseUrl: deps.openRouter.baseUrl };
  }

  private async admin(ctx: ActorCtx): Promise<void> {
    await this.k.requireOrgMember(ctx);
    const actor = await this.k.store.getMember(ctx.memberId);
    if (!actor) throw new HarborError('not_found', 'member not found');
    enforce(canSetOrgSettings(actor));
  }

  private attached(): { orgId: string; openRouter: OpenRouterApi } {
    if (!this.deps) throw new HarborError('invalid_request', 'this server cannot hold an org’s model key');
    return this.deps;
  }
}

/** OpenRouter's own router is no row in an account's list, and every key reaches it. */
function reaches(models: readonly OrgModel[], id: string): boolean {
  return id === OPENROUTER_AUTO || models.some((m) => m.id === id);
}
