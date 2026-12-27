/** Messages exchanged between the extension host and the chat webview. */
import { SlashCommandInfo } from './agent/slashCommands';
import { ChatFormat } from './chatExport';
import { ProviderPreset } from './presets';
import { ModelPrice, PriceSource } from './pricing';
import { AgentMode, ContextSource, ModelInfo, ModelSetup, ProviderKind, ProviderProfile } from './types';

export type ToolStatus = 'running' | 'approval' | 'done' | 'error' | 'rejected';
/** 'app': looking at (and on Android, using) a running app with inspect_app; follows the commands setting. */
export type ApprovalKind = 'read' | 'write' | 'command' | 'web' | 'app';
export type GitPushPolicy = 'ask' | 'auto' | 'block';

/** The robot icon: presets (with their SVG) and the current choice. */
export interface IconView {
  choice: string;
  presets: Array<{ id: string; label: string; svg: string }>;
  /** Start-screen icon for a preset choice. */
  startSvg?: string;
  /** The user's own image (data URL), when one was picked. */
  customUrl?: string;
  /** The activity bar shows a different icon after a reload (this or another window changed it). */
  reloadNeeded: boolean;
  /** Why the activity-bar icon cannot change (read-only folder, running from source). */
  problem?: string;
}

/** A saved chat in the history list. */
export interface HistoryEntryView {
  id: string;
  title: string;
  created: number;
  updated: number;
  /** Name and path of the folder or workspace the chat ran in. */
  workspaceName?: string;
  workspacePath?: string;
  /** The chat belongs to the workspace open in this window. */
  sameWorkspace: boolean;
  /** Its folder or workspace file can be opened (it exists, or is not a local path). */
  canOpenWorkspace: boolean;
  model?: string;
  messages: number;
  tokens?: number;
  /** Estimated cost with the current prices, e.g. "$0.04". */
  cost?: string;
  /** The chat currently shown. */
  current: boolean;
}

/** An image attached in the webview: full (downscaled) data URL for the model plus a small thumbnail for the UI. */
export interface SendImage {
  name: string;
  dataUrl: string;
  thumb: string;
}

export interface UiUser {
  id: string;
  type: 'user';
  text: string;
  images?: Array<{ name: string; thumb: string }>;
  /** The message part the user quoted with this message (shown above the question). */
  quote?: QuoteRef;
}
export interface UiAssistant {
  id: string;
  type: 'assistant';
  text: string;
  reasoning: string;
  streaming: boolean;
  /** Seconds waited so far with none of the reply arrived (the server is busy, reads a long prompt, or loads the model). */
  waiting?: number;
  /** While it streams: what the model is writing now (shown next to the cursor). */
  writing?: 'thinking' | 'answer' | 'tool';
  /** While it streams: tokens per second since the first one arrived. */
  speed?: number;
}
export interface UiTool {
  id: string;
  type: 'tool';
  name: string;
  summary: string;
  args: string;
  status: ToolStatus;
  output: string;
  approvalKind?: ApprovalKind;
  approvalNote?: string;
  /** Shown prominently on the approval card (e.g. a command that changes the persistent PATH). */
  approvalWarning?: string;
  /** An older card whose output and arguments are shortened here to save memory (the full text is kept). */
  shortened?: boolean;
  /** When the tool finished (ms since 1970); it started at the time in its id, or when it was approved. */
  ended?: number;
  /** When the user approved it (ms since 1970). */
  started?: number;
  /** Screenshots the tool sent to the model, as small pictures for the chat. */
  images?: Array<{ name: string; thumb: string }>;
}
export interface UiNotice {
  id: string;
  type: 'notice';
  level: 'info' | 'warning' | 'error';
  text: string;
  details?: string;
  /** A button under the notice (e.g. "Act on this plan"). */
  action?: { id: string; label: string };
  /** More buttons, shown after `action`. */
  actions?: Array<{ id: string; label: string }>;
}
export type UiItem = UiUser | UiAssistant | UiTool | UiNotice;
export type AppendField = 'text' | 'reasoning' | 'output';

/** The chat's estimated cost, shown next to the context meter. */
export interface CostView {
  /**
   * "$0.12"; "~$0.12" when some token counts were estimated; "≥$0.12" when some models have no price;
   * "CN¥12.00 + $0.40" when an exchange rate is missing; "" before the first request.
   */
  text: string;
  /** The total in `currency` (without the amounts that could not be converted). */
  amount: number;
  currency: string;
  /** Currencies whose exchange rate is needed to show one total. */
  missingRates: string[];
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimated: boolean;
  /** Some models used in the chat have no price yet, so the total leaves them out. */
  unpriced: boolean;
  /** Every model used runs on LM Studio or a server on this computer or network. */
  free: boolean;
  /** One line per model, for the tooltip. */
  details: string;
  /** The model the price editor opens with: one without a price, else the one in use. */
  target?: { profileId: string; model: string };
}

