import * as vscode from 'vscode';
import { ChatFormat, DEFAULT_FILE_NAME_TEMPLATE } from './chatExport';
import { parseGitPushPolicy } from './agent/gitGuard';
import { UiSettings } from './protocol';
import { BASE_CURRENCY, parseCurrency, parseRates } from './pricing';

export interface AgentSettings extends UiSettings {
  pathGuard: 'restore' | 'warn' | 'off';
  checkProblemsAfterEdits: boolean;
  sessionNotesFile: string;
  projectRules: boolean;
  temperature?: number;
  commandTimeoutSeconds: number;
  commandShell: string;
  customInstructions: string;
  showDiffBeforeEdits: boolean;
  /** Chats kept in the history (0 = history off). */
  historyMaxEntries: number;
}

/** Prefix of the extension's settings. */
export const SECTION = 'aiCodeBuddy';
/** The prefix before version 1.0; those values are copied to the new names (see migrateLegacySettings). */
export const LEGACY_SECTION = 'localAgent';

export const DEFAULT_NOTES_FILE = '.ai-code-buddy/session-notes.md';
/** The default notes file before version 1.0, still used by projects that have it. */
export const LEGACY_NOTES_FILE = '.local-agent/session-notes.md';

/** Maps the setting names used by the webview to configuration keys. */
const UI_KEYS: Record<keyof UiSettings, string> = {
  mode: 'mode',
  compactionEnabled: 'compaction.enabled',
  compactionThreshold: 'compaction.threshold',
  defaultContextWindow: 'defaultContextWindow',
  maxOutputTokens: 'maxOutputTokens',
  autoApproveReads: 'autoApprove.readOnly',
  autoApproveWrites: 'autoApprove.fileEdits',
  autoApproveCommands: 'autoApprove.commands',
  autoApproveWeb: 'autoApprove.webFetch',
  autoApproveGitPush: 'autoApprove.gitPush',
  systemPrompt: 'customInstructions',
  systemPromptMode: 'customInstructionsMode',
  maxToolSteps: 'maxToolSteps',
  smallContextMode: 'smallContextMode',
  costCurrency: 'costCurrency',
  exchangeRates: 'exchangeRates',
  showTimestamps: 'showTimestamps',
};

export function getSettings(): AgentSettings {
  const c = vscode.workspace.getConfiguration(SECTION);
  const num = (key: string, def: number, min: number, max: number) => {
    const v = c.get<number>(key);
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
  };
  const temperature = c.get<number | null>('temperature');
  const mode = c.get<string>('mode');
  const guard = c.get<string>('windowsPathGuard');
  return {
    // "agent" is the pre-Plan/Act name of Act mode.
    mode: mode === 'plan' ? 'plan' : mode === 'chat' ? 'chat' : 'act',
    pathGuard: guard === 'off' ? 'off' : guard === 'warn' ? 'warn' : 'restore',
    checkProblemsAfterEdits: c.get<boolean>('checkProblemsAfterEdits', true),
    smallContextMode: c.get<string>('smallContextMode') === 'on' ? 'on' : c.get<string>('smallContextMode') === 'off' ? 'off' : 'auto',
    sessionNotesFile: (c.get<string>('sessionNotesFile', DEFAULT_NOTES_FILE) ?? '').trim(),
    projectRules: c.get<boolean>('projectRules', true) !== false,
    compactionEnabled: c.get<boolean>('compaction.enabled', true),
    compactionThreshold: num('compaction.threshold', 0.8, 0.3, 0.95),
    defaultContextWindow: Math.floor(num('defaultContextWindow', 8192, 1024, 10_000_000)),
    maxOutputTokens: Math.floor(num('maxOutputTokens', 0, 0, 1_000_000)),
    temperature: typeof temperature === 'number' ? temperature : undefined,
    autoApproveReads: c.get<boolean>('autoApprove.readOnly', true),
    autoApproveWrites: c.get<boolean>('autoApprove.fileEdits', false),
    autoApproveCommands: c.get<boolean>('autoApprove.commands', false),
    autoApproveWeb: c.get<boolean>('autoApprove.webFetch', false),
    autoApproveGitPush: parseGitPushPolicy(c.get<string>('autoApprove.gitPush')),
    historyMaxEntries: Math.floor(num('chatHistory.maxEntries', 300, 0, 10_000)),
    // 0 = never pause.
    maxToolSteps: Math.floor(num('maxToolSteps', 25, 0, 100_000)),
    commandTimeoutSeconds: Math.floor(num('commandTimeoutSeconds', 120, 5, 24 * 3600)),
    commandShell: c.get<string>('commandShell', '') ?? '',
    customInstructions: c.get<string>('customInstructions', '') ?? '',
    systemPrompt: c.get<string>('customInstructions', '') ?? '',
    systemPromptMode: c.get<string>('customInstructionsMode') === 'replace' ? 'replace' : 'add',
    showDiffBeforeEdits: c.get<boolean>('showDiffBeforeEdits', true),
    costCurrency: parseCurrency(c.get<string>('costCurrency')) ?? BASE_CURRENCY,
    exchangeRates: parseRates(c.get<unknown>('exchangeRates')),
    showTimestamps: c.get<boolean>('showTimestamps', true) !== false,
  };
}

