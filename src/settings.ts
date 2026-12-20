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

const SECTION = 'localAgent';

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
    sessionNotesFile: (c.get<string>('sessionNotesFile', '.local-agent/session-notes.md') ?? '').trim(),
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
  return key.startsWith('autoApprove.') || key === 'icon' || key === 'costCurrency' || key === 'exchangeRates';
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
