import {
  APPS_MAX, APP_DATA_MAX_KEYS, APP_DATA_MAX_VALUE_BYTES, APP_HTML_MAX_BYTES, appToolNames,
  type ActingMode, type App, type AppDataEntry, type AppDataScope, type AppPatch, type AppVersion, type NewApp,
} from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canCallAsApp, canDeleteApp, canEnableApp, canUseApps, enforce } from '../policy.js';
import type { StoredAppVersion } from '../store.js';
import { Kernel, type ActorCtx } from './kernel.js';

// Server apps (spec §8 Server apps, 2026-12-26, "extending" in rowboat): pages
// the org's own members and agents write, that every member can open beside
// the spaces. An app belongs to the org, not to a space, so nothing here takes
// a space lock: the app's row is the lock for its versions (store.ts
// addAppVersion), and what an app stores is last write wins.
//
// What an app may do is decided in three places, each once. Which tools any
// app may ever list is the protocol's `appToolNames`. Which of those one
// version lists is checked here when the version is written, and again when
// it calls (`authorizeCall`). What the call may then do is whatever the person
// using the app may do: the faces run it through the agent face's own path as
// that person, so an app is given nothing a member's own agent is not.

type Attributed = { actingMode: ActingMode; agentName?: string };

export class Apps {
  constructor(private readonly k: Kernel) {}

  private async requireUser(ctx: ActorCtx) {
    const actor = await this.k.store.getMember(ctx.memberId);
    if (!actor || actor.removedAt || actor.deactivatedAt) throw new HarborError('not_a_member', 'you are not a member of this org');
    enforce(canUseApps(actor));
    return actor;
  }

  private async requireApp(appId: string): Promise<App> {
    const app = await this.k.store.getApp(appId);
    if (!app) throw new HarborError('not_found', 'no such app');
    return app;
  }

  /** Everyone who is shown the org's apps hears that they changed, and reads them again. */
  private async changed(): Promise<void> {
    const at = this.k.now();
    for (const member of await this.k.orgAudience()) this.k.hub.publishToMember(member.id, { kind: 'apps_changed', at });
  }

  private checkTools(tools: readonly string[]): string[] {
    const refused = tools.filter((name) => !appToolNames.has(name));
    if (refused.length > 0) throw new HarborError('invalid_request', `an app cannot be given: ${refused.join(', ')}`);
    return [...new Set(tools)];
  }

  private checkHtml(html: string): string {
    if (Buffer.byteLength(html, 'utf8') > APP_HTML_MAX_BYTES) {
      throw new HarborError('payload_too_large', `an app's document is limited to ${APP_HTML_MAX_BYTES} bytes`);
    }
    return html;
  }

  /** A guest is told of none, rather than refused: every client asks. */
  async list(ctx: ActorCtx): Promise<App[]> {
    const actor = await this.k.store.getMember(ctx.memberId);
    if (!actor || actor.removedAt || actor.deactivatedAt) throw new HarborError('not_a_member', 'you are not a member of this org');
    if (canUseApps(actor)) return [];
    return this.k.store.listApps();
  }

  /** One version with its document: the one named, else the one turned on, else the newest. */
  async read(ctx: ActorCtx, appId: string, version?: number): Promise<{ app: App; version: AppVersion; html: string }> {
    await this.requireUser(ctx);
    const app = await this.requireApp(appId);
    const stored = await this.k.store.getAppVersion(appId, version ?? app.enabled?.version ?? app.latest.version);
    if (!stored) throw new HarborError('not_found', 'no such version of this app');
    const { html, ...rest } = stored;
    return { app, version: rest, html };
  }

  async create(ctx: ActorCtx, input: NewApp & Attributed): Promise<App> {
    await this.requireUser(ctx);
    this.k.guardWrite();
    const tools = this.checkTools(input.tools ?? []);
    const html = this.checkHtml(input.html);
    if ((await this.k.store.countApps()) >= APPS_MAX) throw new HarborError('invalid_request', `an org keeps at most ${APPS_MAX} apps: delete one first`);
    const at = this.k.now();
    const id = this.k.ulid();
    await this.k.store.createApp({ id, createdBy: ctx.memberId, createdAt: at }, {
      version: 1,
      name: input.name,
      description: input.description ?? '',
      ...(input.icon ? { icon: input.icon } : {}),
      tools,
      html,
      by: this.k.attributionOf(ctx, input),
      at,
    });
    await this.changed();
    return this.requireApp(id);
  }