export function uiSettings(s: AgentSettings = getSettings()): UiSettings {
  return {
    mode: s.mode,
    compactionEnabled: s.compactionEnabled,
    compactionThreshold: s.compactionThreshold,
    defaultContextWindow: s.defaultContextWindow,
    maxOutputTokens: s.maxOutputTokens,
    autoApproveReads: s.autoApproveReads,
    autoApproveWrites: s.autoApproveWrites,
    autoApproveCommands: s.autoApproveCommands,
    autoApproveWeb: s.autoApproveWeb,
    autoApproveGitPush: s.autoApproveGitPush,
    systemPrompt: s.systemPrompt,
    systemPromptMode: s.systemPromptMode,
    maxToolSteps: s.maxToolSteps,
    smallContextMode: s.smallContextMode,
    costCurrency: s.costCurrency,
    exchangeRates: s.exchangeRates,
    showTimestamps: s.showTimestamps,
  };
}

export function systemPromptSource(): 'workspace' | 'user' {
  return settingSource('customInstructions') === 'workspace' || settingSource('customInstructionsMode') === 'workspace' ? 'workspace' : 'user';
}

/** Folder (as entered; empty = default), format, auto-save switch and file name pattern for saved chats. */
export function getChatSaveSettings(): { folder: string; format: ChatFormat; autoSave: boolean; fileNameTemplate: string } {
  const c = vscode.workspace.getConfiguration(SECTION);
  return {
    folder: (c.get<string>('chatSaveFolder', '') ?? '').trim(),
    format: c.get<string>('chatSaveFormat') === 'json' ? 'json' : 'markdown',
    autoSave: c.get<boolean>('autoSaveChat', false) === true,
    fileNameTemplate: (c.get<string>('chatFileNameTemplate', DEFAULT_FILE_NAME_TEMPLATE) ?? '').trim() || DEFAULT_FILE_NAME_TEMPLATE,
  };
}

export async function rememberChatSaveSettings(folder: string, format: ChatFormat, autoSave?: boolean, fileNameTemplate?: string): Promise<void> {
  await updateSetting('chatSaveFolder', folder);
  await updateSetting('chatSaveFormat', format);
  if (autoSave !== undefined) await updateSetting('autoSaveChat', autoSave);
  if (fileNameTemplate !== undefined) {
    const t = fileNameTemplate.trim();
    await updateSetting('chatFileNameTemplate', t && t !== DEFAULT_FILE_NAME_TEMPLATE ? t : undefined);
  }
}

