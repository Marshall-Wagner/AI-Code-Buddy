import * as vscode from 'vscode';
import { ModelSetup, ProviderProfile } from './types';

const PROFILES_KEY = 'localAgent.profiles';
const ACTIVE_KEY = 'localAgent.activeProfile';
const LEARNED_KEY = 'localAgent.learnedContext';
const SETUP_KEY = 'localAgent.modelSetup';
const ONBOARDED_KEY = 'localAgent.onboarded';
const SECRET_PREFIX = 'localAgent.apiKey.';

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
    const learned = { ...this.learnedMap() };
    for (const key of Object.keys(learned)) if (key.startsWith(`${id}::`)) delete learned[key];
    await this.state.update(LEARNED_KEY, learned);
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

  async setLearnedContext(profileId: string, model: string, value: number | undefined): Promise<void> {
    const map = { ...this.learnedMap() };
    const key = `${profileId}::${model}`;
    if (value) map[key] = value;
    else delete map[key];
    await this.state.update(LEARNED_KEY, map);
  }

  private learnedMap(): Record<string, number> {
    return this.state.get<Record<string, number>>(LEARNED_KEY) ?? {};
  }
}