  /** The next version: the newest with what was sent changed. The version turned on is not touched. */
  async update(ctx: ActorCtx, appId: string, input: AppPatch & Attributed): Promise<App> {
    await this.requireUser(ctx);
    await this.requireApp(appId);
    this.k.guardWrite();
    const tools = input.tools === undefined ? undefined : this.checkTools(input.tools);
    const html = input.html === undefined ? undefined : this.checkHtml(input.html);
    const by = this.k.attributionOf(ctx, input);
    const at = this.k.now();
    const written = await this.k.store.addAppVersion(appId, (latest) => {
      const { icon: _icon, version: _version, ...kept } = latest;
      const icon = input.icon === undefined ? latest.icon : input.icon || undefined;
      const next: Omit<StoredAppVersion, 'version'> = {
        ...kept,
        name: input.name ?? latest.name,
        description: input.description ?? latest.description,
        ...(icon ? { icon } : {}),
        tools: tools ?? latest.tools,
        html: html ?? latest.html,
        by,
        at,
      };
      const same = next.name === latest.name && next.description === latest.description && next.icon === latest.icon
        && next.html === latest.html && next.tools.length === latest.tools.length && next.tools.every((t, i) => t === latest.tools[i]);
      return same ? undefined : next; // idempotent no-op: no version, no frame
    });
    if (written === 'missing') throw new HarborError('not_found', 'no such app');
    if (written) await this.changed();
    return this.requireApp(appId);
  }

  async delete(ctx: ActorCtx, appId: string): Promise<void> {
    const actor = await this.requireUser(ctx);
    const app = await this.requireApp(appId);
    enforce(canDeleteApp(actor, app));
    this.k.guardWrite();
    await this.k.store.deleteApp(appId);
    await this.changed();
  }

  /** Turn one version on for everyone, or the app off. */
  async enable(ctx: ActorCtx, appId: string, input: { version: number | null; actingMode: ActingMode }): Promise<App> {
    const actor = await this.requireUser(ctx);
    enforce(canEnableApp(ctx, input.actingMode, actor));
    const app = await this.requireApp(appId);
    if ((app.enabled?.version ?? null) === input.version) return app; // idempotent no-op: no write, no frame
    if (input.version !== null && !(await this.k.store.getAppVersion(appId, input.version))) {
      throw new HarborError('not_found', 'no such version of this app');
    }
    this.k.guardWrite();
    await this.k.store.setAppEnabled(appId, input.version, ctx.memberId, this.k.now());
    await this.changed();
    return this.requireApp(appId);
  }

  /**
   * Whether the version of an app a person has open may call a tool, and the
   * name the act is labelled with. Any version may call for whoever opened
   * it: previewing a draft is that person's own choice, which the client asks
   * them to make. What the tool then does is decided as for any member.
   */
  async authorizeCall(ctx: ActorCtx, appId: string, version: number, tool: string): Promise<{ agentName: string }> {
    enforce(canCallAsApp(ctx));
    await this.requireUser(ctx);
    await this.requireApp(appId);
    const stored = await this.k.store.getAppVersion(appId, version);
    if (!stored) throw new HarborError('not_found', 'no such version of this app');
    if (!appToolNames.has(tool) || !stored.tools.includes(tool)) {
      throw new HarborError('forbidden', `this app is not allowed to use ${tool}: it lists ${stored.tools.length > 0 ? stored.tools.join(', ') : 'no tools'}`);
    }
    return { agentName: stored.name };
  }

  // --- what an app stores -----------------------------------------------------

  private owner(ctx: ActorCtx, scope: AppDataScope | undefined): string {
    return scope === 'mine' ? ctx.memberId : '';
  }

  async listData(ctx: ActorCtx, appId: string, query: { scope?: AppDataScope | undefined; key?: string | undefined }): Promise<AppDataEntry[]> {
    await this.requireUser(ctx);
    await this.requireApp(appId);
    return this.k.store.listAppData(appId, this.owner(ctx, query.scope), query.key);
  }

  async setData(ctx: ActorCtx, appId: string, key: string, input: { value?: unknown; scope?: AppDataScope | undefined }): Promise<AppDataEntry> {
    await this.requireUser(ctx);
    await this.requireApp(appId);
    this.k.guardWrite();
    const json = input.value === undefined ? undefined : JSON.stringify(input.value);
    if (json === undefined) throw new HarborError('invalid_request', 'value: a JSON value is required');
    if (Buffer.byteLength(json, 'utf8') > APP_DATA_MAX_VALUE_BYTES) {
      throw new HarborError('payload_too_large', `a stored value is limited to ${APP_DATA_MAX_VALUE_BYTES} bytes of JSON`);
    }
    const owner = this.owner(ctx, input.scope);
    const isNew = (await this.k.store.listAppData(appId, owner, key)).length === 0;
    if (isNew && (await this.k.store.countAppData(appId, owner)) >= APP_DATA_MAX_KEYS) {
      throw new HarborError('invalid_request', `an app keeps at most ${APP_DATA_MAX_KEYS} keys in one store`);
    }
    const entry: AppDataEntry = { key, value: input.value, updatedBy: ctx.memberId, updatedAt: this.k.now() };
    await this.k.store.putAppData(appId, owner, entry);
    return entry;
  }

  async deleteData(ctx: ActorCtx, appId: string, key: string, scope?: AppDataScope): Promise<void> {
    await this.requireUser(ctx);
    await this.requireApp(appId);
    this.k.guardWrite();
    await this.k.store.deleteAppData(appId, this.owner(ctx, scope), key);
  }
}