/** Settings VS Code only reads from user settings (scope "application"). */
function isApplicationSetting(key: string): boolean {
  return key.startsWith('autoApprove.') || key === 'icon' || key === 'costCurrency' || key === 'exchangeRates' || key === 'showTimestamps';
}

/**
 * Settings whose workspace values VS Code ignores in untrusted folders. Must match
 * capabilities.untrustedWorkspaces.restrictedConfigurations in package.json (a test checks this).
 */
export const RESTRICTED_SETTINGS = ['customInstructions', 'customInstructionsMode', 'chatSaveFolder', 'autoSaveChat', 'projectRules'];

/**
 * Where a setting's value comes from. A value in this workspace's settings (.vscode/settings.json)
 * overrides the user value, except for restricted settings in untrusted folders (VS Code ignores those
 * workspace values there; every other workspace value still applies).
 */
export function settingSource(key: string): 'workspace' | 'user' {
  if (isApplicationSetting(key)) return 'user';
  if (vscode.workspace.isTrusted === false && RESTRICTED_SETTINGS.includes(key)) return 'user';
  const info = vscode.workspace.getConfiguration(SECTION).inspect?.(key);
  return info && info.workspaceValue !== undefined ? 'workspace' : 'user';
}

/** Changes a setting where its effective value is defined, so the change is not hidden by a workspace value. */
export async function updateSetting(key: string, value: unknown): Promise<'workspace' | 'user'> {
  const source = settingSource(key);
  const target = source === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await vscode.workspace.getConfiguration(SECTION).update(key, value, target);
  return source;
}

export async function updateUiSetting(key: keyof UiSettings, value: unknown): Promise<'workspace' | 'user' | undefined> {
  const configKey = UI_KEYS[key];
  if (!configKey) return undefined;
  return updateSetting(configKey, value);
}

// ---------------------------------------------------------------------------------------------------------
// Settings from before version 1.0 (localAgent.*)

/** `keys` are the declared settings with the new prefix; yields [key without prefix]. */
function shortKeys(keys: string[]): string[] {
  return keys.filter((k) => k.startsWith(`${SECTION}.`)).map((k) => k.slice(SECTION.length + 1));
}

/**
 * Copies the user's settings under the old names to the new ones, where the new setting has no user value
 * yet. VS Code still reads the old values from settings.json after the old extension is gone. Returns how
 * many were copied.
 */
export async function migrateLegacySettings(keys: string[]): Promise<number> {
  const legacy = vscode.workspace.getConfiguration(LEGACY_SECTION);
  const current = vscode.workspace.getConfiguration(SECTION);
  let n = 0;
  for (const key of shortKeys(keys)) {
    const old = legacy.inspect(key)?.globalValue;
    if (old === undefined || current.inspect(key)?.globalValue !== undefined) continue;
    await current.update(key, old, vscode.ConfigurationTarget.Global);
    n++;
  }
  return n;
}

/** This workspace's settings (.vscode/settings.json or the workspace file) under the old names that the new names lack. */
export function legacyWorkspaceSettings(keys: string[]): Record<string, unknown> {
  const legacy = vscode.workspace.getConfiguration(LEGACY_SECTION);
  const current = vscode.workspace.getConfiguration(SECTION);
  const out: Record<string, unknown> = {};
  for (const key of shortKeys(keys)) {
    const old = legacy.inspect(key)?.workspaceValue;
    if (old !== undefined && current.inspect(key)?.workspaceValue === undefined) out[key] = old;
  }
  return out;
}

/** Writes the old workspace values under the new names, in the same workspace settings. */
export async function copyLegacyWorkspaceSettings(values: Record<string, unknown>): Promise<number> {
  const current = vscode.workspace.getConfiguration(SECTION);
  for (const [key, value] of Object.entries(values)) await current.update(key, value, vscode.ConfigurationTarget.Workspace);
  return Object.keys(values).length;
}