/** A model's price, for the price editor. */
export interface PriceInfoView {
  profileId: string;
  profileName: string;
  model: string;
  source: PriceSource;
  /** The price in use (USD per million tokens). */
  price?: ModelPrice;
  /** The price in the provider's model list, if it has one. */
  listed?: ModelPrice;
  /** The provider reports each request's cost itself (OpenRouter). */
  reportsCost: boolean;
}

export interface UsageView {
  cost: CostView;
  promptTokens: number;
  contextWindow: number;
  /** Fraction of the window at which auto-compaction triggers (1 when disabled). */
  threshold: number;
  autoCompact: boolean;
  source: ContextSource;
  description: string;
  compactions: number;
}

export interface UiSettings {
  mode: AgentMode;
  compactionEnabled: boolean;
  compactionThreshold: number;
  defaultContextWindow: number;
  maxOutputTokens: number;
  autoApproveReads: boolean;
  autoApproveWrites: boolean;
  autoApproveCommands: boolean;
  autoApproveWeb: boolean;
  /** git push and GitHub changes: ask every time, approve automatically, or never run. */
  autoApproveGitPush: GitPushPolicy;
  /** The user's system prompt (setting aiCodeBuddy.customInstructions). */
  systemPrompt: string;
  systemPromptMode: 'add' | 'replace';
  /** Tool steps per message before the agent pauses; 0 = never pause. */
  maxToolSteps: number;
  /** Optimizations for small context windows: auto (48K tokens or less), always on, or off. */
  smallContextMode: 'auto' | 'on' | 'off';
  /** Currency the chat cost is shown in (ISO 4217 code). */
  costCurrency: string;
  /** How much of each currency one US dollar buys. */
  exchangeRates: Record<string, number>;
  /** The chat shows when each message was sent (the time comes from the item id). */
  showTimestamps: boolean;
}

export interface StateView {
  profiles: ProviderProfile[];
  /** Provider and model used by the current mode. */
  activeProfileId: string;
  activeModel: string;
  /** Whose model the header shows: Plan's own model or the Act model. */
  slotRole: 'plan' | 'act';
  modelSetup: ModelSetup;
  fallbackLabel?: string;
  needsOnboarding: boolean;
  /** Workspace trust: untrusted folders show the trust screen until trusted or "continue restricted". */
  trust: { trusted: boolean; restricted: boolean; folder?: string };
  /** Loaded rules and skills (for the settings panel). */
  project: {
    rules: Array<{ label: string; scope: 'global' | 'project'; tokens: number }>;
    skills: Array<{ name: string; scope: 'global' | 'project' }>;
    truncated: boolean;
  };
  keyStatus: Record<string, boolean>;
  models: ModelInfo[];
  modelsError?: string;
  modelWarnings: string[];
  modelsLoading: boolean;
  settings: UiSettings;
  /** "workspace" when this workspace's .vscode/settings.json sets the system prompt (changes are saved there). */
  systemPromptSource: 'workspace' | 'user';
  busy: boolean;
  /** Messages sent while the agent was working; they run in order when it is idle. */
  queue: Array<{ id: string; text: string; images: number; quoted?: boolean }>;
  /** The queue waits after Stop or an error until the user resumes it. */
  queuePaused: boolean;
  /** Programs the agent started with start_process that are still running. */
  processes: Array<{ name: string; command: string; pid?: number; urls: string[] }>;
  /** Chat history encryption: on, locked in this window, key remembered on this computer. */
  historyLock: { enabled: boolean; locked: boolean; remembered: boolean };
  usage: UsageView;
  commands: SlashCommandInfo[];
  presets: ProviderPreset[];
}

