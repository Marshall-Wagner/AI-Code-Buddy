import * as vscode from 'vscode';
import { ModelSetup, ProviderProfile } from './types';
import { ModelPrice, parsePrice, usageKey } from './pricing';

const PROFILES_KEY = 'aiCodeBuddy.profiles';
const ACTIVE_KEY = 'aiCodeBuddy.activeProfile';
const LEARNED_KEY = 'aiCodeBuddy.learnedContext';
const LOADED_KEY = 'aiCodeBuddy.lastLoadedContext';
const SETUP_KEY = 'aiCodeBuddy.modelSetup';
const ONBOARDED_KEY = 'aiCodeBuddy.onboarded';
const SECRET_PREFIX = 'aiCodeBuddy.apiKey.';
const PRICES_KEY = 'aiCodeBuddy.prices';
const PRICE_ASKED_KEY = 'aiCodeBuddy.priceAsked';

export const DEFAULT_PROFILE: ProviderProfile = {
  id: 'lmstudio-local',
  name: 'LM Studio (local)',
  kind: 'lmstudio',
  baseUrl: 'http://localhost:1234/v1',
};

/**
 * Connection profiles live in global state (shared by all workspaces).
 * API keys never touch settings files: they are stored in VS Code's SecretStorage (OS keychain).
 */
export class ProfileStore {
  constructor(
    private readonly state: vscode.Memento,
    private readonly secrets: vscode.SecretStorage,
  ) {}

  list(): ProviderProfile[] {
    const stored = this.state.get<ProviderProfile[]>(PROFILES_KEY);
    return Array.isArray(stored) && stored.length ? stored : [DEFAULT_PROFILE];
  }

  /** True while the user has not saved any connection: list() shows only the built-in placeholder. */
  onlyPlaceholder(): boolean {
    const stored = this.state.get<ProviderProfile[]>(PROFILES_KEY);
    return !Array.isArray(stored) || stored.length === 0;
  }

  get(id: string | undefined): ProviderProfile | undefined {
    return id ? this.list().find((p) => p.id === id) : undefined;
  }

  modelSetup(): ModelSetup {
    const s = this.state.get<Partial<ModelSetup>>(SETUP_KEY) ?? {};
    const after = typeof s.fallbackAfter === 'number' && Number.isFinite(s.fallbackAfter) ? Math.round(s.fallbackAfter) : 3;
    return {
      act: s.act,
      plan: s.plan,
      separatePlan: s.separatePlan === true,
      fallback: s.fallback,
      fallbackEnabled: s.fallbackEnabled === true,
      fallbackAfter: Math.min(10, Math.max(1, after)),
    };
  }

  async setModelSetup(setup: ModelSetup): Promise<void> {
    await this.state.update(SETUP_KEY, setup);
  }

  onboarded(): boolean {
    return this.state.get<boolean>(ONBOARDED_KEY) === true;
  }

  async setOnboarded(value: boolean): Promise<void> {
    await this.state.update(ONBOARDED_KEY, value);
  }

  active(): ProviderProfile {
    const id = this.state.get<string>(ACTIVE_KEY);
    const all = this.list();
    return all.find((p) => p.id === id) ?? all[0];
  }

  async setActive(id: string): Promise<void> {
    await this.state.update(ACTIVE_KEY, id);
  }

  async upsert(profile: ProviderProfile): Promise<void> {
    const all = this.list();
    const i = all.findIndex((p) => p.id === profile.id);
    const next = i >= 0 ? all.map((p, j) => (j === i ? profile : p)) : [...all, profile];
    await this.state.update(PROFILES_KEY, next);
  }