export type ToWebview =
  | { type: 'init'; state: StateView; items: UiItem[] }
  | { type: 'state'; state: StateView }
  | { type: 'usage'; usage: UsageView }
  | { type: 'item/add'; item: UiItem }
  | { type: 'item/update'; id: string; patch: Record<string, unknown> }
  | { type: 'item/append'; id: string; field: AppendField; delta: string }
  | { type: 'item/remove'; id: string }
  | { type: 'items/reset'; items: UiItem[] }
  | { type: 'connectionResult'; ok: boolean; message: string }
  | { type: 'profileSaved'; id: string }
  | { type: 'openSettings' }
  | { type: 'openSave' }
  | {
      type: 'saveDefaults';
      folder: string;
      suggestedBase: string;
      format: ChatFormat;
      hasItems: boolean;
      autoSave: boolean;
      autoSavePath?: string;
      /** Pattern for generated file names, e.g. chat-{date}-{time}-{title}. */
      fileNameTemplate: string;
      workspaceName: string;
    }
  | { type: 'chatSetupResult'; ok: boolean; message: string }
  | { type: 'saveFolderPicked'; folder: string }
  | { type: 'imagesPicked'; files: Array<{ name: string; dataUrl: string }> }
  | { type: 'openOnboarding'; step?: 'welcome' | 'provider' | 'models' }
  | { type: 'modelList'; profileId: string; models: ModelInfo[]; error?: string }
  | { type: 'setupResult'; ok: boolean; message: string }
  | { type: 'saveResult'; ok: boolean; message: string; path?: string }
  | { type: 'history'; entries: HistoryEntryView[]; enabled: boolean; locked: boolean }
  | { type: 'openHistory' }
  | { type: 'icon'; icon: IconView }
  /** A message back into the input box (edited from the queue, or not accepted), with its images and quote. */
  | { type: 'restoreDraft'; text: string; images: SendImage[]; quote?: QuoteRef }
  | { type: 'priceInfo'; info: PriceInfoView }
  /** Open the price editor for this model (from the "Enter prices" notice). */
  | { type: 'openPrices'; profileId: string; model: string }
  /** A backup was imported: the setup wizard (if open) is no longer needed when it brought connections. */
  | { type: 'backupImported'; hasConnections: boolean };

export interface ProfileForm {
  id?: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  contextWindowOverride?: number;
  preset?: string;
  sendReasoning?: boolean;
}

/** A message the user quoted to ask about (whole, or a selected part of it). */
export interface QuoteRef {
  text: string;
  from: 'user' | 'assistant';
}

export type FromWebview =
  | { type: 'ready' }
  | { type: 'send'; text: string; images?: SendImage[]; quote?: QuoteRef }
  | { type: 'pickImages' }
  | { type: 'listModels'; profileId: string }
  | { type: 'saveModelSetup'; setup: ModelSetup }
  | { type: 'onboardingDone' }
  | { type: 'noticeAction'; id: string; action: string }
  | { type: 'switchMode'; mode: AgentMode }
  | { type: 'trustFolder' }
  | { type: 'continueRestricted' }
  | { type: 'cancel' }
  | { type: 'newTask' }
  | { type: 'compact' }
  | { type: 'approval'; id: string; approved: boolean; feedback?: string }
  | { type: 'selectProfile'; id: string }
  | { type: 'selectModel'; model: string }
  | { type: 'enterModel' }
  | { type: 'refreshModels' }
  /** copyKeyFrom: use the API key saved for that profile (the webview never sees saved keys). */
  | { type: 'saveProfile'; profile: ProfileForm; apiKey?: string; clearKey?: boolean; copyKeyFrom?: string }
  | { type: 'deleteProfile'; id: string }
  | { type: 'testConnection'; profile: ProfileForm; apiKey?: string; copyKeyFrom?: string }
  | { type: 'saveChatSetup'; folder: string; fileNameTemplate: string; format: ChatFormat; autoSave: boolean }
  | { type: 'setting'; key: keyof UiSettings; value: unknown }
  | { type: 'openVsSettings' }
  | { type: 'copy'; text: string }
  | { type: 'openLink'; url: string }
  | { type: 'getSaveDefaults' }
  | { type: 'pickSaveFolder'; current: string }
  | { type: 'saveChat'; folder: string; fileName: string; format: ChatFormat }
  | { type: 'setAutoSave'; enabled: boolean; folder: string; format: ChatFormat }
  | { type: 'openPath'; path: string }
  | { type: 'listHistory' }
  | { type: 'openHistoryTask'; id: string }
  | { type: 'openHistoryWorkspace'; id: string }
  | { type: 'deleteHistory'; id: string }
  | { type: 'clearHistory' }
  | { type: 'setIcon'; choice: string }
  | { type: 'pickCustomIcon' }
  | { type: 'removeQueued'; id: string }
  | { type: 'editQueued'; id: string }
  | { type: 'resumeQueue' }
  | { type: 'backup'; action: 'export' | 'import' }
  | { type: 'showFullOutput'; id: string }
  /** A running command: stop it (the task goes on) or continue while it keeps running. */
  | { type: 'commandControl'; id: string; action: 'stop' | 'keep' }
  /** A background process (start_process): stop it, or open its output in an editor tab. */
  | { type: 'stopProcess'; name: string }
  | { type: 'showProcessOutput'; name: string }
  | { type: 'getPrice'; profileId: string; model: string }
  /** price undefined: remove the typed-in price (the provider's price, or none, applies again). */
  | { type: 'setPrice'; profileId: string; model: string; price?: ModelPrice }
  | { type: 'historyEncryption'; action: 'setup' | 'unlock' | 'lock' | 'change' | 'disable' | 'remember' | 'forget' | 'reset' };