  async remove(id: string): Promise<void> {
    const remaining = this.list().filter((p) => p.id !== id);
    await this.state.update(PROFILES_KEY, remaining.length ? remaining : [DEFAULT_PROFILE]);
    await this.secrets.delete(SECRET_PREFIX + id);
    if (this.state.get<string>(ACTIVE_KEY) === id) await this.state.update(ACTIVE_KEY, this.list()[0].id);
    for (const mapKey of [LEARNED_KEY, LOADED_KEY]) {
      const map = { ...(this.state.get<Record<string, number>>(mapKey) ?? {}) };
      for (const key of Object.keys(map)) if (key.startsWith(`${id}::`)) delete map[key];
      await this.state.update(mapKey, map);
    }
    const prices = { ...(this.state.get<Record<string, unknown>>(PRICES_KEY) ?? {}) };
    for (const key of Object.keys(prices)) if (key.startsWith(`${id}::`)) delete prices[key];
    await this.state.update(PRICES_KEY, prices);
    // Forget model choices that pointed at the deleted profile.
    const setup = this.modelSetup();
    if (setup.act?.profileId === id) setup.act = undefined;
    if (setup.plan?.profileId === id) setup.plan = undefined;
    if (setup.fallback?.profileId === id) {
      setup.fallback = undefined;
      setup.fallbackEnabled = false;
    }
    await this.setModelSetup(setup);
  }

  async apiKey(id: string): Promise<string | undefined> {
    return (await this.secrets.get(SECRET_PREFIX + id)) || undefined;
  }

  async setApiKey(id: string, key: string | undefined): Promise<void> {
    if (key && key.trim()) await this.secrets.store(SECRET_PREFIX + id, key.trim());
    else await this.secrets.delete(SECRET_PREFIX + id);
  }

  async keyStatus(): Promise<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const p of this.list()) out[p.id] = !!(await this.apiKey(p.id));
    return out;
  }

  /** Context limit learned from an overflow error for this profile and model. */
  learnedContext(profileId: string, model: string): number | undefined {
    const v = this.learnedMap()[`${profileId}::${model}`];
    return typeof v === 'number' && v > 0 ? v : undefined;
  }

  /** The price the user typed in for a model of this profile (USD per million tokens). */
  price(profileId: string, model: string): ModelPrice | undefined {
    const map = this.state.get<Record<string, unknown>>(PRICES_KEY) ?? {};
    return parsePrice(map[usageKey(profileId, model)]);
  }

  async setPrice(profileId: string, model: string, price: ModelPrice | undefined): Promise<void> {
    const map = { ...(this.state.get<Record<string, unknown>>(PRICES_KEY) ?? {}) };
    const key = usageKey(profileId, model);
    if (price) map[key] = price;
    else delete map[key];
    await this.state.update(PRICES_KEY, map);
  }

  /** The user was already asked for this model's price (and answered or chose "Don't ask again"). */
  priceAsked(profileId: string, model: string): boolean {
    return (this.state.get<string[]>(PRICE_ASKED_KEY) ?? []).includes(usageKey(profileId, model));
  }

  async setPriceAsked(profileId: string, model: string): Promise<void> {
    const list = this.state.get<string[]>(PRICE_ASKED_KEY) ?? [];
    const key = usageKey(profileId, model);
    if (!list.includes(key)) await this.state.update(PRICE_ASKED_KEY, [...list, key]);
  }

  async setLearnedContext(profileId: string, model: string, value: number | undefined): Promise<void> {
    const map = { ...this.learnedMap() };
    const key = `${profileId}::${model}`;
    if (value) map[key] = value;
    else delete map[key];
    await this.state.update(LEARNED_KEY, map);
  }

  /** The context length LM Studio last had this model loaded with (used while it is not loaded). */
  lastLoadedContext(profileId: string, model: string): number | undefined {
    const v = (this.state.get<Record<string, number>>(LOADED_KEY) ?? {})[`${profileId}::${model.toLowerCase()}`];
    return typeof v === 'number' && v > 0 ? v : undefined;
  }

  /** Remembers a loaded context length; writes only when it changed. */
  async rememberLoadedContext(profileId: string, model: string, value: number): Promise<void> {
    const key = `${profileId}::${model.toLowerCase()}`;
    const map = this.state.get<Record<string, number>>(LOADED_KEY) ?? {};
    if (map[key] === value) return;
    await this.state.update(LOADED_KEY, { ...map, [key]: value });
  }

  private learnedMap(): Record<string, number> {
    return this.state.get<Record<string, number>>(LEARNED_KEY) ?? {};
  }

  // ---------------------------------------------------------------------------------------------
  // Backups (independent of the storage key names, so a renamed extension can read them)

  /** Connections, model choices, prices and learned context limits. API keys are separate (apiKeys()). */
  exportData(): ProfileData {
    return {
      profiles: this.onlyPlaceholder() ? [] : this.list(),
      activeProfile: this.state.get<string>(ACTIVE_KEY),
      modelSetup: this.state.get<ModelSetup>(SETUP_KEY),
      onboarded: this.onboarded(),
      learnedContext: this.learnedMap(),
      prices: this.state.get<Record<string, unknown>>(PRICES_KEY) ?? {},
      priceAsked: this.state.get<string[]>(PRICE_ASKED_KEY) ?? [],
    };
  }

  /**
   * Adds the backup's connections (a connection with the same id is replaced) and takes over its model
   * choices; prices and learned limits are merged, the backup's winning. Returns how many connections came in.
   */
  async importData(d: ProfileData): Promise<number> {
    const incoming = (Array.isArray(d.profiles) ? d.profiles : []).filter(isProfile);
    if (incoming.length) {
      const current = this.onlyPlaceholder() ? [] : this.list();
      const ids = new Set(incoming.map((p) => p.id));
      await this.state.update(PROFILES_KEY, [...current.filter((p) => !ids.has(p.id)), ...incoming]);
    }
    const known = new Set(this.list().map((p) => p.id));
    if (typeof d.activeProfile === 'string' && known.has(d.activeProfile)) await this.state.update(ACTIVE_KEY, d.activeProfile);
    if (d.modelSetup && typeof d.modelSetup === 'object') await this.state.update(SETUP_KEY, d.modelSetup);
    if (d.onboarded === true) await this.setOnboarded(true);
    const numbers = Object.fromEntries(Object.entries(d.learnedContext ?? {}).filter(([, v]) => typeof v === 'number' && v > 0));
    await this.state.update(LEARNED_KEY, { ...this.learnedMap(), ...numbers });
    const prices = Object.fromEntries(Object.entries(d.prices ?? {}).filter(([, v]) => parsePrice(v)));
    await this.state.update(PRICES_KEY, { ...(this.state.get<Record<string, unknown>>(PRICES_KEY) ?? {}), ...prices });
    const asked = (Array.isArray(d.priceAsked) ? d.priceAsked : []).filter((k): k is string => typeof k === 'string');
    await this.state.update(PRICE_ASKED_KEY, [...new Set([...(this.state.get<string[]>(PRICE_ASKED_KEY) ?? []), ...asked])]);
    return incoming.length;
  }

  /** The saved API keys by connection id. */
  async apiKeys(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const p of this.list()) {
      const key = await this.apiKey(p.id);
      if (key) out[p.id] = key;
    }
    return out;
  }
}

/** What a backup holds of the connection store. */
export interface ProfileData {
  profiles?: ProviderProfile[];
  activeProfile?: string;
  modelSetup?: ModelSetup;
  onboarded?: boolean;
  learnedContext?: Record<string, number>;
  prices?: Record<string, unknown>;
  priceAsked?: string[];
}

function isProfile(p: unknown): p is ProviderProfile {
  const v = p as Partial<ProviderProfile> | undefined;
  return !!v && typeof v === 'object' && typeof v.id === 'string' && !!v.id && typeof v.name === 'string' && typeof v.baseUrl === 'string' && (v.kind === 'lmstudio' || v.kind === 'openai');
}
