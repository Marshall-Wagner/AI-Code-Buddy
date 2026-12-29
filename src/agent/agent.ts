import * as vscode from 'vscode';
import { createHash } from 'crypto';
import { deflateSync, inflateSync } from 'zlib';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChatClient, ChatClientOptions, ChatResult } from '../api/client';
import {
  chatTitle,
  ChatExportMeta,
  ChatFormat,
  DEFAULT_FILE_NAME_TEMPLATE,
  defaultSaveFolder,
  FORMAT_EXTENSIONS,
  normalizeFileName,
  renderChatJson,
  renderChatMarkdown,
  resolveFolder,
  suggestFileBase,
} from '../chatExport';
import { discoverModels, DiscoveryResult, hostOf } from '../api/discovery';
import { resolveEndpoint } from '../api/endpoint';
import { errorMessage, extractContextLimit, friendlyError, isContextOverflowError, isLanUrl, isLocalUrl, isToolsUnsupportedError, plainHttpKeyWarning } from '../api/errors';
import { isTransientNetworkError, RetryInfo } from '../api/http';
import { splitReasoning } from '../api/thinkParser';
import {
  compactConversation,
  CompactionResult,
  findCompactionBoundary,
  IN_CONTEXT_SUMMARY_PROMPT,
  renderTranscript,
  summaryWordBudget,
} from '../context/compactor';
import { ConversationArchive } from '../context/archive';
import { excerptOutput, grepLines, OutputStore, sliceLines } from '../context/offload';
import { pruneHistory } from '../context/pruner';
import { resolveContextWindow } from '../context/contextWindow';
import {
  clamp,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateTextTokens,
  estimateToolsTokens,
  formatTokens,
  MESSAGE_OVERHEAD,
  TokenCalibration,
} from '../context/tokens';
import { DiffPreview } from '../diffPreview';
import { findPreset, PROVIDER_PRESETS } from '../presets';
import { DEFAULT_PROFILE, ProfileStore } from '../profiles';
import {
  AppendField,
  HistoryEntryView,
  ProfileForm,
  QuoteRef,
  SendImage,
  StateView,
  ToWebview,
  UiAssistant,
  UiItem,
  UiNotice,
  UiTool,
  UiUser,
  CostView,
  UsageView,
} from '../protocol';
import {
  AgentSettings,
  DEFAULT_NOTES_FILE,
  getChatSaveSettings,
  getSettings,
  LEGACY_NOTES_FILE,
  rememberChatSaveSettings,
  systemPromptSource,
  uiSettings,
  updateSetting,
  updateUiSetting,
} from '../settings';
import {
  AgentMode,
  ChatMessage,
  ContextInfo,
  ImageAttachment,
  ModelInfo,
  ModelSetup,
  ModelSlot,
  ProviderProfile,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolMessage,
} from '../types';
import {
  addUsage,
  ChatUsage,
  convertAmounts,
  formatConverted,
  formatTokens as fmtTokens,
  ModelPrice,
  parsePrice,
  parseUsage,
  PriceSource,
  totalCost,
  usageKey,
} from '../pricing';
import { MistakeTracker } from './mistakes';
import { LoopGuard, LOOP_WINDOW } from './loopGuard';
import { SpeedMeter } from './speed';
import { riskyCommand, secretFileIn } from './commandGuard';
import { ProcessManager } from './backgroundProcesses';
import { EMPTY_CONTEXT, loadProjectContext, ProjectContext, readSkill } from './projectContext';
import { analyzePathChange, describePathChange, PathGuardIO, pathModifyingCommand, PathSnapshot, windowsPathIO } from './pathGuard';
import { analyzeRemoteChange } from './gitGuard';
import { HistoryMeta, HistoryStore, HistoryWorkspace, isHistoryId, newHistoryId, sameUri, sameWorkspace } from '../history';
import {
  changePassphrase,
  checkPassphrase,
  cipherFromStoredKey,
  createEncryption,
  Envelope,
  HistoryLockedError,
  isEnvelope,
  MIN_PASSPHRASE_LENGTH,
  needsStrongerKdf,
  unlockEncryption,
  WrongPassphraseError,
} from '../historyCrypto';
import { execFile } from 'child_process';
import { cleanPath, findByName, firstWord, FoundPath, resolveExisting, splitLeadingPath } from './commandPaths';
import { codeReviewPrompt, explainPrompt, fixPrompt, parseSlashCommand, Problem, SLASH_COMMANDS, slashHelpText } from './slashCommands';
import { resolveShell } from './shell';
import { buildSystemPrompt } from './systemPrompt';
import { parseTextToolCalls } from './textToolCalls';
import { AGENT_TOOLS, ApprovalRequest, ApprovalResult, executeTool, IGNORED_DIRS, READ_ONLY_TOOLS, summarizeToolArgs, toolsForMode, ToolOutcome } from './tools';

/** Tool outputs that are shortened (with the full text kept retrievable) when long. */
const OFFLOADABLE = new Set(['run_command', 'search_files', 'list_files', 'fetch_url', 'start_process', 'read_process', 'check_page', 'inspect_app']);

const NOTES_HEADER =
  '<!-- AI Code Buddy session notes. The agent re-reads this file after every context compaction and at the start of a new task. You can edit it (the agent asks you to approve edits made outside it). -->';
const NOTES_FINGERPRINTS_KEY = 'aiCodeBuddy.notesFingerprints';

function notesHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex');
}

/** A tool outcome plus the signals used for mistake detection. */
type ToolResult = ToolOutcome & { newProblems?: number; pathDamage?: string };

function errorDiagnostics(uri: vscode.Uri): vscode.Diagnostic[] {
  try {
    return vscode.languages.getDiagnostics(uri).filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
  } catch {
    return [];
  }
}

/**
 * Opens the edited file for the language server (without showing it), waits briefly for fresh diagnostics,
 * and returns errors that were not there before the edit.
 */
async function newProblemsAfterEdit(uri: vscode.Uri, before: vscode.Diagnostic[], timeoutMs = 1200): Promise<vscode.Diagnostic[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sub: vscode.Disposable | undefined;
  try {
    const changed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (e.uris.some((u) => u.toString() === uri.toString())) resolve();
      });
    });
    changed.catch(() => undefined);
    await vscode.workspace.openTextDocument(uri);
    await changed;
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
    sub?.dispose();
  }
  try {
    const seen = new Map<string, number>();
    for (const d of before) seen.set(d.message, (seen.get(d.message) ?? 0) + 1);
    return errorDiagnostics(uri).filter((d) => {
      const n = seen.get(d.message) ?? 0;
      if (n > 0) {
        seen.set(d.message, n - 1);
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

/** A quoted message: trims the quote, drops it when empty. */
function normalizeQuote(quote: QuoteRef): QuoteRef | undefined {
  const text = (quote.text ?? '').trim();
  return text ? { text, from: quote.from === 'user' ? 'user' : 'assistant' } : undefined;
}

/** Puts a quoted message in front of the question, so the model knows what it refers to. */
function withQuote(quote: QuoteRef | undefined, text: string): string {
  if (!quote) return text;
  const block = quote.text.split('\n').map((l) => `> ${l}`).join('\n');
  const question = text || '[The user sent the quote without a question.] Explain the quoted text.';
  return `[Quoted message from the ${quote.from}]\n${block}\n\n---\n\n${question}`;
}

const TASK_KEY = 'aiCodeBuddy.currentTask';
const MAX_QUEUED = 20;
const MAX_UI_ITEMS = 400;
const MAX_UI_OUTPUT = 50_000;
/** Tool cards that keep their full output; older ones are shortened (see shortenOldToolItems). */
const FULL_TOOL_OUTPUTS = 100;
const OLD_TOOL_TEXT_CHARS = 2_000;

/** Real prompt size reported by the server for the last request, used to anchor the estimate. */
interface LastUsage {
  promptTokens: number;
  /** Number of history messages that request contained. */
  historyLength: number;
  /** Estimated tokens of system prompt + tool definitions at that time. */
  fixedEstimate: number;
}

interface PersistedTask {
  version: 1;
  history: ChatMessage[];
  summary?: string;
  originalTask?: string;
  lastUsage?: LastUsage;
  calibration?: { ratio: number; samples: number };
  compactions: number;
  items: UiItem[];
  sessionStarted?: number;
  autoSavePath?: string;
  notes?: string;
  plan?: string;
  outputs?: unknown;
  archive?: unknown;
  /** Id of this chat in the chat history. */
  taskId?: string;
  /** `updated` of the history entry when this window last loaded or saved it (to notice edits from other windows). */
  historyBase?: number;
  /** What the user typed first (the history title); slash commands send a longer generated prompt. */
  title?: string;
  /** New messages since the chat was last saved to the history. */
  historyDirty?: boolean;
  /** The user deleted this chat from the history: it is saved again only if the conversation continues. */
  historyDeleted?: boolean;
  /** Tokens (and reported costs) per profile and model, for the cost estimate. */
  costUsage?: ChatUsage;
}

/** This workspace's chat when the history is encrypted. */
interface EncryptedTask {
  version: 1;
  encrypted: Envelope;
}

const WORKSPACE_TASK_AAD = 'workspace-task';
/** SecretStorage key of the remembered history key ("Remember on this computer"). */
const HISTORY_KEY_SECRET = 'aiCodeBuddy.historyKey';

type CompactReason = 'auto' | 'manual' | 'overflow';
type ItemPatch = Partial<Omit<UiAssistant, 'id' | 'type'>> | Partial<Omit<UiTool, 'id' | 'type'>> | Partial<Omit<UiNotice, 'id' | 'type'>>;

/** A tool result for comparing with earlier ones: a shortened output gets a new number each time it is saved. */
function comparableOutput(output: string): string {
  return output.replace(/\[Long output shortened: [^\]]*\]/g, '[long output]');
}

class CancelledError extends Error {
  constructor() {
    super('Stopped by the user.');
    this.name = 'CancelledError';
  }
}

/**
 * Owns the current task: conversation history, context accounting and compaction, the tool loop,
 * model discovery, and the state shown in the chat view.
 */
export class Agent implements vscode.Disposable {
  private history: ChatMessage[] = [];
  private summary?: string;
  private originalTask?: string;
  private lastUsage?: LastUsage;
  private readonly calibration = new TokenCalibration();
  private compactions = 0;
  private items: UiItem[] = [];
  private readonly itemIndex = new Map<string, UiItem>();
  /** Full output and arguments of older tool cards, compressed; the cards themselves show a shortened text. */
  private readonly fullTexts = new Map<string, Buffer>();
  /** When the session's first message was sent (used in generated file names). */
  private sessionStarted?: number;
  /** File this session is auto-saved to. */
  private autoSavePath?: string;
  private autoSaveWarned = false;
  /** Long tool outputs kept outside the context (read_output). */
  private outputs = new OutputStore();
  /** Messages removed by compaction, searchable with recall. */
  private archive = new ConversationArchive();
  /** Notes the model keeps with update_task_notes; pinned through compaction. */
  private notes?: string;
  /** The last plan from Plan mode; pinned through compaction. */
  private plan?: string;
  /** The model was reminded once (this task) to start keeping notes. */
  private notesNudged = false;
  /** Fingerprint of a notes file the user has been asked about (to ask only once per version). */
  private notesPromptedHash?: string;
  /** Rules and skills from ~/.ai-code-buddy (or ~/.local-agent) and (trusted folders) the project. */
  private projectContext: ProjectContext = EMPTY_CONTEXT;
  /** The user chose to use an untrusted folder without trusting it (this window only). */
  private restrictedSession = false;
  private readonly homeDir: string;

  /** Saved chats (undefined when there is no storage folder). */
  private readonly historyStore?: HistoryStore;
  /** This chat's id in the history; assigned when it is first saved. */
  private taskId?: string;
  private historyBase?: number;
  private title?: string;
  private historyDirty = false;
  private historyDeleted = false;
  /** Tokens used by this chat per profile and model (priced when shown, so later price changes apply). */
  private chatUsage: ChatUsage = {};
  /** Models whose price was asked for in this window (the stored marker covers later windows). */
  private readonly priceAskedNow = new Set<string>();
  /** Profiles whose server reported a request's cost itself (OpenRouter does). */
  private readonly costReportedBy = new Set<string>();
  /** Currency and exchange rates the history list was last shown with. */
  private costSettingsKey = '';
  /** History writes run one after another. */
  private historyQueue: Promise<void> = Promise.resolve();
  /** The history is encrypted (with a passphrase); see historyCrypto. */
  private encryptionOn = false;
  /** The unlocked key is kept in SecretStorage ("Remember on this computer"). */
  private keyRemembered = false;
  /** This workspace's chat, still encrypted, while the window is locked. */
  private lockedTask?: Envelope;
  private persistWarned = false;

  /** Model lists per profile id (the current profile's list is shown in the UI). */
  private readonly modelCache = new Map<string, ModelInfo[]>();
  private modelsError?: string;
  private modelWarnings: string[] = [];
  private modelsLoading = false;
  private refreshing?: Promise<void>;
  private refreshingFor?: string;
  private readonly discovering = new Map<string, Promise<DiscoveryResult>>();
  private modelRetry?: { timer: ReturnType<typeof setTimeout>; profileId: string; count: number };
  private contextInfo: ContextInfo;
  /** profile|model currently in use, to notice when a mode switch changes the model. */
  private selectionKey = '';
  private readonly pathIO?: PathGuardIO;
  /** LM Studio, or a server on this computer or the local network: its models cost nothing. */
  private readonly isLocalServer: (profile: ProviderProfile) => boolean;

  /**
   * This window's mode. It starts at the saved setting when the window opens and then changes only through this
   * window's own switch, so switching in another window (which saves the setting) does not drag this one along.
   */
  private windowMode?: AgentMode;
  get mode(): AgentMode {
    return this.windowMode ?? getSettings().mode;
  }

  private busy = false;
  private abort?: AbortController;
  private running?: Promise<void>;
  /** Messages sent while the agent was working, run in order when it is idle. */
  private readonly queue: Array<{ id: string; text: string; images: SendImage[]; quote?: QuoteRef }> = [];
  /** After Stop or an error the queue waits until the user resumes it or sends something. */
  private queuePaused = false;
  private queueTimer?: ReturnType<typeof setTimeout>;
  /** A slash command is preparing its prompt (counts as busy). */
  private preparing = false;
  /** Stop was pressed during that preparation: the turn is not started. */
  private prepareCancelled = false;
  private readonly approvals = new Map<string, (r: ApprovalResult) => void>();
  private readonly clients = new Map<string, ChatClient>();
  /** Running commands by tool card: the chat can stop one, or let the task continue while it runs. */
  private readonly commandControls = new Map<string, { stop: AbortController; keep: AbortController }>();
  /** The loop guard of a turn that paused in a loop, and the one handed to the turn that Continue starts. */
  private pausedLoopGuard?: LoopGuard;
  private resumeLoopGuard?: LoopGuard;
  /** How long a command's output may stay open after its shell ended (shorter in tests). */
  private readonly commandExitGraceMs?: number;
  /** Waits of the chat client before asking again (shorter in tests). */
  private readonly chatClientOptions: ChatClientOptions;
  /** Programs started with start_process; they keep running across tasks until stopped or the window closes. */
  private readonly processes = new ProcessManager(() => void this.postState());

  private poster: (msg: ToWebview) => void = () => undefined;
  private isViewVisible: () => boolean = () => false;
  private readonly pendingAppends = new Map<string, Partial<Record<AppendField, string>>>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  private idCounter = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly profiles: ProfileStore,
    private readonly diff: DiffPreview,
    private readonly log: vscode.OutputChannel,
    options: {
      pathGuardIO?: PathGuardIO;
      homeDir?: string;
      historyDir?: string;
      isLocalServer?: (profile: ProviderProfile) => boolean;
      commandExitGraceMs?: number;
      chatClientOptions?: ChatClientOptions;
    } = {},
  ) {
    // The PATH guard reads the Windows registry and rules are read from the home folder; tests inject fakes.
    this.pathIO = options.pathGuardIO ?? (process.platform === 'win32' ? windowsPathIO : undefined);
    this.commandExitGraceMs = options.commandExitGraceMs;
    this.chatClientOptions = options.chatClientOptions ?? {};
    this.windowMode = getSettings().mode;
    this.homeDir = options.homeDir ?? os.homedir();
    // Tests run their fake "cloud" server on this computer.
    this.isLocalServer = options.isLocalServer ?? ((p) => p.kind === 'lmstudio' || isLocalUrl(p.baseUrl) || isLanUrl(p.baseUrl));
    const historyDir = options.historyDir ?? (context.globalStorageUri ? path.join(context.globalStorageUri.fsPath, 'history') : undefined);
    this.historyStore = historyDir ? new HistoryStore(historyDir) : undefined;
    this.migrateModelSetup();
    this.restore();
    this.contextInfo = this.computeContextInfo();
    this.selectionKey = this.keyOf(this.currentProfile());
    void this.reloadProjectContext();
    // An encrypted history is unlocked by a remembered key; otherwise the view shows the lock screen.
    this.historyQueue = this.initEncryption().catch((e) => this.log.appendLine(`[encryption] ${errorMessage(e)}`));
    // A chat restored from before the history existed is added to it (not one the user deleted from the
    // history); then a chat another window asked this one to open (with "Open workspace") is resumed.
    if (!this.taskId && !this.historyDeleted && this.items.some((i) => i.type === 'user')) {
      this.historyDirty = true;
      this.queueHistorySave();
    }
    void this.historyQueue.then(() => this.checkPendingOpen()).catch((e) => this.log.appendLine(`[history] ${errorMessage(e)}`));
  }

  // ------------------------------------------------------------------------------------------
  // Workspace trust, rules and skills

  /** VS Code's Workspace Trust; an empty window counts as trusted. */
  private trusted(): boolean {
    return vscode.workspace.isTrusted !== false;
  }

  /** Re-reads rules and skills (project files only in trusted folders). Cheap: a few small files. */
  async reloadProjectContext(): Promise<void> {
    const s = getSettings();
    const ctx = this.contextInfo?.contextWindow ?? s.defaultContextWindow;
    try {
      this.projectContext = await loadProjectContext({
        root: this.workspaceRoot(),
        home: this.homeDir,
        trusted: this.trusted(),
        projectRules: s.projectRules,
        maxRuleChars: Math.round(clamp(ctx * (this.smallContext(s, ctx) ? 0.08 : 0.12) * 3.5, 2000, 40000)),
      });
    } catch (e) {
      this.log.appendLine(`[rules] ${errorMessage(e)}`);
      this.projectContext = EMPTY_CONTEXT;
    }
  }

  async onTrustGranted(): Promise<void> {
    this.restrictedSession = false;
    await this.reloadProjectContext();
    const { rules, skills } = this.projectContext;
    this.addNotice('info', `Folder trusted. Loaded ${rules.length} rule file${rules.length === 1 ? '' : 's'} and ${skills.length} skill${skills.length === 1 ? '' : 's'}.`);
    await this.postState();
  }

  /** "Continue without trusting": the agent works, but nothing is loaded from the folder and edits/commands always ask. */
  async continueRestricted(): Promise<void> {
    this.restrictedSession = true;
    this.addNotice(
      'warning',
      'Restricted mode: project rules, skills and session notes from this folder are not loaded, and every file edit and command needs your approval. Trust the folder to lift this.',
    );
    await this.postState();
  }

  private rulesSummary(): string {
    const { rules, skills, rulesTruncated } = this.projectContext;
    const lines: string[] = [];
    lines.push(rules.length ? 'Rules (added to every request):' : 'No rules loaded.');
    for (const r of rules) lines.push(`- ${r.label} (${r.scope}, ~${estimateTextTokens(r.text)} tokens)`);
    if (rulesTruncated) lines.push('  The rules were cut off to fit the context window.');
    lines.push(skills.length ? 'Skills (loaded on demand):' : 'No skills installed.');
    for (const sk of skills) lines.push(`- ${sk.name} (${sk.scope}): ${sk.description}`);
    if (!this.trusted()) lines.push('This folder is not trusted, so its project rules and skills are not loaded.');
    lines.push('Locations: AGENTS.md, .clinerules, .ai-code-buddy/rules/ and .ai-code-buddy/skills/ (or .claude/skills/) in the project; ~/.ai-code-buddy/rules/ and ~/.ai-code-buddy/skills/ for your own. Folders named .local-agent from before version 1.0 are read where no .ai-code-buddy folder exists.');
    return lines.join('\n');
  }

  // ------------------------------------------------------------------------------------------
  // Which provider + model is used (Plan / Act / fallback)

  /** The model list of the profile currently shown in the UI. */
  private get models(): ModelInfo[] {
    return this.modelCache.get(this.currentProfile().id) ?? [];
  }

  private keyOf(p: ProviderProfile | undefined): string {
    return p ? `${p.id}|${p.model ?? ''}` : '';
  }

  /** Existing users: their active profile and model become the Act model. */
  private migrateModelSetup(): void {
    const setup = this.profiles.modelSetup();
    if (setup.act) return;
    const p = this.profiles.active();
    void this.profiles.setModelSetup({ ...setup, act: { profileId: p.id, model: p.model ?? '' } });
  }

  /** Plan mode uses its own model only when "separate Plan model" is on. */
  private slotRole(mode: AgentMode = this.mode): 'plan' | 'act' {
    return mode === 'plan' && this.profiles.modelSetup().separatePlan ? 'plan' : 'act';
  }

  private profileForSlot(slot: ModelSlot | undefined): ProviderProfile | undefined {
    const p = this.profiles.get(slot?.profileId);
    return p && slot ? { ...p, model: slot.model || p.model } : undefined;
  }

  /** The provider profile (with the selected model) for the current mode. */
  private currentProfile(mode: AgentMode = this.mode): ProviderProfile {
    const setup = this.profiles.modelSetup();
    const slot = this.slotRole(mode) === 'plan' ? setup.plan : setup.act;
    return this.profileForSlot(slot) ?? this.profileForSlot(setup.act) ?? this.profiles.active();
  }

  private fallbackProfile(): ProviderProfile | undefined {
    const setup = this.profiles.modelSetup();
    const p = setup.fallbackEnabled ? this.profileForSlot(setup.fallback) : undefined;
    return p?.model ? p : undefined;
  }

  /** Stores the provider/model choice for the current mode's slot. */
  private async setCurrentSlot(slot: ModelSlot): Promise<void> {
    const setup = this.profiles.modelSetup();
    if (this.slotRole() === 'plan') setup.plan = slot;
    else setup.act = slot;
    await this.profiles.setModelSetup(setup);
    await this.profiles.setActive(slot.profileId);
    const p = this.profiles.get(slot.profileId);
    // Remember the last model used with each profile.
    if (p && slot.model && p.model !== slot.model) await this.profiles.upsert({ ...p, model: slot.model });
  }

  /** Called after anything that may change the model in use (mode switch, new selection). */
  private onSelectionChanged(): void {
    const key = this.keyOf(this.currentProfile());
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      this.resetCalibration();
    }
    this.contextInfo = this.computeContextInfo();
  }

  async saveModelSetup(setup: ModelSetup): Promise<void> {
    const valid = (slot?: ModelSlot) => (slot && this.profiles.get(slot.profileId) && slot.model.trim() ? { profileId: slot.profileId, model: slot.model.trim() } : undefined);
    const next: ModelSetup = {
      act: valid(setup.act),
      plan: valid(setup.plan),
      separatePlan: setup.separatePlan === true && !!valid(setup.plan),
      fallback: valid(setup.fallback),
      fallbackEnabled: setup.fallbackEnabled === true && !!valid(setup.fallback),
      fallbackAfter: Math.min(10, Math.max(1, Math.round(Number(setup.fallbackAfter) || 3))),
    };
    if (!next.act) {
      this.post({ type: 'setupResult', ok: false, message: 'Choose a provider and a model for Act mode.' });
      return;
    }
    await this.profiles.setModelSetup(next);
    // Each connection remembers the model chosen for it (the Act model last, so it wins): switching
    // connections in the header, or saving a connection, brings that model back. Remembering only when
    // none was remembered yet left the old model there, and it came back after the next switch or save.
    for (const slot of [next.fallback, next.plan, next.act]) {
      const p = slot && this.profiles.get(slot.profileId);
      if (p && slot && p.model !== slot.model) await this.profiles.upsert({ ...p, model: slot.model });
    }
    await this.profiles.setActive(next.act.profileId);
    this.onSelectionChanged();
    this.post({ type: 'setupResult', ok: true, message: 'Models saved.' });
    await this.postState();
    if (!this.modelCache.has(this.currentProfile().id)) await this.refreshModels({ quiet: true });
  }

  async finishOnboarding(): Promise<void> {
    await this.profiles.setOnboarded(true);
    await this.postState();
  }

  /** Model list for any profile (used by the setup wizard). */
  async listModels(profileId: string): Promise<void> {
    const p = this.profiles.get(profileId);
    if (!p) {
      this.post({ type: 'modelList', profileId, models: [], error: 'This provider no longer exists. Choose another one.' });
      return;
    }
    try {
      const result = await this.discoverFor(p, 'listing models');
      this.post({ type: 'modelList', profileId, models: result.models });
    } catch (e) {
      const msg = friendlyError(e, p);
      this.log.appendLine(`[models] ${p.name}: ${msg}`);
      this.post({ type: 'modelList', profileId, models: this.modelCache.get(p.id) ?? [], error: msg });
    }
  }

  /** Cached model list for a profile, refreshed when asked (quietly, errors ignored). */
  private async ensureModels(profile: ProviderProfile, refresh = false): Promise<ModelInfo[]> {
    if (!refresh && this.modelCache.has(profile.id)) return this.modelCache.get(profile.id)!;
    try {
      return (await this.discoverFor(profile, 'reading model details')).models;
    } catch (e) {
      this.log.appendLine(`[models] Could not read the model details of ${profile.name} (${errorMessage(e)}); using the last known ones.`);
      return this.modelCache.get(profile.id) ?? [];
    }
  }

  /**
   * Asks the server of a profile for its models and caches them. Requests for the same server that overlap
   * (the wizard's three model pickers, a refresh) share one round trip; retries are written to the log.
   */
  private discoverFor(profile: ProviderProfile, purpose: string): Promise<DiscoveryResult> {
    const key = `${profile.id}\n${profile.kind}\n${profile.baseUrl}`;
    const pending = this.discovering.get(key);
    if (pending) return pending;
    const run: Promise<DiscoveryResult> = (async () => {
      const ep = resolveEndpoint(profile.kind, profile.baseUrl, await this.profiles.apiKey(profile.id));
      const result = await discoverModels(ep, { onRetry: (info) => this.logRetry(`${purpose} (${profile.name})`, info) });
      // The profile may have been pointed at another server while this request ran.
      if (this.profiles.get(profile.id)?.baseUrl === profile.baseUrl) {
        this.modelCache.set(profile.id, result.models);
        if (profile.kind === 'lmstudio') await this.rememberLoadedContexts(profile.id, result.models);
      }
      return result;
    })().finally(() => {
      if (this.discovering.get(key) === run) this.discovering.delete(key);
    });
    this.discovering.set(key, run);
    return run;
  }

  /**
   * Remembers the context length of each loaded LM Studio model, for the moments it is reported as not loaded
   * (being reloaded, after an engine restart). A limit learned from an overflow error is older news than a
   * model seen loaded, so it is dropped.
   */
  private async rememberLoadedContexts(profileId: string, models: ModelInfo[]): Promise<void> {
    const current = this.profiles.get(profileId)?.model?.toLowerCase();
    for (const m of models) {
      if (!m.loaded || !m.loadedContext) continue;
      await this.profiles.rememberLoadedContext(profileId, m.id, m.loadedContext);
      const chosen = this.profiles.get(profileId)?.model;
      if (chosen && current === m.id.toLowerCase() && this.profiles.learnedContext(profileId, chosen)) await this.profiles.setLearnedContext(profileId, chosen, undefined);
    }
  }

  private logRetry(what: string, info: RetryInfo): void {
    const wait = info.delayMs ? ` in ${(info.delayMs / 1000).toFixed(1)}s` : '';
    this.log.appendLine(`[network] ${what}: ${info.error}. Trying again${wait} (attempt ${info.attempt + 1} of ${info.attempts}).`);
  }

  /**
   * After the model list could not be loaded because the server was unreachable (LM Studio not started yet,
   * the other computer waking up, a dropped Wi-Fi link), tries again in the background a few times.
   */
  private scheduleModelRetry(profileId: string, err: unknown): void {
    const count = this.modelRetry?.profileId === profileId ? this.modelRetry.count + 1 : 1;
    this.cancelModelRetry();
    const delays = [10, 30, 60, 120];
    if (!isTransientNetworkError(err) || count > delays.length) return;
    const delay = delays[count - 1] * 1000;
    this.log.appendLine(`[models] Will try again in ${delay / 1000}s.`);
    const timer = setTimeout(() => {
      if (this.modelRetry?.timer !== timer) return;
      if (this.currentProfile().id !== profileId || this.busy) {
        this.modelRetry = undefined;
        return;
      }
      void this.refreshModels({ quiet: !this.modelsError, auto: true });
    }, delay);
    timer.unref?.();
    this.modelRetry = { timer, profileId, count };
  }

  private cancelModelRetry(): void {
    if (this.modelRetry) clearTimeout(this.modelRetry.timer);
    this.modelRetry = undefined;
  }

  connectView(post: (msg: ToWebview) => void, isVisible: () => boolean): void {
    this.poster = post;
    this.isViewVisible = isVisible;
  }

  dispose(): void {
    this.queue.length = 0;
    if (this.queueTimer) clearTimeout(this.queueTimer);
    this.cancel();
    this.cancelModelRetry();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    void this.processes.stopAll();
  }

  // ------------------------------------------------------------------------------------------
  // Background processes (start_process)

  /** The chat's Stop button on a running process. The model hears about it with its next step. */
  async stopProcess(name: string): Promise<void> {
    try {
      await this.processes.stop(name, 'user');
    } catch (e) {
      this.log.appendLine(`[process] ${errorMessage(e)}`);
    }
  }

  /** The chat's Output button: the output kept of a process, in an editor tab. */
  async showProcessOutput(name: string): Promise<void> {
    const out = this.processes.outputOf(name);
    if (!out) return;
    const doc = await vscode.workspace.openTextDocument({ content: `${out.name}: ${out.command}\n\n${out.text}`, language: 'log' });
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  /** Stops every background process (the window closes; tests). */
  stopAllProcesses(): Promise<void> {
    return this.processes.stopAll();
  }

  // ------------------------------------------------------------------------------------------
  // View state

  async postInit(): Promise<void> {
    this.post({ type: 'init', state: await this.snapshot(), items: this.items });
    await this.postHistory();
  }

  async postState(): Promise<void> {
    this.post({ type: 'state', state: await this.snapshot() });
  }

  private postUsage(): void {
    this.post({ type: 'usage', usage: this.usageView() });
  }

  private async snapshot(): Promise<StateView> {
    const current = this.currentProfile();
    const setup = this.profiles.modelSetup();
    return {
      profiles: this.profiles.list(),
      activeProfileId: current.id,
      activeModel: current.model ?? '',
      slotRole: this.slotRole(),
      modelSetup: setup,
      fallbackLabel: this.fallbackProfile() ? `${this.fallbackProfile()!.model} (${this.fallbackProfile()!.name})` : undefined,
      needsOnboarding: !this.profiles.onboarded(),
      trust: { trusted: this.trusted(), restricted: this.restrictedSession, folder: this.workspaceRoot() },
      project: {
        rules: this.projectContext.rules.map((r) => ({ label: r.label, scope: r.scope, tokens: estimateTextTokens(r.text) })),
        skills: this.projectContext.skills.map((s) => ({ name: s.name, scope: s.scope })),
        truncated: this.projectContext.rulesTruncated,
      },
      keyStatus: await this.profiles.keyStatus(),
      models: this.models,
      modelsError: this.modelsError,
      modelWarnings: this.modelWarnings,
      modelsLoading: this.modelsLoading,
      settings: { ...uiSettings(), mode: this.mode },
      systemPromptSource: systemPromptSource(),
      busy: this.working,
      queue: this.queue.map((q) => ({ id: q.id, text: q.text, images: q.images.length, ...(q.quote ? { quoted: true } : {}) })),
      queuePaused: this.queuePaused,
      processes: this.processes.running().map((p) => ({ name: p.name, command: p.command, pid: p.pid, urls: p.urls })),
      historyLock: { enabled: this.encryptionOn, locked: this.historyLocked, remembered: this.keyRemembered },
      usage: this.usageView(),
      commands: SLASH_COMMANDS,
      presets: PROVIDER_PRESETS,
    };
  }

  // ------------------------------------------------------------------------------------------
  // Cost

  /**
   * A model's price: typed in by the user, published by the provider in its model list, free for LM Studio
   * and servers on this computer or network, or unknown.
   */
  private priceInfo(profileId: string, model: string): { price?: ModelPrice; source: PriceSource; listed?: ModelPrice } {
    const listed = this.modelCache.get(profileId)?.find((m) => m.id === model)?.price;
    const custom = this.profiles.price(profileId, model);
    if (custom) return { price: custom, source: 'custom', listed };
    if (listed) return { price: listed, source: 'provider', listed };
    const p = this.profiles.get(profileId);
    if (p && this.isLocalServer(p)) return { price: { input: 0, output: 0 }, source: 'local' };
    return { source: 'unknown' };
  }

  /** Counts one request's tokens against its model. Without a usage report, the tokens are estimated. */
  private recordUsage(profile: ProviderProfile, model: string, result: ChatResult, promptEstimate: number): void {
    const usage: TokenUsage = result.usage ?? {
      promptTokens: Math.max(1, Math.round(promptEstimate)),
      completionTokens: estimateTextTokens(`${result.content}${result.reasoning}${result.toolCalls.length ? JSON.stringify(result.toolCalls) : ''}`),
      totalTokens: 0,
    };
    const key = usageKey(profile.id, model);
    this.chatUsage = addUsage(this.chatUsage, key, usage, !result.usage);
    if (usage.cost !== undefined) this.costReportedBy.add(profile.id);
    // The provider reported this request's cost: nothing to ask.
    else void this.askPriceOnce(profile, model).catch((e) => this.log.appendLine(`[cost] ${errorMessage(e)}`));
  }

  /**
   * Looks for the model's price (typed in, in the provider's model list, or free because the server is
   * local) and, when there is none, asks the user once per model, in the chat.
   */
  private async askPriceOnce(profile: ProviderProfile, model: string): Promise<void> {
    const key = usageKey(profile.id, model);
    if (this.priceAskedNow.has(key) || this.profiles.priceAsked(profile.id, model)) return;
    this.priceAskedNow.add(key);
    // Usually already loaded; a fallback provider's list may not be yet.
    if (!this.modelCache.has(profile.id)) await this.ensureModels(profile);
    if (this.priceInfo(profile.id, model).source !== 'unknown') {
      this.postUsage();
      return;
    }
    this.addItem<UiNotice>({
      type: 'notice',
      level: 'info',
      text: `${profile.name} doesn't list a price for ${model}, so this chat's cost can't be worked out. Enter the model's price (from the provider's pricing page) to see it.`,
      action: { id: `enterPrices|${key}`, label: 'Enter prices' },
      actions: [
        { id: `priceFree|${key}`, label: "It's free" },
        { id: `priceNever|${key}`, label: "Don't ask again" },
      ],
    });
  }

  /** The cost of a chat's usage with today's prices. */
  private costOf(usage: ChatUsage): CostView {
    const split = (key: string): [string, string] => {
      const i = key.indexOf('::');
      return [key.slice(0, i), key.slice(i + 2)];
    };
    const { costCurrency, exchangeRates } = getSettings();
    const infos = new Map(Object.keys(usage).map((k) => [k, this.priceInfo(...split(k))]));
    const t = totalCost(usage, (k) => infos.get(k)?.price);
    const shown = convertAmounts(t.amounts, costCurrency, exchangeRates);
    const keys = Object.keys(usage);
    const free = keys.length > 0 && keys.every((k) => infos.get(k)?.source === 'local' && !usage[k].reportedUsd);
    const lines = keys.map((k) => {
      const [profileId, model] = split(k);
      const m = usage[k];
      const info = infos.get(k)!;
      const one = totalCost({ [k]: m }, () => info.price);
      const name = this.profiles.get(profileId)?.name ?? 'removed provider';
      const tokens = `${fmtTokens(m.inputTokens)} in${m.cachedTokens ? ` (${fmtTokens(m.cachedTokens)} cached)` : ''}, ${fmtTokens(m.outputTokens)} out`;
      const cost = one.unpriced
        ? 'no price'
        : info.source === 'local' && !m.reportedUsd
          ? 'free'
          : formatConverted(convertAmounts(one.amounts, costCurrency, exchangeRates));
      return `${model} (${name}): ${cost}, ${tokens}`;
    });
    const missing = keys.find((k) => {
      const m = usage[k];
      return m.pricedInput + m.pricedOutput > 0 && !infos.get(k)?.price;
    });
    // "~": some token counts were estimated. "≥": some models have no price, so the real total is higher.
    let text = '';
    if (t.requests) text = free ? 'Free' : `${t.unpriced ? '≥' : t.estimated ? '~' : ''}${formatConverted(shown)}`;
    return {
      text,
      amount: shown.amount,
      currency: shown.currency,
      missingRates: shown.missingRates,
      requests: t.requests,
      inputTokens: t.inputTokens,
      cachedTokens: t.cachedTokens,
      outputTokens: t.outputTokens,
      estimated: t.estimated,
      unpriced: t.unpriced,
      free,
      details: lines.join('\n'),
      target: missing ? (([profileId, model]) => ({ profileId, model }))(split(missing)) : undefined,
    };
  }

  /** The current chat's cost, for the meter. The price editor opens with the model in use unless one has no price. */
  private costView(): CostView {
    const view = this.costOf(this.chatUsage);
    const p = this.currentProfile();
    if (!view.target && p.model) view.target = { profileId: p.id, model: p.model };
    return view;
  }

  /** Price details of one model, for the price editor. */
  postPriceInfo(profileId: string, model: string): void {
    const p = this.profiles.get(profileId);
    if (!p || !model) return;
    const info = this.priceInfo(profileId, model);
    this.post({
      type: 'priceInfo',
      info: {
        profileId,
        profileName: p.name,
        model,
        source: info.source,
        price: info.price,
        listed: info.listed,
        reportsCost: this.costReportedBy.has(profileId) || /(^|\.)openrouter\.ai$/i.test(hostOf(p.baseUrl)),
      },
    });
  }

  /** Saves (or, with undefined, removes) the price the user typed in for a model. */
  async setPrice(profileId: string, model: string, price: ModelPrice | undefined): Promise<void> {
    if (!this.profiles.get(profileId) || !model) return;
    const valid = price === undefined ? undefined : parsePrice(price);
    if (price !== undefined && !valid) {
      void vscode.window.showWarningMessage('Prices must be numbers of 0 or more.');
      return;
    }
    await this.profiles.setPrice(profileId, model, valid);
    await this.profiles.setPriceAsked(profileId, model);
    this.postPriceInfo(profileId, model);
    this.postUsage();
    await this.postHistory();
  }

  /** Buttons of the "no price" notice: "enterPrices|profileId::model" and the like. */
  private async priceNoticeAction(itemId: string, action: string): Promise<boolean> {
    const bar = action.indexOf('|');
    if (bar < 0) return false;
    const verb = action.slice(0, bar);
    const key = action.slice(bar + 1);
    const sep = key.indexOf('::');
    if (!['enterPrices', 'priceFree', 'priceNever'].includes(verb) || sep < 0) return false;
    const profileId = key.slice(0, sep);
    const model = key.slice(sep + 2);
    if (verb === 'enterPrices') {
      this.post({ type: 'openPrices', profileId, model });
      return true;
    }
    if (verb === 'priceFree') await this.setPrice(profileId, model, { input: 0, output: 0 });
    else await this.profiles.setPriceAsked(profileId, model);
    this.removeItem(itemId);
    return true;
  }

  private usageView(): UsageView {
    // The mode is this window's own, so the estimate matches what a turn would send.
    const s: AgentSettings = { ...getSettings(), mode: this.mode };
    const ctx = this.contextInfo.contextWindow;
    return {
      cost: this.costView(),
      promptTokens: this.estimatePrompt(s),
      contextWindow: ctx,
      threshold: s.compactionEnabled ? this.compactionTrigger(ctx, s) / ctx : 1,
      autoCompact: s.compactionEnabled,
      source: this.contextInfo.source,
      description: this.contextInfo.description,
      compactions: this.compactions,
    };
  }

  onSettingsChanged(): void {
    // Switching between Plan and Act may switch the model.
    this.onSelectionChanged();
    void this.reloadProjectContext().then(() => this.postState());
    // The history list shows costs in the chosen currency.
    const s = getSettings();
    const costKey = JSON.stringify([s.costCurrency, s.exchangeRates]);
    if (costKey !== this.costSettingsKey) {
      this.costSettingsKey = costKey;
      void this.postHistory().catch((e) => this.log.appendLine(`[history] ${errorMessage(e)}`));
    }
    // Only once the chat view has loaded models in this window (no network traffic before it is used).
    if (this.modelsRequested && !this.busy && !this.modelCache.has(this.currentProfile().id)) void this.refreshModels({ quiet: true });
  }

  async onProfilesChanged(): Promise<void> {
    this.clients.clear();
    await this.postState();
    await this.refreshModels();
  }

  // ------------------------------------------------------------------------------------------
  // Context accounting

  private tools(mode: AgentMode): ToolDefinition[] | undefined {
    return toolsForMode(mode, {
      compact: this.smallContext(),
      skills: this.projectContext.skills.length > 0,
      // check_page and inspect_app take a lot of room: not for windows of 16K tokens or less.
      uiChecks: (this.contextInfo?.contextWindow ?? Infinity) > 16_384,
    });
  }

  /** Experimental small-context techniques: on for windows of 48K tokens or less (setting: auto/on/off). */
  private smallContext(s: AgentSettings = getSettings(), ctx: number = this.contextInfo?.contextWindow ?? Infinity): boolean {
    return s.smallContextMode === 'on' || (s.smallContextMode === 'auto' && ctx <= 49_152);
  }

  /** Character budget for one tool result. */
  private maxToolOutputChars(s: AgentSettings = getSettings()): number {
    const share = this.smallContext(s) ? 0.12 : 0.25;
    return Math.round(clamp((this.contextInfo.contextWindow * share * 3.5) / Math.max(1, this.calibration.ratio), 2000, 60000));
  }

  private systemPrompt(s: AgentSettings, mode: AgentMode = s.mode): string {
    const shell = resolveShell(s.commandShell);
    const platform = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
    return buildSystemPrompt({
      mode,
      workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      platform,
      shellLabel: shell.label,
      shellHint: shell.hint,
      customInstructions: s.customInstructions,
      instructionsMode: s.systemPromptMode,
      date: new Date().toDateString(),
      smallContext: this.smallContext(s),
      contextWindow: this.contextInfo?.contextWindow,
      rules: this.projectContext.rulesText,
      skills: this.projectContext.skills,
    });
  }

  /** Estimated tokens of the system prompt plus tool definitions (uncalibrated). */
  private fixedEstimate(s: AgentSettings, mode: AgentMode = s.mode): number {
    return estimateTextTokens(this.systemPrompt(s, mode)) + MESSAGE_OVERHEAD + estimateToolsTokens(this.tools(mode));
  }

  /**
   * Prompt size of the next request. Anchored to the last prompt_tokens the server reported when available,
   * plus a calibrated estimate of everything added since.
   */
  private estimatePrompt(s: AgentSettings = getSettings()): number {
    const fixed = this.fixedEstimate(s);
    const lu = this.lastUsage;
    if (lu && lu.historyLength <= this.history.length) {
      const extra = estimateMessagesTokens(this.history.slice(lu.historyLength)) + (fixed - lu.fixedEstimate);
      return Math.max(0, lu.promptTokens + this.calibration.apply(extra));
    }
    return this.calibration.apply(fixed + estimateMessagesTokens(this.history));
  }

  /** Tokens kept free for the model's reply. */
  private outputReserve(ctx: number, s: AgentSettings): number {
    return s.maxOutputTokens > 0 ? Math.min(s.maxOutputTokens, Math.floor(ctx * 0.5)) : Math.min(4096, Math.floor(ctx * 0.15));
  }

  /** Prompt size at which auto-compaction starts. */
  private compactionTrigger(ctx: number, s: AgentSettings): number {
    return Math.min(Math.floor(ctx * s.compactionThreshold), ctx - this.outputReserve(ctx, s));
  }

  /** Server information about the selected model of a profile (from the cached model list). */
  private modelInfo(p: ProviderProfile = this.currentProfile()): ModelInfo | undefined {
    if (!p.model) return undefined;
    const list = this.modelCache.get(p.id) ?? [];
    const want = p.model.toLowerCase();
    return list.find((m) => m.id === p.model) ?? list.find((m) => m.id.toLowerCase() === want);
  }

  private computeContextInfo(p: ProviderProfile = this.currentProfile()): ContextInfo {
    return resolveContextWindow({
      kind: p.kind,
      override: p.contextWindowOverride,
      model: this.modelInfo(p),
      learned: p.model ? this.profiles.learnedContext(p.id, p.model) : undefined,
      lastLoaded: p.model ? this.profiles.lastLoadedContext(p.id, this.modelInfo(p)?.id ?? p.model) : undefined,
      presetContext: p.assumedContextWindow,
      defaultContext: getSettings().defaultContextWindow,
    });
  }

  private resetCalibration(): void {
    this.calibration.reset();
    this.lastUsage = undefined;
  }

  // ------------------------------------------------------------------------------------------
  // Profiles and models

  private async client(profile: ProviderProfile): Promise<ChatClient> {
    const key = await this.profiles.apiKey(profile.id);
    const ep = resolveEndpoint(profile.kind, profile.baseUrl, key);
    const cacheKey = `${profile.id}|${ep.kind}|${ep.apiBase}|${key ?? ''}|${profile.sendReasoning ? 1 : 0}`;
    let c = this.clients.get(cacheKey);
    if (!c) {
      c = new ChatClient(ep, { ...this.chatClientOptions, sendReasoning: profile.sendReasoning });
      this.clients.set(cacheKey, c);
    }
    return c;
  }

  private modelsRequested = false;

  /** First model list of this window, loaded when the chat view opens. */
  loadModelsOnce(): Promise<void> {
    if (this.modelsRequested) return Promise.resolve();
    this.modelsRequested = true;
    return this.refreshModels();
  }

  /** Reloads the model list of the profile used by the current mode (shown in the UI). */
  refreshModels(opts: { quiet?: boolean; auto?: boolean } = {}): Promise<void> {
    this.modelsRequested = true;
    const profileId = this.currentProfile().id;
    if (this.refreshing) {
      if (this.refreshingFor === profileId) return this.refreshing;
      return this.refreshing.then(() => this.refreshModels(opts));
    }
    // A refresh the user asked for starts the background retries over.
    if (!opts.auto) this.cancelModelRetry();
    const run = async () => {
      const profile = this.currentProfile();
      if (!opts.quiet) {
        this.modelsLoading = true;
        await this.postState();
      }
      try {
        const result = await this.discoverFor(profile, 'loading models');
        if (this.currentProfile().id !== profile.id) return;
        this.cancelModelRetry();
        if (opts.auto) this.log.appendLine(`[models] Connected to ${profile.name}: ${result.models.length} model(s).`);
        this.modelsError = undefined;
        this.modelWarnings = result.warnings;
        for (const w of result.warnings) this.log.appendLine(`[models] ${w}`);
        if (!profile.model && result.models.length) {
          const pick = result.models.find((m) => m.loaded) ?? result.models[0];
          await this.setCurrentSlot({ profileId: profile.id, model: pick.id });
        }
      } catch (e) {
        if (this.currentProfile().id !== profile.id) return;
        const msg = friendlyError(e, profile);
        this.log.appendLine(`[models] ${profile.name}: ${msg}`);
        if (!opts.quiet) {
          if (!this.modelCache.get(profile.id)?.length) this.modelCache.set(profile.id, []);
          this.modelsError = msg;
        }
        this.scheduleModelRetry(profile.id, e);
      } finally {
        this.modelsLoading = false;
        this.onSelectionChanged();
        await this.postState();
      }
    };
    this.refreshingFor = profileId;
    this.refreshing = run().finally(() => {
      this.refreshing = undefined;
      this.refreshingFor = undefined;
    });
    return this.refreshing;
  }

  /** Header profile dropdown: the provider for the current mode. */
  async selectProfile(id: string): Promise<void> {
    const p = this.profiles.get(id);
    if (this.busy || !p || this.currentProfile().id === id) return;
    await this.setCurrentSlot({ profileId: id, model: p.model ?? '' });
    this.modelsError = undefined;
    this.modelWarnings = [];
    this.onSelectionChanged();
    await this.postState();
    await this.refreshModels();
  }

  /** Lets the user type a model name (for servers whose model list is incomplete or unavailable). */
  async enterModel(): Promise<void> {
    if (this.busy) return;
    const current = this.currentProfile().model;
    const model = await vscode.window.showInputBox({
      title: 'Model name',
      prompt: 'The exact model ID the server expects, e.g. deepseek-flash, glm-5.4 or gpt-5.',
      value: current ?? '',
      ignoreFocusOut: true,
    });
    if (model?.trim()) await this.selectModel(model.trim());
    else await this.postState(); // reset the dropdown
  }

  /**
   * Header model dropdown: the model for the current mode. Chosen while a step is still finishing (the
   * dropdown was not disabled yet), it is taken over when the agent is idle instead of being dropped.
   */
  async selectModel(model: string): Promise<void> {
    if (this.busy) {
      this.pendingModel = model;
      return;
    }
    this.pendingModel = undefined;
    const p = this.currentProfile();
    if (p.model === model) return;
    await this.setCurrentSlot({ profileId: p.id, model });
    this.onSelectionChanged();
    await this.postState();
  }

  /** A model chosen while the agent was busy (see selectModel). */
  private pendingModel: string | undefined;

  async saveProfile(form: ProfileForm, apiKey?: string, clearKey?: boolean, copyKeyFrom?: string): Promise<void> {
    if (this.busy) {
      this.post({ type: 'connectionResult', ok: false, message: 'Stop the agent before changing the connection.' });
      return;
    }
    const kind = form.kind === 'openai' ? 'openai' : 'lmstudio';
    try {
      const baseUrl = (form.baseUrl ?? '').trim();
      resolveEndpoint(kind, baseUrl); // validates the URL
      const existing = form.id ? this.profiles.list().find((p) => p.id === form.id) : undefined;
      // "http://host:1234/v1/" and "http://HOST:1234/v1" are the same server: its model stays chosen.
      const sameServer = !!existing && existing.kind === kind && sameBaseUrl(existing.baseUrl, baseUrl);
      // The model in use with this connection (the current mode's), else the one it remembers.
      const slot = this.slotRole() === 'plan' ? this.profiles.modelSetup().plan : this.profiles.modelSetup().act;
      const keptModel = sameServer ? (slot?.profileId === existing!.id && slot.model ? slot.model : existing!.model) : undefined;
      const override = Number(form.contextWindowOverride);
      const preset = findPreset(form.preset);
      // The first LM Studio connection the user saves replaces the built-in "LM Studio (local)" placeholder,
      // so a server on another computer does not leave a dead localhost entry behind.
      const replacesPlaceholder = !existing && kind === 'lmstudio' && this.profiles.onlyPlaceholder();
      const profile: ProviderProfile = {
        id: existing?.id ?? (replacesPlaceholder ? DEFAULT_PROFILE.id : `p${Date.now().toString(36)}`),
        name: form.name?.trim() || defaultConnectionName(kind, baseUrl, preset?.label, this.profiles.list(), existing?.id ?? (replacesPlaceholder ? DEFAULT_PROFILE.id : undefined)),
        kind,
        baseUrl,
        model: keptModel,
        contextWindowOverride: Number.isFinite(override) && override > 0 ? Math.floor(override) : undefined,
        // Provider quirks follow the preset as long as the address is the preset's address.
        assumedContextWindow: preset && preset.baseUrl === baseUrl ? preset.assumedContextWindow : undefined,
        sendReasoning: form.sendReasoning === true,
        preset: preset?.id,
      };
      // Read before the upsert: a copied key may come from the placeholder this profile replaces.
      const copiedKey = copyKeyFrom && copyKeyFrom !== profile.id && !apiKey?.trim() ? await this.profiles.apiKey(copyKeyFrom) : undefined;
      await this.profiles.upsert(profile);
      if (clearKey) await this.profiles.setApiKey(profile.id, undefined);
      else if (apiKey?.trim()) await this.profiles.setApiKey(profile.id, apiKey);
      else if (copiedKey) await this.profiles.setApiKey(profile.id, copiedKey);
      this.clients.clear();
      if (!sameServer) this.modelCache.delete(profile.id);
      // The saved profile becomes the provider for the current mode.
      await this.setCurrentSlot({ profileId: profile.id, model: profile.model ?? '' });
      this.modelsError = undefined;
      this.onSelectionChanged();
      // The view must know the new profile before it is told to select it (the setup wizard does so at once).
      await this.postState();
      this.post({ type: 'profileSaved', id: profile.id });
      this.post({ type: 'connectionResult', ok: true, message: `Saved "${profile.name}". Loading models…` });
      await this.refreshModels();
      // An API key sent over plain http:// across the internet: said with the result, and logged.
      const insecure = plainHttpKeyWarning(baseUrl, !!(await this.profiles.apiKey(profile.id)));
      if (insecure) this.log.appendLine(`[connection] ${profile.name}: ${insecure}`);
      const note = insecure ? `\n${insecure}` : '';
      if (this.modelsError) this.post({ type: 'connectionResult', ok: false, message: `${this.modelsError}${note}` });
      else this.post({ type: 'connectionResult', ok: true, message: `Saved "${profile.name}". ${this.models.length} model(s) available.${note}` });
    } catch (e) {
      this.post({ type: 'connectionResult', ok: false, message: friendlyError(e, { kind, baseUrl: form.baseUrl }) });
    }
  }

  async testConnection(form: ProfileForm, apiKey?: string, copyKeyFrom?: string): Promise<void> {
    const kind = form.kind === 'openai' ? 'openai' : 'lmstudio';
    try {
      const key =
        apiKey?.trim() ||
        (form.id ? await this.profiles.apiKey(form.id) : undefined) ||
        (copyKeyFrom ? await this.profiles.apiKey(copyKeyFrom) : undefined);
      const ep = resolveEndpoint(kind, form.baseUrl, key);
      const result = await discoverModels(ep, { onRetry: (info) => this.logRetry('connection test', info) });
      const withCtx = result.models.filter((m) => m.loadedContext || m.maxContext).length;
      const lines = [
        `Connected to ${ep.apiBase}: ${result.models.length} model${result.models.length === 1 ? '' : 's'} found${withCtx ? `, ${withCtx} with context-length information` : ''}.`,
        ...result.warnings,
      ];
      if (!result.models.length) {
        lines.push(kind === 'lmstudio' ? 'Download or load a model in LM Studio.' : 'The server returned no chat models.');
      }
      const insecure = plainHttpKeyWarning(form.baseUrl, !!key);
      if (insecure) lines.push(insecure);
      this.post({ type: 'connectionResult', ok: true, message: lines.join('\n') });
    } catch (e) {
      const msg = friendlyError(e, { kind, baseUrl: form.baseUrl });
      this.log.appendLine(`[connection test] ${msg}`);
      this.post({ type: 'connectionResult', ok: false, message: msg });
    }
  }

  async deleteProfile(id: string): Promise<void> {
    if (this.busy) return;
    const p = this.profiles.list().find((x) => x.id === id);
    if (!p) return;
    const answer = await vscode.window.showWarningMessage(
      `Delete the connection profile "${p.name}" and its saved API key?`,
      { modal: true },
      'Delete',
    );
    if (answer !== 'Delete') return;
    const wasCurrent = this.currentProfile().id === id;
    await this.profiles.remove(id);
    this.clients.clear();
    this.modelCache.delete(id);
    this.migrateModelSetup(); // the Act model may have pointed at the deleted profile
    this.onSelectionChanged();
    await this.postState();
    if (wasCurrent) await this.refreshModels();
  }

  // ------------------------------------------------------------------------------------------
  // Task control

  /** Entry point for the chat input: a slash command or a message (optionally with images and a quote). */
  async send(text: string, images: SendImage[] = [], quote?: QuoteRef, fromQueue = false): Promise<void> {
    text = text.trim();
    const quoted = quote ? normalizeQuote(quote) : undefined;
    // A quote alone is a message too: the model is asked to explain it.
    if (!text && !images.length && !quoted) return;
    if (this.historyLocked) {
      void vscode.window.showInformationMessage('The chat history is encrypted and locked. Unlock it with your passphrase first.');
      if (!fromQueue) this.restoreDraft(text, images, quoted);
      return;
    }
    if (this.working) {
      // Sent while the agent works: it runs after the current step, in order.
      this.enqueue(text, images, quoted);
      return;
    }
    // Sending something yourself picks the queue up again after a Stop or an error.
    this.queuePaused = false;
    if (!this.trusted() && !this.restrictedSession) {
      this.addNotice('warning', 'This folder is not trusted. Trust it, or choose "Continue without trusting" on the trust screen, before using the agent here.');
      if (!fromQueue) this.restoreDraft(text, images, quoted);
      return;
    }
    try {
      const command = parseSlashCommand(text);
      if (!command) {
        await this.startTurn(text, withQuote(quoted, text || (images.length ? 'Look at the attached image(s).' : '')), images, quoted);
        return;
      }
      // Slash commands build their own prompt from the raw message: a quote is not carried into them
      // (the input box keeps it for the next message).
      // Busy while a command prepares its prompt (running git, reading files): nothing else may start a
      // turn on this conversation in between, and Stop works during the preparation as well.
      this.preparing = true;
      this.prepareCancelled = false;
      void this.postState();
      try {
        await this.runSlashCommand(command, text, images);
      } finally {
        this.preparing = false;
        this.prepareCancelled = false;
        void this.postState();
      }
    } finally {
      // Whatever happened (a turn, a command without a turn, nothing at all), the queue goes on.
      this.scheduleQueue();
    }
  }

  /** The agent runs a turn, or a slash command prepares one. */
  private get working(): boolean {
    return this.busy || this.preparing;
  }

  // ------------------------------------------------------------------------------------------
  // Queued messages

  private enqueue(text: string, images: SendImage[], quote?: QuoteRef): void {
    if (this.queue.length >= MAX_QUEUED) {
      void vscode.window.showWarningMessage(`At most ${MAX_QUEUED} messages can wait in the queue. The message is back in the input box.`);
      this.restoreDraft(text, images, quote);
      return;
    }
    this.queue.push({ id: `q${Date.now().toString(36)}${(this.idCounter++).toString(36)}`, text, images, quote });
    void this.postState();
  }

  /** Gives a message back to the input box (with its images and quote), e.g. when it could not be queued. */
  private restoreDraft(text: string, images: SendImage[], quote?: QuoteRef): void {
    this.post({ type: 'restoreDraft', text, images, quote });
  }

  removeQueued(id: string): void {
    const i = this.queue.findIndex((q) => q.id === id);
    if (i < 0) return;
    this.queue.splice(i, 1);
    if (!this.queue.length) this.queuePaused = false;
    void this.postState();
  }

  /** Takes a queued message out of the queue and back into the input box, images included. */
  editQueued(id: string): void {
    const q = this.queue.find((x) => x.id === id);
    if (!q) return;
    this.removeQueued(id);
    this.restoreDraft(q.text, q.images, q.quote);
  }

  /** Queued messages belong to the conversation on screen: they go when another one is loaded. */
  private clearQueue(): void {
    if (!this.queue.length && !this.queuePaused) return;
    this.queue.length = 0;
    this.queuePaused = false;
    void this.postState();
  }

  /** Continues with the queued messages after a Stop or an error. */
  resumeQueue(): void {
    this.queuePaused = false;
    void this.postState();
    this.scheduleQueue();
  }

  private pauseQueue(reason: string): void {
    if (!this.queue.length || this.queuePaused) return;
    this.queuePaused = true;
    this.log.appendLine(`[queue] paused: ${reason}`);
    void this.postState();
  }

  /** Runs the next queued message once the agent is idle (outside the current call chain). */
  private scheduleQueue(): void {
    if (this.queueTimer) return;
    this.queueTimer = setTimeout(() => {
      this.queueTimer = undefined;
      if (this.working || this.queuePaused || !this.queue.length) return;
      // Messages that cannot run now stay in the queue, which pauses (Resume shows) instead of
      // dropping them one by one.
      const next = this.queue[0];
      const blocked = this.historyLocked
        ? 'the chat history is locked'
        : !this.trusted() && !this.restrictedSession
          ? 'the folder is not trusted'
          : !parseSlashCommand(next.text) && !this.currentProfile().model
            ? 'no model is selected'
            : undefined;
      if (blocked) {
        this.pauseQueue(blocked);
        return;
      }
      this.queue.shift();
      void this.postState();
      void this.send(next.text, next.images, next.quote, true).catch((e) => this.log.appendLine(`[queue] ${errorMessage(e)}`));
    }, 0);
  }

  /** Runs one turn. `display` is what the chat shows; `prompt` is what the model receives. */
  private async startTurn(display: string, prompt: string, images: SendImage[], quote?: QuoteRef): Promise<void> {
    if (this.prepareCancelled) {
      // Stop was pressed while a slash command prepared this turn.
      this.prepareCancelled = false;
      this.addNotice('info', 'Stopped.');
      return;
    }
    const profile = this.currentProfile();
    if (!profile.model) {
      this.addNotice('error', 'No model selected. Pick one from the model list (click ↻ to load the models from the server), or run the setup wizard.');
      return;
    }
    await this.exclusive(async (signal) => {
      try {
        await this.runTurn(display, prompt, images, profile, signal, quote);
      } catch (e) {
        if (signal.aborted || e instanceof CancelledError) {
          this.addNotice('info', this.queue.length ? 'Stopped. The queued messages wait until you resume them.' : 'Stopped.');
          this.pauseQueue('stopped by the user');
        } else {
          const msg = friendlyError(e, profile);
          this.log.appendLine(`[error] ${msg}`);
          this.addNotice('error', msg);
          // Do not feed the queue into a server that just failed.
          this.pauseQueue('the request failed');
        }
      } finally {
        this.completeDanglingToolCalls();
      }
    });
  }

  cancel(): void {
    if (this.working) this.pauseQueue('stopped by the user');
    if (this.preparing) this.prepareCancelled = true;
    this.abort?.abort();
    for (const resolve of [...this.approvals.values()]) resolve({ approved: false });
  }

  /** `keepQueue`: a queued "/new" keeps the messages queued after it (they are meant for the new chat). */
  async newTask(opts: { keepQueue?: boolean } = {}): Promise<void> {
    // Otherwise queued messages belong to the conversation being closed.
    if (!opts.keepQueue) this.clearQueue();
    if (this.busy) this.cancel();
    // The last run (and its saving to the history and the auto-save file) finishes first.
    await this.running?.catch(() => undefined);
    await this.flushHistory();
    this.resetSession();
    this.persist();
    this.post({ type: 'items/reset', items: [] });
    this.postUsage();
    await this.postHistory();
  }

  /** Clears everything that belongs to the current chat (it is already in the history). */
  private resetSession(): void {
    this.history = [];
    this.summary = undefined;
    this.originalTask = undefined;
    this.lastUsage = undefined;
    this.compactions = 0;
    this.items = [];
    this.itemIndex.clear();
    this.fullTexts.clear();
    this.pendingAppends.clear();
    this.pausedLoopGuard = undefined;
    this.resumeLoopGuard = undefined;
    this.sessionStarted = undefined;
    this.autoSavePath = undefined; // the next session is auto-saved to a new file
    this.autoSaveWarned = false;
    this.outputs = new OutputStore();
    this.archive = new ConversationArchive();
    this.notes = undefined; // the notes file stays: the next task starts by reading it
    this.plan = undefined;
    this.notesNudged = false;
    this.taskId = undefined;
    this.historyBase = undefined;
    this.title = undefined;
    this.historyDirty = false;
    this.historyDeleted = false;
    this.chatUsage = {};
  }

  /** Title for the history and saved files: what the user typed first. */
  private chatTitleText(): string {
    return this.title ?? chatTitle(this.items, this.originalTask);
  }

  async compactNow(focus?: string): Promise<void> {
    if (this.busy) {
      void vscode.window.showInformationMessage('Wait until the agent finishes (or stop it) before compacting.');
      return;
    }
    if (!this.history.length) {
      this.addNotice('info', 'There is nothing to compact yet.');
      return;
    }
    const profile = this.currentProfile();
    if (!profile.model) {
      this.addNotice('error', 'Select a model first: it is used to write the summary.');
      return;
    }
    await this.exclusive(async (signal) => {
      try {
        const client = await this.client(profile);
        this.contextInfo = this.computeContextInfo();
        const changed = await this.compact('manual', client, profile, signal, false, true, focus);
        if (!changed) this.addNotice('info', 'The conversation is already as compact as it can get.');
      } catch (e) {
        if (signal.aborted) this.addNotice('info', 'Compaction stopped.');
        else this.addNotice('error', `Compaction failed: ${friendlyError(e, profile)}`);
      }
    });
  }

  resolveApproval(id: string, approved: boolean, feedback?: string): void {
    this.approvals.get(id)?.({ approved, feedback: feedback?.trim() || undefined });
  }

  private async exclusive(fn: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    this.setBusy(true);
    this.running = (async () => {
      try {
        await fn(abort.signal);
      } finally {
        this.abort = undefined;
        // The view stays busy until the chat is saved, so New task or opening another chat cannot
        // start while the saves are still running.
        try {
          this.persist();
          this.postUsage();
          // History first: it may turn this chat into a separate copy with its own auto-save file.
          await this.queueHistorySave();
          if (await this.autoSave()) await this.queueHistorySave();
        } finally {
          this.setBusy(false);
          this.scheduleQueue(); // the next queued message, if any
        }
      }
    })();
    await this.running;
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    void this.postState();
    if (!busy && this.pendingModel) void this.selectModel(this.pendingModel);
  }

  // ------------------------------------------------------------------------------------------
  // The agent loop

  private async runTurn(
    display: string,
    prompt: string,
    images: SendImage[],
    startProfile: ProviderProfile,
    signal: AbortSignal,
    quote?: QuoteRef,
  ): Promise<void> {
    // The mode is fixed for the whole turn, even if the user flips the switch meanwhile.
    const mode = this.mode;
    let profile = startProfile;
    let model = profile.model!;
    let client = await this.client(profile);
    const fallback = mode === 'act' ? this.fallbackProfile() : undefined;
    const tracker = new MistakeTracker(this.profiles.modelSetup().fallbackAfter);
    // Successful calls repeated with the same results (a loop the mistake tracker does not see). After a loop
    // pause, Continue keeps the guard: one more repeat pauses again right away.
    const loops = this.resumeLoopGuard ?? new LoopGuard();
    this.resumeLoopGuard = undefined;
    this.pausedLoopGuard = undefined;
    let compactionsSeen = this.compactions;
    let onFallback = false;
    const text = prompt || (images.length ? 'Look at the attached image(s).' : '');
    if (!this.originalTask) this.originalTask = text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
    if (!this.title) this.title = chatTitle([], display || text);
    if (!this.sessionStarted) this.sessionStarted = Date.now();
    // Something new to keep: the chat is saved to the history when this turn ends.
    this.historyDirty = true;
    this.historyDeleted = false;
    // A new task starts with the session notes of earlier work, so the model can pick up where it left off.
    let modelText = text;
    if (!this.history.length && mode !== 'chat' && !this.notes) {
      const fileNotes = await this.readNotesFile();
      if (fileNotes) {
        this.notes = fileNotes;
        modelText = `[Session notes from earlier work, loaded from ${this.notesLabel()}. They may be outdated; ignore them if they are unrelated to this request.]\n${fileNotes}\n\n---\n\n${text}`;
        this.addNotice('info', `Loaded the session notes from ${this.notesLabel()} (from earlier work). Type /notes to view or edit them.`);
      }
    }
    // Background processes: those that ended since the model last heard, and (in a new task) those still running.
    if (mode !== 'chat') {
      const processNotes = [...this.processes.takeEndNotes(), ...(!this.history.length ? [this.processes.runningNote()] : [])].filter(Boolean);
      if (processNotes.length) modelText = `${processNotes.join('\n')}\n\n${modelText}`;
    }
    this.pushUserMessage(modelText, images.map((i) => ({ name: i.name, dataUrl: i.dataUrl })));
    this.addItem<UiUser>({
      type: 'user',
      text: display,
      images: images.length ? images.map((i) => ({ name: i.name, thumb: i.thumb })) : undefined,
      ...(quote ? { quote } : {}),
    });
    if (images.length && this.modelInfo(profile)?.vision === false) {
      this.addNotice('warning', 'LM Studio reports that the selected model does not support images. Load a vision model (e.g. Qwen2.5-VL, Gemma 3) to use them.');
    }

    // LM Studio can reload a model with a different context length at any time: re-check before each turn.
    if (profile.kind === 'lmstudio') {
      await this.ensureModels(profile, true);
      void this.postState();
    }
    this.contextInfo = this.computeContextInfo(profile);
    if (this.contextInfo.source === 'remembered') {
      this.log.appendLine(`[context] LM Studio reports ${model} as not loaded; using ${this.contextInfo.contextWindow}, the context length it was last loaded with.`);
    }
    // Rules and skills may have been edited since the last turn.
    await this.reloadProjectContext();
    this.postUsage();

    let steps = 0;
    let overflowRetries = 0;
    let warnedFull = false;
    for (;;) {
      if (signal.aborted) throw new CancelledError();
      const settings = getSettings();
      const tools = this.tools(mode);
      if (profile.kind === 'lmstudio' && steps > 0 && !this.modelInfo(profile)?.loaded) {
        await this.ensureModels(profile, true); // the first request may have just loaded the model
      }
      this.contextInfo = this.computeContextInfo(profile);

      if (settings.compactionEnabled) warnedFull = await this.autoCompact(client, profile, signal, settings, warnedFull);

      const system = this.systemPrompt(settings, mode);
      const fixed = estimateTextTokens(system) + MESSAGE_OVERHEAD + estimateToolsTokens(tools);
      const rawEstimate = fixed + estimateMessagesTokens(this.history);
      const historyLength = this.history.length;
      const messages: ChatMessage[] = [{ role: 'system', content: system }, ...this.history];

      let reply = this.addItem<UiAssistant>({ type: 'assistant', text: '', reasoning: '', streaming: true });
      // Next to the cursor: what the model writes now, and how fast (counted from its first token). Sent when
      // that changes, at most twice a second.
      let meter = new SpeedMeter();
      let shown: Pick<UiAssistant, 'writing' | 'speed'> = {};
      let shownAt = 0;
      const counted = (writing: NonNullable<UiAssistant['writing']>, delta: string) => {
        meter.add(delta);
        const now = Date.now();
        if (writing === shown.writing && now - shownAt < 500) return;
        const perSecond = meter.perSecond();
        const speed = perSecond === undefined ? undefined : Math.round(perSecond * 10) / 10;
        if (writing === shown.writing && speed === shown.speed) return;
        shown = { writing, speed };
        shownAt = now;
        this.updateItem(reply.id, { writing, speed });
      };
      // After a retry the reply starts over below the notice about it, so the chat reads in order.
      const freshReply = () => {
        this.removeItem(reply.id);
        reply = this.addItem<UiAssistant>({ type: 'assistant', text: '', reasoning: '', streaming: true });
        meter = new SpeedMeter();
        shown = {};
      };
      const waitText = (ms: number) => (ms >= 1000 ? ` in ${Math.round(ms / 1000)}s` : '');
      let loggedWait = 0;
      let result: ChatResult;
      try {
        result = await client.chat({
          model,
          messages,
          tools,
          maxTokens: settings.maxOutputTokens || undefined,
          temperature: settings.temperature,
          signal,
          onText: (d) => {
            this.appendItem(reply.id, 'text', d);
            counted('answer', d);
          },
          onReasoning: (d) => {
            this.appendItem(reply.id, 'reasoning', d);
            counted('thinking', d);
          },
          onToolCallDelta: (d) => counted('tool', d),
          onRetry: (info) => {
            this.logRetry(`request to ${profile.name}`, info);
            this.addNotice('info', `${profile.name} did not answer (${info.error}). Asking again${waitText(info.delayMs)} (try ${info.attempt + 1} of ${info.attempts})…`);
            freshReply();
          },
          onRestart: (info) => {
            this.logRetry(`reply from ${profile.name} broke off`, info);
            this.addNotice(
              'info',
              `The reply from ${profile.name} broke off (${info.error}), so what arrived of it is dropped. Asking again${waitText(info.delayMs)} (try ${info.attempt + 1} of ${info.attempts})…`,
            );
            freshReply();
          },
          // Shown in the empty reply: the request may wait behind others, or the server reads a long prompt.
          onWaiting: (ms) => {
            this.updateItem(reply.id, { waiting: Math.round(ms / 1000) });
            const minutes = Math.floor(ms / 60_000);
            if (minutes >= 1 && minutes > loggedWait && (minutes === 1 || minutes % 5 === 0)) {
              loggedWait = minutes;
              this.log.appendLine(`[network] ${profile.name}: no reply yet after ${minutes} min (the server may be busy with other requests or reading a long prompt).`);
            }
          },
        });
      } catch (e) {
        if (signal.aborted) {
          this.keepPartialReply(reply.id, client.sendsReasoning);
          throw new CancelledError();
        }
        this.removeItem(reply.id);
        if (settings.compactionEnabled && isContextOverflowError(e) && overflowRetries < 2) {
          overflowRetries++;
          await this.learnContextLimit(e, profile, true);
          await this.compact('overflow', client, profile, signal, true);
          continue;
        }
        if (tools && isToolsUnsupportedError(e)) {
          throw new Error(
            `${friendlyError(e, profile)}\n\nThis server or model does not accept tools. Switch the mode selector under the input to "Chat" to use it without tools.`,
          );
        }
        throw e;
      }
      overflowRetries = 0;

      // Separate reasoning from the answer and recover tool calls the model wrote as text.
      const split = splitReasoning(result.content);
      let content = split.content;
      const reasoning = [result.reasoning.trim(), split.reasoning].filter(Boolean).join('\n\n');
      let toolCalls: ToolCall[] = tools ? result.toolCalls : [];
      if (tools && !toolCalls.length && content.includes('<tool_call>')) {
        const parsed = parseTextToolCalls(content);
        if (parsed.calls.length) {
          toolCalls = parsed.calls;
          content = parsed.rest;
        }
      }
      if (content || reasoning) this.updateItem(reply.id, { text: content, reasoning, streaming: false, waiting: undefined, writing: undefined, speed: undefined });
      else this.removeItem(reply.id);

      // Reasoning stays in the history only for servers that require it back (DeepSeek, Z.ai); it costs context.
      const kept = client.sendsReasoning && reasoning ? reasoning : undefined;
      this.history.push(
        toolCalls.length
          ? { role: 'assistant', content, tool_calls: toolCalls, reasoning: kept }
          : { role: 'assistant', content, reasoning: kept },
      );

      this.recordUsage(profile, model, result, rawEstimate);
      if (result.usage) {
        this.calibration.observe(rawEstimate, result.usage.promptTokens);
        this.lastUsage = { promptTokens: result.usage.promptTokens, historyLength, fixedEstimate: fixed };
        this.log.appendLine(
          `[usage] prompt=${result.usage.promptTokens} completion=${result.usage.completionTokens} estimate=${rawEstimate} ` +
            `ratio=${this.calibration.ratio.toFixed(2)} window=${this.contextInfo.contextWindow} (${this.contextInfo.source})`,
        );
      }
      this.postUsage();

      if (!toolCalls.length) {
        if (result.finishReason === 'length') {
          this.addNotice('warning', 'The reply was cut off at the output token limit. Raise "Max output tokens" or ask the model to continue.');
        } else if (!content && !reasoning) {
          this.addNotice('warning', 'The model returned an empty reply.');
        } else if (mode === 'plan' && content) {
          // The plan is pinned so it survives compaction while Act mode carries it out.
          this.plan = content.length > 6000 ? `${content.slice(0, 6000)}…` : content;
          this.addItem<UiNotice>({
            type: 'notice',
            level: 'info',
            text: 'When the plan looks right, switch to Act mode to carry it out.',
            action: { id: 'actOnPlan', label: 'Act on this plan' },
          });
        }
        break;
      }

      steps++;
      let stop = false;
      // After compaction the earlier results are gone from the context: repeating a call is legitimate again.
      if (this.compactions !== compactionsSeen) {
        compactionsSeen = this.compactions;
        loops.reset();
      }
      let loopPause: { name: string; times: number } | undefined;
      const loopWarnings: string[] = [];
      // Screenshots the tools took: they go to the model with the next request (images only fit in user messages).
      const stepImages: Array<{ name: string; dataUrl: string }> = [];
      for (const call of toolCalls) {
        if (signal.aborted || stop) {
          this.history.push({
            role: 'tool',
            tool_call_id: call.id,
            content: signal.aborted
              ? 'Not executed: the user stopped the task.'
              : 'Not executed: the user rejected a previous action in this step.',
          });
          continue;
        }
        let toolItemId: string | undefined;
        const outcome = await this.runToolCall(call, signal, settings, mode, (id) => (toolItemId = id), profile);
        if (outcome.images?.length && !outcome.rejected) stepImages.push(...outcome.images);
        // The same call with the same result as before: tell the model (and the user), and stop a loop.
        const loop = outcome.rejected ? undefined : loops.observe(call.function.name, call.function.arguments ?? '', comparableOutput(outcome.output));
        if (loop) {
          // The model already has this output (still above): a copy only feeds the loop, so it gets the note instead.
          outcome.output = `${outcome.output.split('\n', 1)[0]}\n[Same output as before, not repeated here.]\n\n${loop.note}`;
          if (toolItemId) this.appendToolNote(toolItemId, loop.note);
          if (loop.mistake && !loop.pause) {
            loopWarnings.push(
              `You have now made the same ${call.function.name} call ${loop.times} times and got the same result each time. Repeating it will not change the result. ` +
                'Do not call it again. Work with the results you already have, try a different approach, or explain to the user what you could not find.',
            );
          }
          this.log.appendLine(`[loop] ${model}: ${call.function.name} gave the same result ${loop.times} times within the last ${LOOP_WINDOW} tool calls`);
          if (loop.pause && !loopPause) loopPause = { name: call.function.name, times: loop.times };
        }
        this.history.push({ role: 'tool', tool_call_id: call.id, content: outcome.output });
        if (outcome.rejected && !outcome.feedback) stop = true;
        if (mode === 'act' && !onFallback) {
          const kind = tracker.observe({
            name: call.function.name,
            args: call.function.arguments,
            output: outcome.output,
            rejected: outcome.rejected,
            newProblems: outcome.newProblems,
            pathDamage: outcome.pathDamage,
            repeated: loop?.mistake,
          });
          if (kind) this.log.appendLine(`[mistakes] ${model}: ${kind}`);
        }
      }
      if (stepImages.length) {
        this.pushUserMessage(
          `[Automatic: the screenshot${stepImages.length === 1 ? '' : 's'} from the last step, not a message from the user] ${stepImages.map((i) => i.name).join('; ')}`,
          stepImages.map((i) => ({ name: i.name, dataUrl: i.dataUrl })),
        );
      }
      // Small models heed a separate message more than a note inside a tool result.
      if (loopWarnings.length && !loopPause) this.pushUserMessage(`[Automatic check, not a message from the user] ${loopWarnings.join(' ')}`);
      this.shortenOldToolItems();
      this.persist();
      this.postUsage();
      if (signal.aborted) throw new CancelledError();

      // Hand the rest of the task to the fallback model when the Act model keeps making mistakes.
      if (fallback && !onFallback && !stop && tracker.shouldFallBack) {
        onFallback = true;
        this.addNotice(
          'warning',
          `${model} kept making mistakes (${tracker.summary()}). Switching to the fallback model ${fallback.model} (${fallback.name}) to fix the problems and finish this task.`,
        );
        profile = fallback;
        model = fallback.model!;
        client = await this.client(fallback);
        await this.ensureModels(fallback);
        this.resetCalibration();
        this.contextInfo = this.computeContextInfo(fallback);
        this.history.push({ role: 'user', content: tracker.recoveryPrompt() });
        loops.reset();
        this.postUsage();
        continue;
      }
      if (stop) {
        this.addNotice('info', 'Action rejected. Tell the agent how to proceed.');
        break;
      }
      // A loop stops the task even when the step limit is off.
      if (loopPause) {
        this.pausedLoopGuard = loops;
        this.addItem<UiNotice>({
          type: 'notice',
          level: 'warning',
          text:
            `Paused: the agent seems to be going round in circles. It made the same ${loopPause.name} call ${loopPause.times} times ` +
            'and got the same result each time. The best way on is usually a message telling it what to do differently, ' +
            "or giving it what it keeps looking for. Continue lets it try again, but it pauses at the next repeat." +
            (mode === 'act' && !fallback ? ' A fallback model (⚙ → Models and setup) would take over in this situation.' : ''),
          action: { id: 'continueLoop', label: 'Continue' },
        });
        break;
      }
      // 0 = never pause. Read live, so a change in the Auto-approve panel applies to the running task.
      const maxSteps = getSettings().maxToolSteps;
      if (maxSteps > 0 && steps >= maxSteps) {
        this.addItem<UiNotice>({
          type: 'notice',
          level: 'warning',
          text: `Paused after ${steps} tool steps. You can change this limit, or turn it off, under Auto-approve.`,
          action: { id: 'continueSteps', label: 'Continue' },
          actions: [{ id: 'neverPause', label: 'Never pause' }],
        });
        break;
      }
      // Messages the user sent meanwhile go to the model with the next request (and may ask for a repeat).
      if (this.deliverQueuedBetweenSteps()) loops.reset();
    }
  }

  /**
   * Queued messages reach the model at the next break between tool steps instead of waiting for the whole
   * task, so the user can steer the agent or ask something while it works. A slash command (and whatever
   * was queued after it) still waits until the agent is done, since it prepares a turn of its own.
   */
  private deliverQueuedBetweenSteps(): boolean {
    if (this.queuePaused) return false;
    const taken: Array<{ id: string; text: string; images: SendImage[]; quote?: QuoteRef }> = [];
    while (this.queue.length && !parseSlashCommand(this.queue[0].text)) taken.push(this.queue.shift()!);
    if (!taken.length) return false;
    const texts = taken.map((q) => withQuote(q.quote, q.text || (q.images.length ? 'Look at the attached image(s).' : ''))).filter(Boolean);
    this.pushUserMessage(
      `[The user sent this while you were working. Take it into account (answer it if it is a question), then carry on with the task unless it says otherwise.]\n${texts.join('\n\n')}`,
      taken.flatMap((q) => q.images.map((i) => ({ name: i.name, dataUrl: i.dataUrl }))),
    );
    for (const q of taken) {
      this.addItem<UiUser>({
        type: 'user',
        text: q.text,
        images: q.images.length ? q.images.map((i) => ({ name: i.name, thumb: i.thumb })) : undefined,
        ...(q.quote ? { quote: q.quote } : {}),
      });
    }
    this.log.appendLine(`[queue] ${taken.length} queued message(s) sent to the model between tool steps.`);
    this.persist();
    void this.postState();
    return true;
  }

  private pushUserMessage(text: string, images: ImageAttachment[] = []): void {
    const last = this.history[this.history.length - 1];
    // Two user messages in a row break strict chat templates (e.g. after a failed request).
    if (last?.role === 'user') {
      last.content = `${last.content}\n\n${text}`;
      if (images.length) last.images = [...(last.images ?? []), ...images];
    } else {
      this.history.push(images.length ? { role: 'user', content: text, images } : { role: 'user', content: text });
    }
  }

  // ------------------------------------------------------------------------------------------
  // Slash commands

  private async runSlashCommand(cmd: { name: string; args: string }, raw: string, images: SendImage[]): Promise<void> {
    const s = getSettings();
    switch (cmd.name) {
      case 'help':
        this.addNotice('info', slashHelpText());
        return;
      case 'new':
        return this.newTask({ keepQueue: true });
      case 'compact':
        return this.compactNow(cmd.args || undefined);
      case 'settings':
        this.post({ type: 'openSettings' });
        return;
      case 'notes':
        return this.openNotesFile();
      case 'rules':
        await this.reloadProjectContext();
        this.addNotice('info', this.rulesSummary());
        await this.postState();
        return;
      case 'mode':
      case 'plan':
      case 'act': {
        const [first, ...rest] = cmd.args.split(/\s+/);
        const requested = cmd.name === 'mode' ? (first ?? '').toLowerCase() : cmd.name;
        const mode = requested === 'agent' ? 'act' : requested;
        if (mode !== 'plan' && mode !== 'act' && mode !== 'chat') {
          this.addNotice('error', 'Usage: /mode plan   /mode act   or   /mode chat');
          return;
        }
        await this.switchMode(mode);
        // "/plan add a login page" switches and sends the rest as a message.
        const message = (cmd.name === 'mode' ? rest.join(' ') : cmd.args).trim();
        if (message) await this.startTurn(raw, message, images);
        return;
      }
      case 'save': {
        const saved = getChatSaveSettings();
        const result = await this.saveChat(saved.folder || defaultSaveFolder(this.workspaceRoot()), cmd.args, saved.format);
        this.addNotice(result.ok ? 'info' : 'error', result.message);
        return;
      }
      case 'code-review':
      case 'explain':
      case 'fix': {
        let prompt: string | undefined;
        try {
          prompt =
            cmd.name === 'code-review'
              ? await this.codeReviewPrompt(cmd.args, s)
              : cmd.name === 'explain'
                ? await this.explainPromptFor(cmd.args)
                : await this.fixPromptFor(cmd.args, s);
        } catch (e) {
          this.addNotice('error', errorMessage(e));
          return;
        }
        if (prompt) await this.startTurn(raw, prompt, images);
        return;
      }
      default:
        this.addNotice('error', `Unknown command /${cmd.name}. Type /help to see the available commands.`);
    }
  }

  /** Characters of code/diff a command may put into one prompt for the current model. */
  private promptCharBudget(): number {
    return Math.round(clamp((this.contextInfo.contextWindow * 0.4 * 3.5) / Math.max(1, this.calibration.ratio), 4000, 150_000));
  }

  /**
   * The file or folder named after a command, and the words after it. Accepts a path relative to a workspace
   * folder (spaces need no quotes), an absolute path, an @-mention, or a name that occurs once in the workspace
   * ("src" for server/src). `matches` lists the places when a name occurs in several.
   */
  private async commandArgs(args: string): Promise<{ target?: { abs: string; rel: string; isFile: boolean }; rest: string; matches?: string[] }> {
    const text = args.trim();
    if (!text) return { rest: '' };
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const withRel = (t: FoundPath) => ({ ...t, rel: this.relPath(t.abs) });
    const lead = await splitLeadingPath(text, roots);
    if (lead.target) return { target: withRel(lead.target), rest: lead.rest };
    // Just a name: where is it in the workspace?
    const word = firstWord(text);
    const found = roots.length ? await findByName(roots, word, IGNORED_DIRS) : [];
    if (found.length === 1) {
      const t = await resolveExisting(found[0], []);
      if (t) return { target: withRel(t), rest: text.slice(word.length).trim() };
    }
    return { rest: text, matches: found.length > 1 ? found.map((f) => this.relPath(f)) : undefined };
  }

  /** Error for a name that occurs in several places. */
  private ambiguousPath(command: string, args: string, matches: string[]): Error {
    const name = cleanPath(firstWord(args));
    const list = matches.slice(0, 6).join(', ') + (matches.length > 6 ? ', …' : '');
    const example = /\s/.test(matches[0]) ? `"${matches[0]}"` : matches[0];
    return new Error(`"${name}" is in several places: ${list}. Type more of the path, for example /${command} ${example}.`);
  }

  /** "server, android, docs": the folders at the top of the workspace, for examples in messages. */
  private async topFolders(): Promise<string[]> {
    const root = this.workspaceRoot();
    if (!root) return [];
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED_DIRS.has(e.name)).map((e) => e.name).slice(0, 8);
    } catch {
      return [];
    }
  }

  private relPath(abs: string): string {
    const root = this.workspaceRoot();
    if (!root) return abs;
    const rel = path.relative(root, abs);
    return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? abs : rel.split(path.sep).join('/');
  }

  private async readClipped(abs: string): Promise<string> {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
    const text = doc ? doc.getText() : await fs.readFile(abs, 'utf8');
    const max = this.promptCharBudget();
    return text.length > max ? `${text.slice(0, max)}\n… [truncated: the file is longer than fits in the context window]` : text;
  }

  private async codeReviewPrompt(args: string, s: AgentSettings): Promise<string | undefined> {
    // Plan and Act mode can both read files.
    const agentMode = this.mode !== 'chat';
    // "/code-review server security": the folder, then what to pay attention to.
    const { target, rest, matches } = await this.commandArgs(args);
    if (matches) throw this.ambiguousPath('code-review', args, matches);
    if (target) {
      const focus = rest || undefined;
      if (agentMode) return codeReviewPrompt({ agentMode, target: target.rel, focus });
      if (!target.isFile) throw new Error('Reviewing a folder needs Plan or Act mode, so the model can read the files. Switch with /plan or /act.');
      return codeReviewPrompt({ agentMode, target: target.rel, targetContent: await this.readClipped(target.abs), focus });
    }
    const root = this.workspaceRoot();
    if (!root) throw new Error('Open a folder first, or use /code-review <file>.');
    let changes: Awaited<ReturnType<typeof gitChanges>>;
    try {
      changes = await gitChanges(root, this.promptCharBudget());
    } catch (e) {
      // Not a path, and no git either: say what was looked for, instead of only that git is missing.
      if (args.trim() && /not a git repository/i.test(errorMessage(e))) {
        const folders = await this.topFolders();
        throw new Error(
          `There is no file or folder "${cleanPath(args)}" in this workspace. Without one, /code-review reviews your uncommitted git changes, ` +
            'but this workspace is not a git repository. Type the path of a file or folder, relative to the workspace folder' +
            (folders.length ? ` (folders here: ${folders.join(', ')}).` : '.'),
        );
      }
      throw e;
    }
    if (!changes.diff && !changes.untracked.length) {
      this.addNotice('info', 'There are no uncommitted changes to review. Use /code-review <file or folder> to review existing code.');
      return undefined;
    }
    return codeReviewPrompt({
      agentMode,
      diff: changes.diff,
      diffTruncated: changes.truncated,
      untracked: changes.untracked,
      focus: args || undefined,
    });
  }

  private async explainPromptFor(args: string): Promise<string> {
    if (args) {
      const { target, matches } = await this.commandArgs(args);
      if (matches) throw this.ambiguousPath('explain', args, matches);
      if (!target) throw new Error(`Not found: ${args}`);
      if (!target.isFile) throw new Error('/explain needs a file, not a folder.');
      return explainPrompt({ file: target.rel, code: await this.readClipped(target.abs), language: languageFor(target.abs) });
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor) throw new Error('Select some code or open a file first, or use /explain <file>.');
    const doc = editor.document;
    const file = doc.uri.scheme === 'file' ? this.relPath(doc.uri.fsPath) : doc.uri.toString();
    const sel = editor.selection;
    if (!sel.isEmpty) {
      const endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
      return explainPrompt({ file, code: doc.getText(sel), language: doc.languageId, startLine: sel.start.line + 1, endLine });
    }
    const text = doc.getText();
    const max = this.promptCharBudget();
    return explainPrompt({ file, code: text.length > max ? `${text.slice(0, max)}\n… [truncated]` : text, language: doc.languageId });
  }

  private async fixPromptFor(args: string, s: AgentSettings): Promise<string | undefined> {
    let uri: vscode.Uri | undefined;
    if (args) {
      const { target, matches } = await this.commandArgs(args);
      if (matches) throw this.ambiguousPath('fix', args, matches);
      if (!target?.isFile) throw new Error(`File not found: ${args}`);
      uri = vscode.Uri.file(target.abs);
    } else {
      uri = vscode.window.activeTextEditor?.document.uri;
    }
    if (!uri) throw new Error('Open the file with problems first, or use /fix <file>.');
    const file = uri.scheme === 'file' ? this.relPath(uri.fsPath) : uri.toString();
    const problems: Problem[] = vscode.languages
      .getDiagnostics(uri)
      .filter((d) => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning)
      .slice(0, 60)
      .map((d) => ({
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        severity: d.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning',
        message: d.message,
        source: d.source,
        code: d.code === undefined ? undefined : String(typeof d.code === 'object' ? d.code.value : d.code),
      }));
    if (!problems.length) {
      this.addNotice('info', `VS Code reports no errors or warnings in ${file}. (Problems are usually only reported for files that are open.)`);
      return undefined;
    }
    return fixPrompt(file, problems, this.mode === 'act');
  }

  /** Switches Plan / Act / Chat (and with it, possibly the model). */
  async switchMode(mode: AgentMode): Promise<void> {
    // Apply to this window first, so an unwritable settings.json can never leave the view stuck.
    this.windowMode = mode;
    try {
      await updateUiSetting('mode', mode); // remembered for new windows (best effort)
    } catch (e) {
      this.log.appendLine(`[mode] "${mode}" applies to this window only: ${errorMessage(e)}`);
    }
    this.onSelectionChanged();
    const p = this.currentProfile();
    const text =
      mode === 'plan'
        ? 'Plan mode: the model explores the code read-only and proposes a plan.'
        : mode === 'act'
          ? 'Act mode: the model can edit files and run commands (with your approval).'
          : 'Chat mode: no tools are sent to the model.';
    this.addNotice('info', `${text}${p.model ? ` Model: ${p.model}.` : ''}`);
    await this.postState();
  }

  /** The "Act on this plan" button under a Plan-mode answer. */
  async noticeAction(itemId: string, action: string): Promise<void> {
    if (await this.priceNoticeAction(itemId, action)) return;
    if (action === 'approveNotes') {
      // The user reviewed the notes file: remember its fingerprint and use it from now on.
      const text = await this.readNotesFileRaw();
      if (!text) {
        this.updateItem(itemId, { action: undefined, text: 'The session notes file is empty or missing.' });
        return;
      }
      await this.approveNotes(text);
      this.notes = text;
      this.updateItem(itemId, { action: undefined, level: 'info', text: `The agent now uses the session notes file (${this.notesLabel()}).` });
      return;
    }
    if (action === 'continueSteps' || action === 'neverPause') {
      if (this.working) return;
      if (action === 'neverPause') await updateSetting('maxToolSteps', 0);
      this.updateItem(itemId, {
        action: undefined,
        actions: undefined,
        text: action === 'neverPause' ? 'The agent no longer pauses after a number of tool steps (Auto-approve).' : 'Continued.',
      });
      await this.startTurn('▶ Continue', '[The user let you continue.] Carry on with the task from where you stopped.', []);
      return;
    }
    if (action === 'continueLoop') {
      if (this.working) return;
      this.updateItem(itemId, { action: undefined });
      this.resumeLoopGuard = this.pausedLoopGuard;
      await this.startTurn(
        '▶ Continue',
        '[The user let you continue.] You were repeating the same tool calls and getting the same results. Do not repeat them: use the results you already have, try a different approach, or explain what is blocking you.',
        [],
      );
      return;
    }
    if (action === 'openTaskWorkspace') {
      if (this.taskId) await this.openHistoryWorkspace(this.taskId);
      return;
    }
    if (action !== 'actOnPlan' || this.busy) return;
    this.updateItem(itemId, { action: undefined, text: 'Switched to Act mode to carry out the plan.' });
    await this.switchMode('act');
    await this.startTurn(
      '▶ Act on the plan',
      '[The user switched to Act mode.] Carry out the plan you proposed, step by step. Verify your changes as you go, and finish with a short summary.',
      [],
    );
  }

  private keepPartialReply(id: string, keepReasoning: boolean): void {
    this.flushAppends();
    const item = this.itemIndex.get(id) as UiAssistant | undefined;
    const text = item ? splitReasoning(item.text).content : '';
    if (item && (text || item.reasoning)) {
      this.updateItem(id, { streaming: false, waiting: undefined, writing: undefined, speed: undefined });
      if (text) {
        this.history.push({
          role: 'assistant',
          content: `${text}\n\n[Reply interrupted by the user]`,
          reasoning: keepReasoning && item.reasoning ? item.reasoning : undefined,
        });
      }
    } else {
      this.removeItem(id);
    }
  }

  /** Every tool call must be followed by a result, or the next request is rejected. */
  private completeDanglingToolCalls(): void {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role === 'user') return;
      if (m.role !== 'assistant') continue;
      if (!m.tool_calls?.length) return;
      const answered = new Set(
        this.history
          .slice(i + 1)
          .filter((x): x is ToolMessage => x.role === 'tool')
          .map((x) => x.tool_call_id),
      );
      for (const tc of m.tool_calls) {
        if (!answered.has(tc.id)) this.history.push({ role: 'tool', tool_call_id: tc.id, content: 'Not executed: the task was stopped.' });
      }
      return;
    }
  }

  /** `onItem` gets the id of the tool card as soon as it is shown. */
  private async runToolCall(
    call: ToolCall,
    signal: AbortSignal,
    settings: AgentSettings,
    mode: AgentMode,
    onItem?: (id: string) => void,
    profile: ProviderProfile = this.currentProfile(),
  ): Promise<ToolResult> {
    const name = call.function.name;
    const raw = (call.function.arguments ?? '').trim();
    let args: Record<string, unknown> = {};
    let parseError: string | undefined;
    if (raw) {
      try {
        const v = JSON.parse(raw);
        if (v && typeof v === 'object' && !Array.isArray(v)) args = v;
        else parseError = 'the arguments must be a JSON object';
      } catch (e) {
        parseError = errorMessage(e);
      }
    }
    const item = this.addItem<UiTool>({
      type: 'tool',
      name,
      summary: summarizeToolArgs(name, args),
      args: prettyJson(raw),
      status: 'running',
      output: '',
    });
    onItem?.(item.id);
    if (parseError) {
      const output = `Error: the arguments for ${name} are not valid JSON (${parseError}). Call the tool again with a valid JSON object.`;
      this.updateItem(item.id, { status: 'error', output });
      return { output };
    }
    if (mode === 'plan' && !READ_ONLY_TOOLS.has(name)) {
      const output = `Error: ${name} is not available in Plan mode. Describe this step in your plan instead; the user switches to Act mode to carry it out.`;
      this.updateItem(item.id, { status: 'error', output });
      return { output };
    }
    const maxOutputChars = this.maxToolOutputChars(settings);
    if (AGENT_TOOLS.has(name)) {
      let output: string;
      try {
        output = await this.runAgentTool(name, args, maxOutputChars);
      } catch (e) {
        output = `Error: ${errorMessage(e)}`;
      }
      this.updateItem(item.id, { status: output.startsWith('Error:') ? 'error' : 'done', output: clipText(output, MAX_UI_OUTPUT) });
      return { output };
    }

    // Windows PATH guard: commands that change the persistent PATH always need approval, and the
    // user/system PATH is compared before and after the command.
    const command = (name === 'run_command' || name === 'start_process') && typeof args.command === 'string' ? args.command : undefined;
    const guardPath = command !== undefined && !!this.pathIO && settings.pathGuard !== 'off';
    const pathWarning = guardPath ? pathModifyingCommand(command!) : undefined;
    // git push and GitHub changes follow their own auto-approve choice (ask / auto-approve / block).
    // cmd.exe runs a git.bat from the current folder before the real git: never a "plain" push there.
    const remote =
      command !== undefined
        ? analyzeRemoteChange(command, { shellSearchesCurrentFolder: /^cmd(\.exe)?$/i.test(path.basename(resolveShell(settings.commandShell).file)) })
        : undefined;
    const push = remote?.change;
    if (push && settings.autoApproveGitPush === 'block') {
      const output =
        `Error: "${push}" is blocked by the user's settings (Auto-approve → Git push / GitHub: Block), so the command was not run. ` +
        'Do not publish the changes another way. Finish the rest of the task and tell the user what is ready to push.';
      this.updateItem(item.id, { status: 'rejected', output: `Blocked: ${push} is set to "Block" in Auto-approve. The command was not run.` });
      return { output };
    }
    // Destructive or outward-facing commands, and ones that use a file that usually holds secrets, always ask.
    const risky = command !== undefined ? riskyCommand(command) : undefined;
    const secretFile = command !== undefined ? secretFileIn(command) : undefined;
    const warnings = [
      pathWarning,
      push && settings.autoApproveGitPush === 'ask' ? `This command publishes changes (${push}).` : undefined,
      risky ? `This command ${risky}.` : undefined,
      secretFile ? `This command uses ${secretFile}, a file that usually holds passwords, keys or tokens; what it prints goes to the model.` : undefined,
    ].filter((w): w is string => !!w);
    // "Auto-approve" covers a command line that is only the push: anything run along with it follows the
    // normal command approval (otherwise `rm -rf src && git push` would slip through).
    const approvalExtras: Partial<ApprovalRequest> = warnings.length
      ? { force: true, warning: warnings.join(' ') }
      : push && settings.autoApproveGitPush === 'auto'
        ? remote!.only
          ? { autoApprove: true }
          : { warning: `This command runs other commands together with ${push}, so the Git push auto-approval does not cover it.` }
        : {};
    const pathBefore = guardPath ? await this.pathIO!.read().catch(() => undefined) : undefined;
    // Problems VS Code reports for an edited file, to spot edits that break the code.
    const editTarget =
      settings.checkProblemsAfterEdits && (name === 'write_file' || name === 'replace_in_file') && typeof args.path === 'string'
        ? this.resolveWorkspaceUri(args.path)
        : undefined;
    const problemsBefore = editTarget ? errorDiagnostics(editTarget) : [];

    // The chat's "Stop command" and "Continue while running" buttons (for start_process: while it starts).
    const control = name === 'run_command' || name === 'start_process' ? { stop: new AbortController(), keep: new AbortController() } : undefined;
    if (control) this.commandControls.set(item.id, control);
    try {
      const small = this.smallContext(settings);
      const outcome: ToolResult = await executeTool(name, args, {
        root: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        signal,
        maxOutputChars,
        autoOutlineChars: small ? Math.min(6000, maxOutputChars) : maxOutputChars,
        commandTimeoutSeconds: settings.commandTimeoutSeconds,
        commandShell: settings.commandShell,
        requestApproval: (req) =>
          this.requestApproval(
            item.id,
            { ...req, ...approvalExtras, force: req.force || approvalExtras.force, warning: [req.warning, approvalExtras.warning].filter(Boolean).join(' ') || undefined },
            signal,
          ),
        onOutput: (chunk) => this.appendItem(item.id, 'output', chunk),
        stopCommand: control?.stop.signal,
        keepRunning: control?.keep.signal,
        exitGraceMs: this.commandExitGraceMs,
        processes: this.processes,
        browserPath: settings.browserPath,
        adbPath: settings.adbPath,
        screenshots: this.screenshotPolicy(settings, profile),
      });
      // The chat shows everything; the model gets a short excerpt and an id to fetch the rest.
      const forUi = outcome.fullOutput ?? outcome.output;
      if (!outcome.rejected && OFFLOADABLE.has(name)) {
        const full = outcome.fullOutput ?? outcome.output;
        const limit = small ? Math.min(2400, maxOutputChars) : Math.floor(maxOutputChars * 0.8);
        if (full.length > limit) outcome.output = this.offload(name, args, full, small ? 1800 : Math.floor(maxOutputChars * 0.6));
      }
      // Notes for the model (and the chat) about side effects of the call, and background processes that
      // ended meanwhile (a crash, or the user's Stop).
      const notes: string[] = [...(outcome.note ? [outcome.note] : []), ...this.processes.takeEndNotes()];
      if (pathBefore && !outcome.rejected) {
        const note = await this.checkPathAfterCommand(pathBefore, settings);
        if (note) {
          notes.push(note.text);
          if (note.damage) outcome.pathDamage = note.damage;
        }
      }
      if (editTarget && !outcome.rejected) {
        const fresh = await newProblemsAfterEdit(editTarget, problemsBefore);
        if (fresh.length) {
          outcome.newProblems = fresh.length;
          notes.push(
            `VS Code now reports ${fresh.length} new error${fresh.length === 1 ? '' : 's'} in this file:\n${fresh
              .slice(0, 10)
              .map((d) => `- line ${d.range.start.line + 1}: ${d.message}`)
              .join('\n')}\nFix ${fresh.length === 1 ? 'it' : 'them'} before moving on.`,
          );
        }
      }
      const suffix = notes.map((n) => `\n\n${n}`).join('');
      outcome.output += suffix;
      this.flushAppends();
      this.updateItem(item.id, {
        status: outcome.rejected ? 'rejected' : 'done',
        output: clipText(forUi + suffix, MAX_UI_OUTPUT),
        ...(outcome.images?.length ? { images: outcome.images.map((i) => ({ name: i.name, thumb: i.thumb })) } : {}),
      });
      return outcome;
    } catch (e) {
      const msg = errorMessage(e);
      this.updateItem(item.id, { status: 'error', output: msg });
      return { output: `Error: ${msg}` };
    } finally {
      this.commandControls.delete(item.id);
    }
  }

  /**
   * Whether screenshots can go to the model: "auto" sends them only to a model known to accept images (LM Studio
   * says so), "always" to any, "never" to none. `cloud` names a provider outside this computer and network.
   */
  private screenshotPolicy(settings: AgentSettings, profile: ProviderProfile): { allowed: boolean; why: string; cloud?: string } {
    const vision = this.modelInfo(profile)?.vision;
    const model = profile.model ?? 'the model';
    return {
      allowed: settings.screenshots === 'always' || (settings.screenshots === 'auto' && vision === true),
      why:
        settings.screenshots === 'never'
          ? 'screenshots are turned off (the aiCodeBuddy.screenshots setting)'
          : vision === false
            ? `${model} does not accept images`
            : `it is not known whether ${model} accepts images (if it does, the user can set aiCodeBuddy.screenshots to "always")`,
      cloud: this.isLocalServer(profile) ? undefined : profile.name,
    };
  }

  /** Adds a note under a finished tool card's output (the model gets the same note with the result). */
  private appendToolNote(id: string, note: string): void {
    const item = this.itemIndex.get(id);
    if (!item || item.type !== 'tool') return;
    this.updateItem(id, { output: clipText(`${item.output}\n\n${note}`, MAX_UI_OUTPUT) });
  }

  /** The chat's buttons on a running command: stop it (the task goes on), or continue while it keeps running. */
  controlCommand(id: string, action: 'stop' | 'keep'): void {
    const control = this.commandControls.get(id);
    if (!control) return;
    (action === 'stop' ? control.stop : control.keep).abort();
  }

  /** Keeps a long output outside the context and returns the short version the model sees. */
  private offload(name: string, args: Record<string, unknown>, full: string, excerptChars: number): string {
    let status = '';
    let body = full;
    if (name === 'run_command') {
      // Keep the status line ("Exit code: 1") first and unnumbered; line numbers refer to the output itself.
      const nl = full.indexOf('\n');
      status = nl >= 0 ? full.slice(0, nl) : full;
      body = nl >= 0 ? full.slice(nl + 1) : '';
    }
    const id = this.outputs.add(`${name} ${summarizeToolArgs(name, args)}${status ? `, ${status}` : ''}`.trim(), body);
    // Program output: the first lines (the status), the last ones and error-like lines in between.
    const programOutput = name === 'run_command' || name === 'start_process' || name === 'read_process';
    const { excerpt, totalLines } = excerptOutput(body, excerptChars, programOutput ? 'errors' : 'head');
    return `${status ? `${status}\n` : ''}${excerpt}\n[Long output shortened: ${totalLines} lines saved as output #${id}. Use read_output with id ${id} (start_line/end_line or regex) to see more.]`;
  }

  // ------------------------------------------------------------------------------------------
  // Session notes file

  /** Notes live in a workspace file only in trusted folders (otherwise in memory). */
  private notesFilePath(s: AgentSettings = getSettings()): string | undefined {
    if (!s.sessionNotesFile || !this.trusted()) return undefined;
    if (path.isAbsolute(s.sessionNotesFile)) return s.sessionNotesFile;
    const root = this.workspaceRoot();
    return root ? path.join(root, this.notesRelativePath(s, root)) : undefined;
  }

  /**
   * The notes file setting, except that a project still using the default file from before version 1.0
   * (.local-agent/session-notes.md) keeps it until a file exists at the new default place.
   */
  private notesRelativePath(s: AgentSettings, root: string): string {
    if (s.sessionNotesFile !== DEFAULT_NOTES_FILE) return s.sessionNotesFile;
    if (!existsSync(path.join(root, DEFAULT_NOTES_FILE)) && existsSync(path.join(root, LEGACY_NOTES_FILE))) return LEGACY_NOTES_FILE;
    return DEFAULT_NOTES_FILE;
  }

  private notesLabel(): string {
    const s = getSettings();
    if (!s.sessionNotesFile) return 'memory';
    const root = this.workspaceRoot();
    return root && !path.isAbsolute(s.sessionNotesFile) ? this.notesRelativePath(s, root) : s.sessionNotesFile;
  }

  private async writeNotesFile(notes: string): Promise<void> {
    const file = this.notesFilePath();
    if (!file) return;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `${NOTES_HEADER}\n\n${notes}\n`, 'utf8');
      await this.approveNotes(notes);
    } catch (e) {
      this.log.appendLine(`[notes] could not write ${file}: ${errorMessage(e)}`);
    }
  }

  /**
   * Fingerprints of notes the agent wrote or the user approved, kept in VS Code's storage for this
   * workspace (not in the folder), so a notes file that came with a cloned repository is never used unasked.
   */
  private approvedNotes(): string[] {
    return this.context.workspaceState.get<string[]>(NOTES_FINGERPRINTS_KEY) ?? [];
  }

  private async approveNotes(text: string): Promise<void> {
    const hash = notesHash(text);
    const list = this.approvedNotes().filter((h) => h !== hash);
    await this.context.workspaceState.update(NOTES_FINGERPRINTS_KEY, [...list, hash].slice(-20));
  }

  /**
   * The notes file without its header comment. Returns the text only if the agent wrote it or the user
   * approved this exact content; otherwise asks once (a notice with a button) and returns undefined.
   */
  private async readNotesFile(): Promise<string | undefined> {
    const text = await this.readNotesFileRaw();
    if (!text) return undefined;
    if (this.approvedNotes().includes(notesHash(text))) return text;
    const hash = notesHash(text);
    if (this.notesPromptedHash !== hash) {
      this.notesPromptedHash = hash;
      this.addItem<UiNotice>({
        type: 'notice',
        level: 'warning',
        text: `The session notes file (${this.notesLabel()}) was changed outside the agent, or came with this folder, so the agent is not using it. Check it with /notes, then approve it to let the agent read it.`,
        action: { id: 'approveNotes', label: 'Use these notes' },
      });
    }
    return undefined;
  }

  private async readNotesFileRaw(): Promise<string | undefined> {
    const file = this.notesFilePath();
    if (!file) return undefined;
    try {
      const text = (await fs.readFile(file, 'utf8')).replace(/^\s*<!--[\s\S]*?-->\s*/, '').trim();
      return text ? clipText(text, 4000) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The notes from the most recent update_task_notes call still in the history. */
  private latestNotesInHistory(): string | undefined {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role !== 'assistant' || !m.tool_calls) continue;
      for (const tc of [...m.tool_calls].reverse()) {
        if (tc.function.name !== 'update_task_notes') continue;
        try {
          const notes = JSON.parse(tc.function.arguments).notes;
          return typeof notes === 'string' ? notes : undefined;
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }

  /**
   * After a compaction: put the session notes (re-read from the file) back in front of the model if they are
   * no longer visible, or remind it once to start keeping notes.
   */
  private notesAfterCompaction(summaryMade: boolean): void {
    if (this.mode === 'chat') return;
    let text: string | undefined;
    if (this.notes) {
      // A summary block already contains the pinned notes; otherwise re-add them if the context lost them
      // or the user edited the file.
      if (summaryMade || this.latestNotesInHistory()?.trim() === this.notes.trim()) return;
      text = `[Automatic: your session notes (${this.notesLabel()}), reloaded after the context was compacted.]\n${this.notes}`;
    } else if (!this.notesNudged) {
      this.notesNudged = true;
      text =
        '[Automatic: the context was compacted. Use update_task_notes to record the goal, the plan with the status of each step, and the files you changed, so they survive future compactions.]';
    }
    if (!text) return;
    const last = this.history[this.history.length - 1];
    if (last?.role === 'user') last.content = `${last.content}\n\n${text}`;
    else this.history.push({ role: 'user', content: text });
  }

  /** /notes: opens the session notes file (creating it if needed). */
  private async openNotesFile(): Promise<void> {
    const file = this.notesFilePath();
    if (!file) {
      this.addNotice('info', this.notes ? `Session notes (kept in memory):\n${this.notes}` : 'No session notes yet. Set "Session Notes File" to keep them in a file.');
      return;
    }
    try {
      await fs.access(file);
    } catch {
      await this.writeNotesFile(this.notes ?? '');
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  }

  /** read_output, recall and update_task_notes are answered from the agent's own stores. */
  private async runAgentTool(name: string, args: Record<string, unknown>, maxChars: number): Promise<string> {
    const int = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Math.floor(Number(v)) || undefined);
    switch (name) {
      case 'read_output': {
        const id = int(args.id);
        const stored = id !== undefined ? this.outputs.get(id) : undefined;
        if (!stored) {
          return `Error: there is no saved output #${String(args.id)}. It may have been dropped to save memory; run the tool again.`;
        }
        const body =
          typeof args.regex === 'string' && args.regex.trim()
            ? grepLines(stored.text, args.regex, maxChars)
            : sliceLines(stored.text, int(args.start_line), int(args.end_line), maxChars);
        return `Output #${stored.id} (${stored.label})\n${body}`;
      }
      case 'recall':
        return this.archive.search(typeof args.query === 'string' ? args.query : '', 4, maxChars);
      case 'load_skill': {
        const wanted = typeof args.name === 'string' ? args.name.trim().toLowerCase() : '';
        const skill = this.projectContext.skills.find((s) => s.name.toLowerCase() === wanted);
        if (!skill) {
          const names = this.projectContext.skills.map((s) => s.name).join(', ') || 'none';
          return `Error: there is no skill named "${String(args.name)}". Available skills: ${names}.`;
        }
        return readSkill(skill, typeof args.file === 'string' ? args.file : undefined, maxChars);
      }
      case 'update_task_notes': {
        const notes = typeof args.notes === 'string' ? args.notes.trim() : '';
        if (!notes) return 'Error: the "notes" argument is required.';
        this.notes = notes.length > 4000 ? `${notes.slice(0, 4000)}…` : notes;
        await this.writeNotesFile(this.notes);
        const words = notes.split(/\s+/).length;
        const where = this.notesFilePath() ? ` to ${this.notesLabel()}` : '';
        return words > 350
          ? `Notes saved${where} (${words} words). Keep them under 250 words to save context.`
          : `Notes saved${where} (${words} words).`;
      }
      default:
        return `Error: unknown tool ${name}.`;
    }
  }

  /** Compares the persistent PATH with the snapshot from before a command; restores it if it was damaged. */
  private async checkPathAfterCommand(before: PathSnapshot, s: AgentSettings): Promise<{ text: string; damage?: string } | undefined> {
    const after = await this.pathIO!.read().catch(() => undefined);
    if (!after) return undefined;
    const changes = analyzePathChange(before, after);
    if (!changes.length) return undefined;
    const lines: string[] = [];
    let damage: string | undefined;
    for (const c of changes) {
      const description = describePathChange(c);
      this.log.appendLine(`[path-guard] ${description}\n  before: ${c.before?.value ?? '(none)'}\n  after:  ${c.after?.value ?? '(none)'}`);
      if (!c.damaged) {
        lines.push(`[PATH guard] ${description}`);
        this.addNotice('info', `PATH guard: ${description}`);
        continue;
      }
      damage = description;
      let restored = false;
      if (s.pathGuard === 'restore' && c.before) {
        try {
          await this.pathIO!.restore(c.scope, c.before);
          restored = true;
        } catch (e) {
          this.log.appendLine(`[path-guard] restore failed: ${errorMessage(e)}`);
        }
      }
      const outcome = restored
        ? 'It was restored to its previous value.'
        : s.pathGuard === 'restore'
          ? 'Restoring it failed (the system PATH needs administrator rights); see the "AI Code Buddy" output for the previous value.'
          : 'It was not restored (the PATH guard is set to "warn").';
      lines.push(`[PATH guard] ${description} ${outcome} Do not modify the persistent PATH.`);
      this.addNotice('warning', `PATH guard: ${description} ${outcome}`, `Before:\n${c.before?.value ?? '(none)'}\n\nAfter the command:\n${c.after?.value ?? '(none)'}`);
    }
    return { text: lines.join('\n'), damage };
  }

  private resolveWorkspaceUri(p: string): vscode.Uri | undefined {
    const root = this.workspaceRoot();
    const cleaned = p.trim().replace(/^["'`]+|["'`]+$/g, '');
    if (!cleaned) return undefined;
    if (path.isAbsolute(cleaned)) return vscode.Uri.file(cleaned);
    return root ? vscode.Uri.file(path.resolve(root, cleaned)) : undefined;
  }

  private async requestApproval(itemId: string, req: ApprovalRequest, signal: AbortSignal): Promise<ApprovalResult> {
    const s = getSettings(); // read live so toggles in the UI apply immediately
    const auto =
      req.autoApprove ||
      (!req.outsideWorkspace && ((req.kind === 'read' && s.autoApproveReads) || (req.kind === 'write' && s.autoApproveWrites))) ||
      ((req.kind === 'command' || req.kind === 'app') && s.autoApproveCommands) ||
      (req.kind === 'web' && s.autoApproveWeb);
    // In an untrusted folder (restricted mode) edits, commands and web requests always ask.
    const restricted = !this.trusted() && req.kind !== 'read';
    if (auto && !req.force && !restricted) return { approved: true };
    if (signal.aborted) return { approved: false };

    let closeDiff: (() => Promise<void>) | undefined;
    if (req.diff && s.showDiffBeforeEdits) {
      try {
        closeDiff = await this.diff.show(req.diff.target, req.diff.original, req.diff.proposed, req.diff.title);
      } catch (e) {
        this.log.appendLine(`[diff] ${errorMessage(e)}`);
      }
    }
    this.updateItem(itemId, { status: 'approval', approvalKind: req.kind, approvalNote: req.note, approvalWarning: req.warning });
    if (!this.isViewVisible()) {
      void vscode.window.showInformationMessage(`AI Code Buddy needs your approval: ${req.note}`, 'Show').then((choice) => {
        if (choice) void vscode.commands.executeCommand('aiCodeBuddy.chatView.focus');
      });
    }

    const result = await new Promise<ApprovalResult>((resolve) => {
      const onAbort = () => {
        this.approvals.delete(itemId);
        resolve({ approved: false });
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.approvals.set(itemId, (r) => {
        signal.removeEventListener('abort', onAbort);
        this.approvals.delete(itemId);
        resolve(r);
      });
    });
    if (closeDiff) await closeDiff().catch(() => undefined);
    this.updateItem(itemId, { status: result.approved ? 'running' : 'rejected' });
    return result;
  }

  // ------------------------------------------------------------------------------------------
  // Compaction

  /** Compacts when the prompt reaches the threshold. Returns whether the "nothing left to compact" warning was shown. */
  private async autoCompact(
    client: ChatClient,
    profile: ProviderProfile,
    signal: AbortSignal,
    settingsIn: AgentSettings,
    warned: boolean,
  ): Promise<boolean> {
    // The mode is this window's own; the estimates must match what a turn would send.
    const s: AgentSettings = { ...settingsIn, mode: this.mode };
    const ctx = this.contextInfo.contextWindow;
    const hardLimit = ctx - this.outputReserve(ctx, s);
    const before = this.estimatePrompt(s);
    if (before < this.compactionTrigger(ctx, s)) return warned;
    const changed = await this.compact('auto', client, profile, signal, before >= hardLimit);
    if (changed && this.estimatePrompt(s) >= hardLimit) await this.compact('auto', client, profile, signal, true);
    if (!changed && !warned) {
      this.addNotice(
        'warning',
        'The context is nearly full but there is nothing left to compact: the latest message alone is too large. Start a new task or use a model with a larger context window.',
      );
      return true;
    }
    return warned;
  }

  /**
   * Shrinks the conversation in up to three tiers, cheapest first:
   *  1. Prune superseded file copies and old bulky tool output (no model call). Stop here if that is enough.
   *  2. Ask the model for a summary as the next turn of the *same* prompt, so the server reuses its prompt
   *     cache and only generates the summary.
   *  3. Otherwise summarize a transcript of the older messages in separate (chunked) requests.
   * Returns false if nothing could be compacted.
   */
  private async compact(
    reason: CompactReason,
    client: ChatClient,
    profile: ProviderProfile,
    signal: AbortSignal,
    aggressive: boolean,
    force = false,
    focus?: string,
  ): Promise<boolean> {
    // The mode is this window's own; the estimates and prompts must match what a turn would send.
    const s: AgentSettings = { ...getSettings(), mode: this.mode };
    const ctx = this.contextInfo.contextWindow;
    const model = profile.model!;
    const before = this.estimatePrompt(s);
    const estimate = (m: ChatMessage) => this.calibration.apply(estimateMessageTokens(m));
    const promptFor = (history: ChatMessage[]) => this.calibration.apply(this.fixedEstimate(s) + estimateMessagesTokens(history));
    const trigger = this.compactionTrigger(ctx, s);

    // Budget for verbatim recent messages: half of what is left after the system prompt, tools and summary.
    const base = this.calibration.apply(this.fixedEstimate(s)) + Math.max(this.calibration.apply(estimateTextTokens(this.summary)), Math.floor(ctx * 0.1));
    const room = Math.max(Math.floor(ctx * 0.1), trigger - base);
    const keepTokens = Math.max(Math.floor(ctx * 0.05), Math.floor(room * (aggressive ? 0.25 : 0.5)));
    const maxTailTokens = Math.max(keepTokens, Math.floor(room * 0.85));

    // The session notes file is the source of truth for the notes (the user may have edited it).
    const fileNotes = await this.readNotesFile();
    if (fileNotes) this.notes = fileNotes;

    // Tier 1: free pruning (plus observation masking for small context windows).
    const small = this.smallContext(s, ctx);
    const protectFrom = findCompactionBoundary(this.history, keepTokens, estimate);
    const pruned = pruneHistory(this.history, {
      protectFrom,
      // Recent results stay visible (hiding them made the model re-run commands to find out what it had found);
      // a manual /compact hides all but the last three.
      mask: small
        ? {
            keepRecent: 3,
            minChars: 400,
            protectFrom: force ? undefined : protectFrom,
            store: (tool, content) => this.outputs.add(`${tool} (hidden during compaction)`, content),
          }
        : undefined,
    });
    const pruneParts: string[] = [];
    if (pruned.maskedOutputs) pruneParts.push(`${pruned.maskedOutputs} older tool outputs hidden (still retrievable)`);
    if (pruned.supersededReads + pruned.supersededWrites) pruneParts.push(`${pruned.supersededReads + pruned.supersededWrites} outdated file copies removed`);
    if (pruned.trimmedOutputs) pruneParts.push(`${pruned.trimmedOutputs} old tool outputs trimmed`);
    if (pruned.droppedImages) pruneParts.push(`${pruned.droppedImages} old images removed`);
    if (pruned.changed && !force && promptFor(pruned.history) <= Math.floor(trigger * 0.7)) {
      this.history = pruned.history;
      this.notesAfterCompaction(false);
      this.lastUsage = undefined;
      this.compactions++;
      const after = this.estimatePrompt(s);
      this.addNotice('info', `Context compacted without a model call: ~${formatTokens(before)} → ~${formatTokens(after)} tokens · ${pruneParts.join(' · ')}`);
      this.log.appendLine(`[compact] ${reason} (tier 1, pruning only): ${before} -> ${after} tokens (window ${ctx})`);
      this.persist();
      this.postUsage();
      return true;
    }

    const label =
      reason === 'manual'
        ? 'requested manually'
        : reason === 'overflow'
          ? 'the server reported a context overflow'
          : `${Math.round((before / ctx) * 100)}% of the ${formatTokens(ctx)} context window used`;
    const notice = this.addItem<UiNotice>({ type: 'notice', level: 'info', text: `Compacting the conversation (${label})…` });

    let result: CompactionResult;
    let inContext: string | undefined;
    try {
      // Tier 2: summary written as a continuation of the cached prompt (not possible after an overflow).
      if (reason !== 'overflow') inContext = await this.summarizeInContext(client, profile, signal, s, focus);
      // Tier 3 runs inside compactConversation when no in-context summary is available.
      result = await compactConversation({
        history: pruned.history,
        precomputedSummary: inContext,
        focus,
        pinned: { notes: this.notes, plan: this.plan, archived: true },
        previousSummary: this.summary,
        originalTask: this.originalTask,
        contextWindow: ctx,
        aggressive,
        force,
        keepTokens,
        maxTailTokens,
        tokenRatio: this.calibration.ratio,
        signal,
        estimate,
        summarize: async (system, user, maxTokens) => {
          try {
            const r = await client.chat({
              model,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
              maxTokens,
              signal,
              onRetry: (info) => this.logRetry(`summary request to ${profile.name}`, info),
              onRestart: (info) => this.logRetry(`summary from ${profile.name} broke off`, info),
            });
            this.recordUsage(profile, model, r, estimateTextTokens(system) + estimateTextTokens(user));
            return splitReasoning(r.content).content;
          } catch (e) {
            if (!signal.aborted && isContextOverflowError(e)) await this.learnContextLimit(e, profile, false);
            throw e;
          }
        },
      });
    } catch (e) {
      this.removeItem(notice.id);
      throw e;
    }

    const changed = pruned.changed || result.summarizedMessages > 0 || result.trimmedMessages > 0 || result.history.length !== this.history.length;
    if (!changed) {
      this.removeItem(notice.id);
      return false;
    }

    // Archive the summarized messages in full (from the unpruned history) so recall can find them later.
    if (result.summarizedMessages > 0) this.archive.add(renderTranscript(this.history.slice(0, result.summarizedMessages), 4000));
    this.history = result.history;
    this.summary = result.summary;
    this.notesAfterCompaction(result.summarizedMessages > 0);
    this.lastUsage = undefined;
    this.compactions++;
    const after = this.estimatePrompt(s);
    const parts = [`Context compacted: ~${formatTokens(before)} → ~${formatTokens(after)} tokens`, ...pruneParts];
    if (result.summarizedMessages) {
      const how = inContext ? 'summary written in context (prompt cache reused)' : result.usedFallback ? 'basic summary' : 'summary written from a transcript';
      parts.push(`${result.summarizedMessages} older messages summarized (${how})`);
    }
    if (result.trimmedMessages) parts.push(`${result.trimmedMessages} long messages trimmed`);
    let text = parts.join(' · ');
    if (result.usedFallback) text += `\nThe model could not write a summary (${result.error}), so a basic summary was used.`;
    this.updateItem(notice.id, { level: result.usedFallback ? 'warning' : 'info', text, details: result.summarizedMessages ? this.summary : undefined });
    this.log.appendLine(
      `[compact] ${reason} (${inContext ? 'tier 2, in-context' : result.summarizedMessages ? 'tier 3, transcript' : 'trim only'}): ` +
        `${before} -> ${after} tokens (window ${ctx}); summarized=${result.summarizedMessages} trimmed=${result.trimmedMessages} ` +
        `pruned=${pruned.supersededReads + pruned.supersededWrites}/${pruned.trimmedOutputs}`,
    );
    this.persist();
    this.postUsage();
    return true;
  }

  /**
   * Tier 2: asks for the summary as the next turn of the exact prompt the server just processed (same system
   * prompt, tools and messages), so LM Studio / llama.cpp reuse their KV cache and OpenAI applies prompt
   * caching. Returns undefined when there is no room left in the window or the model did not comply.
   */
  private async summarizeInContext(
    client: ChatClient,
    profile: ProviderProfile,
    signal: AbortSignal,
    settingsIn: AgentSettings,
    focus?: string,
  ): Promise<string | undefined> {
    // The mode is this window's own, so the summary prompt matches what a turn would send.
    const s: AgentSettings = { ...settingsIn, mode: this.mode };
    const ctx = this.contextInfo.contextWindow;
    const words = summaryWordBudget(ctx);
    const instruction = IN_CONTEXT_SUMMARY_PROMPT.replace('{WORDS}', String(words)) + (focus ? `\n\nThe user asked the summary to focus on: ${focus}` : '');
    const room = ctx - this.estimatePrompt(s) - this.calibration.apply(estimateTextTokens(instruction)) - Math.floor(ctx * 0.05);
    const maxTokens = Math.min(room, Math.round(clamp(ctx * 0.2, 400, 4096)));
    if (maxTokens < 300) return undefined;

    const messages: ChatMessage[] = [{ role: 'system', content: this.systemPrompt(s) }, ...this.history];
    const last = messages[messages.length - 1];
    if (last.role === 'user') messages[messages.length - 1] = { role: 'user', content: `${last.content}\n\n${instruction}` };
    else messages.push({ role: 'user', content: instruction });
    try {
      const r = await client.chat({
        model: profile.model!,
        messages,
        tools: this.tools(s.mode),
        maxTokens,
        signal,
        onRetry: (info) => this.logRetry(`summary request to ${profile.name}`, info),
        onRestart: (info) => this.logRetry(`summary from ${profile.name} broke off`, info),
      });
      this.recordUsage(profile, profile.model!, r, this.estimatePrompt(s) + estimateTextTokens(instruction));
      const text = splitReasoning(r.content).content.trim();
      if (text.length < 80) {
        this.log.appendLine(`[compact] in-context summary unusable (${r.toolCalls.length ? 'model called a tool' : 'empty or too short'}); using the transcript method`);
        return undefined;
      }
      return text;
    } catch (e) {
      if (signal.aborted) throw e;
      if (isContextOverflowError(e)) await this.learnContextLimit(e, profile, false);
      this.log.appendLine(`[compact] in-context summary failed: ${errorMessage(e)}`);
      return undefined;
    }
  }

  /** Stores the real context limit from an overflow error so later requests budget against it. */
  private async learnContextLimit(err: unknown, profile: ProviderProfile, announce: boolean): Promise<void> {
    const limit = extractContextLimit(err);
    const current = this.contextInfo.contextWindow;
    if (limit && limit !== current && this.contextInfo.source !== 'override' && profile.model) {
      await this.profiles.setLearnedContext(profile.id, profile.model, limit);
      this.contextInfo = this.computeContextInfo();
      this.postUsage();
      // LM Studio can split a loaded model's context between requests it runs at the same time.
      const loaded = profile.kind === 'lmstudio' ? this.modelInfo(profile)?.loadedContext : undefined;
      const share = loaded && loaded > limit ? loaded / limit : 0;
      const parallel = share >= 1.9 && Math.abs(share - Math.round(share)) < 0.05 ? Math.round(share) : 0;
      const hint = parallel
        ? ` LM Studio seems to share the model's ${formatTokens(loaded!)} context between ${parallel} requests at a time (its parallel requests setting), so each gets ${formatTokens(limit)}. ` +
          'To give one conversation the whole context, lower that setting in LM Studio or load the model with a larger context.'
        : '';
      if (hint) this.log.appendLine(`[context] ${profile.name}: the loaded context ${loaded} looks split between ${parallel} parallel requests (${limit} each).`);
      if (announce) {
        this.addNotice(
          'warning',
          `The server reports a context limit of ${formatTokens(limit)} tokens (${formatTokens(current)} was assumed). Compacting and retrying…${hint}`,
        );
      }
    } else if (announce) {
      this.addNotice('warning', 'The server says the conversation no longer fits in the context window. Compacting and retrying…');
    }
  }

  // ------------------------------------------------------------------------------------------
  // Saving chats

  private workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /** Generated file name (without extension) for this session, e.g. chat-2026-12-18-1432-fix-the-parser. */
  private suggestedFileBase(): string {
    return suggestFileBase(
      this.chatTitleText(),
      new Date(this.sessionStarted ?? Date.now()),
      getChatSaveSettings().fileNameTemplate,
      vscode.workspace.name ?? '',
    );
  }

  /** The "Saving chats" step of the setup wizard: folder, file name pattern, format and auto-save. */
  async saveChatSetup(folderInput: string, templateInput: string, format: ChatFormat, autoSave: boolean): Promise<void> {
    try {
      const root = this.workspaceRoot();
      const folder = folderInput.trim() ? resolveFolder(folderInput, root) : defaultSaveFolder(root);
      const template = templateInput.trim() || DEFAULT_FILE_NAME_TEMPLATE;
      if (!/\{(date|time|title)\}/i.test(template)) {
        throw new Error('Include {date}, {time} or {title} in the file name pattern, or every chat would get the same name.');
      }
      // Checks the pattern makes a usable file name.
      normalizeFileName(`${suggestFileBase('Example task', new Date(), template, vscode.workspace.name ?? '')}${FORMAT_EXTENSIONS[format]}`, format);
      await rememberChatSaveSettings(this.folderSettingValue(folderInput), format, autoSave, template);
      this.autoSaveWarned = false;
      this.post({
        type: 'chatSetupResult',
        ok: true,
        message: autoSave ? `Chats are saved automatically to ${folder}.` : `Chats you save go to ${folder} by default.`,
      });
    } catch (e) {
      this.post({ type: 'chatSetupResult', ok: false, message: errorMessage(e) });
    }
  }

  /** The folder setting to store: empty when it is the default folder, so the default follows the workspace. */
  private folderSettingValue(input: string): string {
    const trimmed = input.trim();
    if (!trimmed) return '';
    const root = this.workspaceRoot();
    return samePath(resolveFolder(trimmed, root), defaultSaveFolder(root)) ? '' : trimmed;
  }

  async postSaveDefaults(): Promise<void> {
    const s = getChatSaveSettings();
    this.post({
      type: 'saveDefaults',
      folder: s.folder || defaultSaveFolder(this.workspaceRoot()),
      suggestedBase: this.suggestedFileBase(),
      format: s.format,
      hasItems: this.items.length > 0,
      autoSave: s.autoSave,
      autoSavePath: s.autoSave ? this.autoSavePath : undefined,
      fileNameTemplate: s.fileNameTemplate,
      workspaceName: vscode.workspace.name ?? '',
    });
  }

  async pickSaveFolder(current: string): Promise<void> {
    let defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
    try {
      defaultUri = vscode.Uri.file(resolveFolder(current, this.workspaceRoot()));
    } catch {
      // keep the workspace folder
    }
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri,
      openLabel: 'Save chats here',
      title: 'Folder for saved chats',
    });
    if (picked?.[0]) this.post({ type: 'saveFolderPicked', folder: picked[0].fsPath });
  }

  async saveChat(folderInput: string, fileNameInput: string, format: ChatFormat): Promise<{ ok: boolean; message: string; path?: string }> {
    const result = await this.trySaveChat(folderInput, fileNameInput, format);
    this.post({ type: 'saveResult', ...result });
    return result;
  }

  private async trySaveChat(folderInput: string, fileNameInput: string, format: ChatFormat): Promise<{ ok: boolean; message: string; path?: string }> {
    if (!this.items.length) return { ok: false, message: 'There is nothing to save yet.' };
    try {
      const folder = resolveFolder(folderInput, this.workspaceRoot());
      const fileName = normalizeFileName(fileNameInput.trim() || `${this.suggestedFileBase()}${FORMAT_EXTENSIONS[format]}`, format);
      const target = path.join(folder, fileName);
      if (!samePath(target, this.autoSavePath) && (await pathExists(target))) {
        const choice = await vscode.window.showWarningMessage(
          `"${fileName}" already exists in ${folder}. Replace it?`,
          { modal: true },
          'Replace',
        );
        if (choice !== 'Replace') return { ok: false, message: 'Not saved: a file with that name already exists.' };
      }
      await this.writeChat(target, format);
      await rememberChatSaveSettings(this.folderSettingValue(folderInput), format);
      if (getChatSaveSettings().autoSave && target !== this.autoSavePath) {
        this.autoSavePath = target; // later replies keep updating the file the user chose
        if (this.taskId) {
          this.historyDirty = true;
          void this.queueHistorySave();
        }
        this.persist();
      }
      this.log.appendLine(`[save] ${target}`);
      return { ok: true, message: `Saved to ${target}`, path: target };
    } catch (e) {
      return { ok: false, message: `Could not save the chat: ${errorMessage(e)}` };
    }
  }

  async setAutoSave(enabled: boolean, folderInput: string, format: ChatFormat): Promise<void> {
    try {
      await rememberChatSaveSettings(this.folderSettingValue(folderInput), format, enabled);
      this.autoSaveWarned = false;
      if (enabled && (await this.autoSave())) await this.queueHistorySave();
      await this.postSaveDefaults();
      const message = !enabled
        ? 'Auto-save is off.'
        : this.autoSavePath
          ? `Auto-save is on: ${this.autoSavePath}`
          : 'Auto-save is on. The chat is saved after the next reply.';
      this.post({ type: 'saveResult', ok: true, message, path: enabled ? this.autoSavePath : undefined });
    } catch (e) {
      this.post({ type: 'saveResult', ok: false, message: errorMessage(e) });
    }
  }

  /** Writes the session to its auto-save file (if auto-save is on). Never throws. Returns true when a new file was started. */
  private async autoSave(): Promise<boolean> {
    const s = getChatSaveSettings();
    if (!s.autoSave || !this.items.length) return false;
    try {
      const root = this.workspaceRoot();
      const folder = resolveFolder(s.folder || defaultSaveFolder(root), root);
      let target = this.autoSavePath;
      // Start a new file if the folder was changed in the settings; follow format changes.
      if (target && !samePath(path.dirname(target), folder)) target = undefined;
      if (target) target = path.join(folder, normalizeFileName(path.basename(target), s.format));
      if (!target) target = await uniquePath(folder, this.suggestedFileBase(), FORMAT_EXTENSIONS[s.format]);
      await this.writeChat(target, s.format);
      if (target !== this.autoSavePath) {
        this.autoSavePath = target;
        // The history copy remembers the file, so a reopened chat keeps writing to it.
        if (this.taskId) this.historyDirty = true;
        this.persist();
        this.log.appendLine(`[autosave] ${target}`);
        return true;
      }
    } catch (e) {
      this.log.appendLine(`[autosave] ${errorMessage(e)}`);
      if (!this.autoSaveWarned) {
        this.autoSaveWarned = true;
        this.addNotice('warning', `Auto-save failed: ${errorMessage(e)}`);
      }
    }
    return false;
  }

  private async writeChat(target: string, format: ChatFormat): Promise<void> {
    this.flushAppends();
    const p = this.profiles.active();
    const meta: ChatExportMeta = {
      title: this.chatTitleText(),
      savedAt: new Date(),
      profileName: p.name,
      providerKind: p.kind,
      baseUrl: p.baseUrl,
      model: p.model,
      contextWindow: this.contextInfo.contextWindow,
      contextDescription: this.contextInfo.description,
    };
    const content =
      format === 'json'
        ? renderChatJson(meta, this.fullItems(), { history: this.history, summary: this.summary, originalTask: this.originalTask })
        : renderChatMarkdown(meta, this.fullItems());
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }

  // ------------------------------------------------------------------------------------------
  // UI items

  private post(msg: ToWebview): void {
    this.flushAppends();
    this.poster(msg);
  }

  private addItem<T extends UiItem>(item: Omit<T, 'id'>): T {
    // The id starts with the creation time: the chat shows it (media/main.js, itemTime), also for older chats.
    const full = { ...item, id: `${Date.now().toString(36)}-${(this.idCounter++).toString(36)}` } as T;
    this.items.push(full);
    this.itemIndex.set(full.id, full);
    this.post({ type: 'item/add', item: full });
    return full;
  }

  private addNotice(level: UiNotice['level'], text: string, details?: string): void {
    this.addItem<UiNotice>({ type: 'notice', level, text, details });
  }

  private updateItem(id: string, patch: ItemPatch): void {
    const item = this.itemIndex.get(id);
    if (!item) return;
    // A tool card remembers when it finished, and when it was approved, for how long it took (without the wait).
    if (item.type === 'tool' && !item.ended && 'status' in patch && patch.status) {
      if (patch.status === 'running' && item.status === 'approval') patch = { ...patch, started: Date.now() };
      else if (patch.status !== 'running' && patch.status !== 'approval') patch = { ...patch, ended: Date.now() };
    }
    Object.assign(item, patch);
    this.post({ type: 'item/update', id, patch: patch as Record<string, unknown> });
  }

  /**
   * Keeps memory in check in very long chats: only the most recent tool cards keep their full output and
   * arguments; older ones are shortened to their first and last lines (here, in the chat view and in saved
   * chats). What the model sees is not affected: its context is managed separately.
   */
  private shortenOldToolItems(post = true): void {
    let recent = 0;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      if (item.type !== 'tool') continue;
      if (++recent <= FULL_TOOL_OUTPUTS || item.status === 'running' || item.status === 'approval' || this.fullTexts.has(item.id)) continue;
      const output = typeof item.output === 'string' ? item.output : '';
      const args = typeof item.args === 'string' ? item.args : '';
      if (output.length <= OLD_TOOL_TEXT_CHARS && args.length <= OLD_TOOL_TEXT_CHARS) continue;
      // The full text stays (compressed): saved chats, the history and "Show full output" use it.
      this.fullTexts.set(item.id, deflateSync(JSON.stringify({ output, args })));
      const patch = { output: shortenMiddle(output, OLD_TOOL_TEXT_CHARS), args: shortenMiddle(args, OLD_TOOL_TEXT_CHARS), shortened: true };
      if (post) this.updateItem(item.id, patch);
      else Object.assign(item, patch);
    }
  }

  /** An item with the full text of a shortened tool card, for saving (the item in memory stays short). */
  private fullItem(item: UiItem): UiItem {
    if (item.type !== 'tool') return item;
    const packed = this.fullTexts.get(item.id);
    if (!packed) return item;
    try {
      const full = JSON.parse(inflateSync(packed).toString('utf8')) as { output: string; args: string };
      const { shortened: _shortened, ...rest } = item;
      return { ...rest, output: full.output, args: full.args };
    } catch {
      return item;
    }
  }

  /** The chat's items with full texts (for saved chats and the history). */
  private fullItems(items: UiItem[] = this.items): UiItem[] {
    return this.fullTexts.size ? items.map((i) => this.fullItem(i)) : items;
  }

  /** Opens the full output of a shortened tool card in an editor tab. */
  async showFullOutput(id: string): Promise<void> {
    const item = this.itemIndex.get(id);
    if (!item || item.type !== 'tool') return;
    const full = this.fullItem(item) as UiTool;
    const content = `${full.name} ${full.summary}\n\nArguments:\n${full.args}\n\nOutput:\n${full.output}\n`;
    const doc = await vscode.workspace.openTextDocument({ content, language: 'plaintext' });
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  private removeItem(id: string): void {
    this.pendingAppends.delete(id);
    this.fullTexts.delete(id);
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) this.items.splice(i, 1);
    this.itemIndex.delete(id);
    this.post({ type: 'item/remove', id });
  }

  /** Streams text into an item; deltas are batched to keep the webview responsive. */
  private appendItem(id: string, field: AppendField, delta: string): void {
    const item = this.itemIndex.get(id) as unknown as Record<string, unknown> | undefined;
    if (!item || !delta) return;
    const current = typeof item[field] === 'string' ? (item[field] as string) : '';
    if (field === 'output' && current.length > MAX_UI_OUTPUT) return;
    item[field] = current + delta;
    const pending = this.pendingAppends.get(id) ?? {};
    pending[field] = (pending[field] ?? '') + delta;
    this.pendingAppends.set(id, pending);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushAppends(), 40);
  }

  private flushAppends(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (!this.pendingAppends.size) return;
    for (const [id, fields] of this.pendingAppends) {
      for (const field of ['reasoning', 'text', 'output'] as const) {
        const delta = fields[field];
        if (delta) this.poster({ type: 'item/append', id, field, delta });
      }
    }
    this.pendingAppends.clear();
  }

  // ------------------------------------------------------------------------------------------
  // Persistence (per workspace)

  private persist(): void {
    let value: PersistedTask | EncryptedTask = this.persistedData();
    if (this.encryptionOn) {
      const cipher = this.historyStore?.cipher;
      if (!cipher) {
        // Never write the chat in plain text while the history is encrypted; the stored (encrypted) chat stays.
        if (this.items.length && !this.persistWarned) {
          this.persistWarned = true;
          this.addNotice('warning', 'The chat history is encrypted and this window is locked, so this chat is not saved until you unlock it.');
        }
        return;
      }
      value = { version: 1, encrypted: cipher.encrypt(JSON.stringify(value), WORKSPACE_TASK_AAD) };
    }
    this.context.workspaceState.update(TASK_KEY, value).then(undefined, (e) => this.log.appendLine(`[persist] ${errorMessage(e)}`));
  }

  private persistedData(): PersistedTask {
    return {
      version: 1,
      taskId: this.taskId,
      historyBase: this.historyBase,
      title: this.title,
      historyDirty: this.historyDirty || undefined,
      historyDeleted: this.historyDeleted || undefined,
      history: this.history,
      summary: this.summary,
      originalTask: this.originalTask,
      lastUsage: this.lastUsage,
      calibration: this.calibration.toJSON(),
      compactions: this.compactions,
      items: this.fullItems(this.items.slice(-MAX_UI_ITEMS)).map(storableItem),
      sessionStarted: this.sessionStarted,
      autoSavePath: this.autoSavePath,
      notes: this.notes,
      plan: this.plan,
      outputs: this.outputs.toJSON(),
      archive: this.archive.toJSON(),
      costUsage: Object.keys(this.chatUsage).length ? this.chatUsage : undefined,
    };
  }

  private restore(): void {
    const data = this.context.workspaceState.get<PersistedTask | EncryptedTask>(TASK_KEY);
    if (!data) return;
    // Encrypted: opened once the history is unlocked (see initEncryption / unlockHistory).
    if ('encrypted' in data && isEnvelope(data.encrypted)) {
      this.lockedTask = data.encrypted;
      return;
    }
    this.applyPersisted(data as PersistedTask);
  }

  /** Loads a saved chat (this workspace's last chat, or one from the history) into the agent. */
  private applyPersisted(data: PersistedTask): boolean {
    if (!data || data.version !== 1 || !Array.isArray(data.history)) return false;
    this.taskId = isHistoryId(data.taskId) ? data.taskId : undefined;
    this.historyBase = typeof data.historyBase === 'number' ? data.historyBase : undefined;
    this.title = typeof data.title === 'string' && data.title ? data.title : undefined;
    this.historyDirty = data.historyDirty === true;
    this.historyDeleted = data.historyDeleted === true;
    this.history = data.history;
    this.summary = data.summary;
    this.originalTask = data.originalTask;
    this.lastUsage = data.lastUsage;
    this.compactions = data.compactions ?? 0;
    this.sessionStarted = data.sessionStarted;
    this.autoSavePath = data.autoSavePath;
    this.notes = data.notes;
    this.plan = data.plan;
    this.outputs = OutputStore.from(data.outputs);
    this.archive = ConversationArchive.from(data.archive);
    this.chatUsage = parseUsage(data.costUsage);
    if (data.calibration) {
      this.calibration.ratio = new TokenCalibration(data.calibration).ratio;
      this.calibration.samples = data.calibration.samples ?? 1;
    }
    this.items = (Array.isArray(data.items) ? data.items : []).map((item): UiItem => {
      if (item.type === 'assistant') return { ...item, streaming: false };
      if (item.type === 'tool' && (item.status === 'running' || item.status === 'approval')) {
        return { ...item, status: 'error', output: `${item.output ?? ''}\n(interrupted when VS Code closed)`.trim() };
      }
      return item;
    });
    this.itemIndex.clear();
    this.fullTexts.clear();
    for (const it of this.items) this.itemIndex.set(it.id, it);
    this.shortenOldToolItems(false); // the view gets the items afterwards
    this.completeDanglingToolCalls();
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Chat history

  /** The folder or workspace open in this window, as stored with each chat. */
  private currentWorkspace(): HistoryWorkspace | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const wf = vscode.workspace.workspaceFile;
    const file = wf && wf.scheme !== 'untitled' ? wf.toString() : undefined;
    if (!folders.length && !file) return undefined;
    return {
      name: vscode.workspace.name ?? (folders[0] ? path.basename(folders[0].uri.fsPath) : undefined),
      folders: folders.map((f) => f.uri.toString()),
      file,
      path: file && wf ? wf.fsPath : folders[0]?.uri.fsPath,
    };
  }

  /**
   * Before the chat on screen is replaced (New task, opening another chat): waits for pending saves and,
   * if the last save failed, tries once more. Warns when the chat still could not be saved.
   */
  private async flushHistory(): Promise<void> {
    await this.historyQueue;
    if (!this.historyDirty || this.historyLocked || !this.items.some((i) => i.type === 'user')) return;
    await this.queueHistorySave();
    if (this.historyDirty && getSettings().historyMaxEntries > 0 && this.historyStore) {
      void vscode.window.showWarningMessage(
        'The last chat could not be saved to the chat history (see Output > AI Code Buddy). Save it as a file with Save before closing it if you need it.',
      );
    }
  }

  /** Saves the chat to the history after the current history writes (never throws). */
  private queueHistorySave(): Promise<void> {
    this.historyQueue = this.historyQueue.then(() => this.saveToHistory()).catch((e) => this.log.appendLine(`[history] ${errorMessage(e)}`));
    return this.historyQueue;
  }

  private async saveToHistory(): Promise<void> {
    const store = this.historyStore;
    const max = getSettings().historyMaxEntries;
    // Only when the conversation changed: a reload, Compact or a deleted chat does not re-save it.
    // A locked window cannot save; the chat stays marked as changed and is saved after unlocking.
    if (!store || max <= 0 || !this.historyDirty || this.historyLocked || !this.items.some((i) => i.type === 'user')) return;
    try {
      await this.saveToHistoryUnlocked(store, max);
    } catch (e) {
      if (!(e instanceof HistoryLockedError)) throw e;
      const config = await store.encryptionConfig();
      if (config && store.cipher && config.keyId === store.cipher.keyId) {
        // This window's key is the current one: only this chat's file is unreadable (left with an older
        // key). Locking the window would not help; the chat is saved as a new entry instead.
        this.log.appendLine(`[history] chat ${this.taskId} cannot be read with the current key; saving it as a new chat.`);
        this.taskId = undefined;
        this.historyBase = undefined;
        await this.saveToHistoryUnlocked(store, max);
        return;
      }
      // Another window turned encryption on (or set it up again with a new key).
      store.cipher = undefined;
      this.encryptionOn = true;
      this.log.appendLine('[encryption] the history was encrypted in another window; unlock this window to keep saving.');
      await this.postState();
    }
  }

  private async saveToHistoryUnlocked(store: HistoryStore, max: number): Promise<void> {
    this.flushAppends();
    const profile = this.currentProfile();
    const previousBase = this.historyBase;
    const isNew = !this.taskId;
    if (!this.taskId) this.taskId = newHistoryId();
    const existing = isNew ? undefined : await store.meta(this.taskId);
    const updated = Math.max(Date.now(), (previousBase ?? 0) + 1);
    let meta: HistoryMeta = {
      version: 1,
      id: this.taskId,
      title: this.chatTitleText(),
      created: existing?.created ?? this.sessionStarted ?? updated,
      updated,
      // The chat stays filed under the workspace it was started in, even when continued elsewhere.
      workspace: existing?.workspace ?? this.currentWorkspace(),
      model: profile.model,
      profileName: profile.name,
      messages: this.items.filter((i) => i.type === 'user').length,
      // Counted against this window's mode, not the persisted setting (they differ while a mode override is active).
      tokens: this.estimatePrompt({ ...getSettings(), mode: this.mode }),
      costUsage: Object.keys(this.chatUsage).length ? this.chatUsage : undefined,
    };
    // The saved copy already counts as saved (historyBase and historyDirty are part of it); if the write
    // fails, both are put back so the chat is saved again later instead of being treated as saved.
    this.historyBase = updated;
    this.historyDirty = false;
    try {
      const result = await store.saveIfCurrent(meta, this.persistedData(), isNew ? undefined : previousBase);
      if (result === 'conflict') {
        // Another window saved this chat since this one loaded it: keep both, this one as a separate chat
        // with its own auto-save file (two windows writing one file would overwrite each other).
        this.log.appendLine(`[history] ${this.logName(meta)} was changed in another window; saving this window's version as a separate chat.`);
        this.taskId = newHistoryId();
        this.autoSavePath = undefined;
        this.autoSaveWarned = false;
        meta = { ...meta, id: this.taskId, created: updated, workspace: this.currentWorkspace() };
        await store.saveIfCurrent(meta, this.persistedData(), undefined);
      }
    } catch (e) {
      this.historyBase = previousBase;
      this.historyDirty = true;
      if (isNew) this.taskId = undefined;
      throw e;
    }
    this.persist(); // remembers the id and base for this workspace
    await store.prune(max, this.taskId);
    await this.postHistory();
  }

  /** Sends the history list to the view. */
  async postHistory(): Promise<void> {
    const max = getSettings().historyMaxEntries;
    const metas = this.historyStore && max > 0 && !this.historyLocked ? await this.historyStore.list() : [];
    const here = this.currentWorkspace();
    const exists = new Map<string, Promise<boolean>>();
    const canOpen = (w: HistoryWorkspace | undefined): Promise<boolean> => {
      const target = w && (w.file ?? w.folders[0]);
      if (!target) return Promise.resolve(false);
      if (!exists.has(target)) {
        const uri = vscode.Uri.parse(target);
        exists.set(target, uri.scheme === 'file' ? pathExists(uri.fsPath) : Promise.resolve(true));
      }
      return exists.get(target)!;
    };
    const entries: HistoryEntryView[] = await Promise.all(
      metas.map(async (m) => ({
        id: m.id,
        title: m.title,
        created: m.created,
        updated: m.updated,
        workspaceName: m.workspace?.name,
        workspacePath: m.workspace?.path,
        sameWorkspace: sameWorkspace(m.workspace, here),
        canOpenWorkspace: await canOpen(m.workspace),
        model: m.model,
        messages: m.messages,
        tokens: m.tokens,
        cost: this.costOf(parseUsage(m.costUsage)).text || undefined,
        current: m.id === this.taskId,
      })),
    );
    this.post({ type: 'history', entries, enabled: !!this.historyStore && max > 0, locked: this.historyLocked });
  }

  /** How a chat appears in the log: its title, or only its id when the history is encrypted. */
  private logName(meta: HistoryMeta): string {
    return this.encryptionOn ? `chat ${meta.id}` : `"${meta.title}"`;
  }

  /** Shows a chat from the history in this window, to read or continue. */
  async openHistoryTask(id: string): Promise<void> {
    if (!this.historyStore || !isHistoryId(id)) return;
    if (this.historyLocked) {
      void vscode.window.showInformationMessage('The chat history is encrypted and locked. Unlock it with your passphrase first.');
      return;
    }
    if (this.working) {
      void vscode.window.showInformationMessage('Stop the agent (or wait until it finishes) before opening another chat.');
      return;
    }
    // Messages queued for the chat on screen must not run in the one being opened.
    this.clearQueue();
    if (id === this.taskId) return;
    await this.flushHistory();
    const [meta, data] = await Promise.all([this.historyStore.meta(id), this.historyStore.load<PersistedTask>(id)]);
    if (!meta || !data) {
      void vscode.window.showWarningMessage('This chat could not be loaded. It may have been deleted in another window.');
      await this.postHistory();
      return;
    }
    this.resetSession();
    if (!this.applyPersisted(data)) {
      void vscode.window.showWarningMessage('This chat could not be loaded: the file is damaged.');
      this.persist();
      this.post({ type: 'items/reset', items: [] });
      return;
    }
    this.taskId = id;
    this.historyBase = meta.updated;
    this.historyDirty = false; // it is saved as it is
    this.historyDeleted = false;
    this.contextInfo = this.computeContextInfo();
    if (meta.workspace && !sameWorkspace(meta.workspace, this.currentWorkspace())) {
      const name = meta.workspace.name ?? meta.workspace.path ?? 'another folder';
      const root = this.workspaceRoot();
      this.addItem<UiNotice>({
        type: 'notice',
        level: 'info',
        text: `This chat belongs to "${name}". File paths and commands now refer to ${root ? `the folder open in this window (${root})` : 'no folder: none is open in this window'}.`,
        action: { id: 'openTaskWorkspace', label: `Open "${name}"` },
      });
    }
    this.persist();
    this.post({ type: 'items/reset', items: this.items });
    this.postUsage();
    await this.postState();
    await this.postHistory();
    this.log.appendLine(`[history] opened ${this.logName(meta)}`);
  }

  /** Opens the folder or workspace a chat ran in (in a new window if this one has a folder open) and resumes the chat there. */
  async openHistoryWorkspace(id: string): Promise<void> {
    if (!this.historyStore || !isHistoryId(id)) return;
    const meta = await this.historyStore.meta(id);
    const ws = meta?.workspace;
    const target = ws && (ws.file ?? ws.folders[0]);
    if (!meta || !ws || !target) {
      void vscode.window.showInformationMessage('This chat was not started in a folder, so there is no workspace to open.');
      return;
    }
    if (sameWorkspace(ws, this.currentWorkspace())) {
      await this.openHistoryTask(id);
      return;
    }
    const uri = vscode.Uri.parse(target);
    if (uri.scheme === 'file' && !(await pathExists(uri.fsPath))) {
      void vscode.window.showWarningMessage(`${ws.file ? 'The workspace file' : 'The folder'} ${uri.fsPath} no longer exists.`);
      return;
    }
    await this.historyStore.setPendingOpen({ id, target, at: Date.now() });
    const hasFolder = !!vscode.workspace.workspaceFolders?.length || !!vscode.workspace.workspaceFile;
    this.log.appendLine(`[history] opening ${this.encryptionOn ? 'the workspace' : uri.fsPath || target} for ${this.logName(meta)}`);
    await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: hasFolder });
  }

  /** Resumes a chat another window asked to open here (see openHistoryWorkspace). Also called when the window gets focus. */
  async checkPendingOpen(): Promise<void> {
    const store = this.historyStore;
    const here = this.currentWorkspace();
    // A locked window leaves the request for after unlocking (unlockWith checks again).
    if (!store || !here || this.historyLocked) return;
    const pending = await store.takePendingOpen((p) => (here.file ? sameUri(p.target, here.file) : !!here.folders[0] && sameUri(p.target, here.folders[0])));
    if (!pending) return;
    if (pending.id !== this.taskId) await this.openHistoryTask(pending.id);
    // Show the chat: this window may have started with another view in the sidebar.
    await Promise.resolve(vscode.commands.executeCommand('aiCodeBuddy.chatView.focus')).catch(() => undefined);
  }

  async deleteHistory(id: string): Promise<void> {
    if (!this.historyStore || !isHistoryId(id)) return;
    await this.historyQueue;
    await this.historyStore.remove(id);
    if (id === this.taskId) {
      // The chat stays on screen. It is not saved again unless the conversation continues, and then
      // as a new entry.
      this.taskId = undefined;
      this.historyBase = undefined;
      this.historyDirty = false;
      this.historyDeleted = true;
      this.persist();
    }
    await this.postHistory();
  }

  // ------------------------------------------------------------------------------------------
  // Chat history encryption (passphrase; see historyCrypto)

  /** The chat history store (with this window's key, if unlocked), for backups. */
  historyForBackup(): HistoryStore | undefined {
    return this.historyStore;
  }

  /** After a backup was imported: new connections and models, maybe an encrypted history, new chats. */
  async afterBackupImport(): Promise<void> {
    this.modelCache.clear();
    // Connections came in: the setup wizard is done (the backup also restored the model choices).
    const hasConnections = !this.profiles.onlyPlaceholder();
    if (hasConnections) await this.profiles.setOnboarded(true);
    this.post({ type: 'backupImported', hasConnections });
    await this.onProfilesChanged();
    await this.refreshEncryption();
    await this.postState();
    await this.postHistory();
  }

  /** The history is encrypted and this window cannot read it yet. */
  private get historyLocked(): boolean {
    return this.encryptionOn && !this.historyStore?.cipher;
  }

  private get secrets(): vscode.SecretStorage | undefined {
    return this.context.secrets;
  }

  /** At start-up: is the history encrypted, and does a remembered key unlock it? */
  private async initEncryption(): Promise<void> {
    const store = this.historyStore;
    if (!store) return;
    const config = await store.encryptionConfig();
    this.encryptionOn = !!config;
    if (!config) {
      if (this.lockedTask) this.log.appendLine('[encryption] this workspace has an encrypted chat but the history is no longer encrypted; it cannot be opened.');
      return;
    }
    const stored = await this.secrets?.get(HISTORY_KEY_SECRET);
    const cipher = cipherFromStoredKey(config, stored);
    this.keyRemembered = !!cipher;
    if (cipher) await this.unlockWith(cipher);
    else await this.postState();
  }

  /** Another window may have turned encryption on or off: follow it (called when the window gets focus). */
  async refreshEncryption(): Promise<void> {
    const store = this.historyStore;
    if (!store) return;
    const config = await store.encryptionConfig();
    const on = !!config;
    const keyOk = !!config && store.cipher?.keyId === config.keyId;
    if (on === this.encryptionOn && (!on || keyOk || !store.cipher)) return;
    this.encryptionOn = on;
    if (!on) {
      store.cipher = undefined;
      if (this.lockedTask) {
        // Turned off while this window was locked: its copy of the last chat used the old key. The chat
        // itself is in the history (decrypted there), so this window points to it.
        this.lockedTask = undefined;
        await this.context.workspaceState.update(TASK_KEY, undefined);
        this.addNotice('info', 'Chat history encryption was turned off in another window. Open your last chat from the History.');
      }
    } else if (!keyOk) {
      store.cipher = undefined;
      const cipher = cipherFromStoredKey(config!, await this.secrets?.get(HISTORY_KEY_SECRET));
      if (cipher) await this.unlockWith(cipher);
    }
    this.persist();
    await this.postState();
    await this.postHistory();
  }

  /** Uses an unlocked key: opens this workspace's encrypted chat and saves what waited for the key. */
  private async unlockWith(cipher: import('../historyCrypto').HistoryCipher): Promise<void> {
    const store = this.historyStore!;
    store.cipher = cipher;
    this.persistWarned = false;
    if (this.lockedTask) {
      const envelope = this.lockedTask;
      this.lockedTask = undefined;
      try {
        const data = JSON.parse(cipher.decrypt(envelope, WORKSPACE_TASK_AAD)) as PersistedTask;
        if (!this.items.some((i) => i.type === 'user')) {
          // At most notices so far (e.g. from the trust screen): the stored chat comes back, the notices after it.
          const notices = this.items;
          if (this.applyPersisted(data)) {
            for (const n of notices) {
              this.items.push(n);
              this.itemIndex.set(n.id, n);
            }
            this.contextInfo = this.computeContextInfo();
          }
        } else {
          // A chat was started in this window meanwhile: the stored one goes to the history, not lost.
          await this.archiveTask(data);
        }
      } catch (e) {
        this.log.appendLine(`[encryption] this workspace's chat could not be opened: ${errorMessage(e)}`);
      }
    }
    this.post({ type: 'items/reset', items: this.items });
    this.postUsage();
    if (this.items.length) this.persist(); // re-encrypted, or encrypted for the first time
    if (this.historyDirty) this.queueHistorySave();
    await this.postState();
    await this.postHistory();
    void this.checkPendingOpen().catch(() => undefined);
  }

  /** Keeps a saved chat that is not on screen: in the history, unless it is already there unchanged. */
  private async archiveTask(data: PersistedTask): Promise<void> {
    const store = this.historyStore;
    const items = Array.isArray(data.items) ? data.items : [];
    if (!store || !items.some((i) => i.type === 'user')) return;
    if (data.taskId && isHistoryId(data.taskId) && !data.historyDirty && (await store.meta(data.taskId).catch(() => undefined))) return;
    const id = newHistoryId();
    const now = Date.now();
    const meta: HistoryMeta = {
      version: 1,
      id,
      title: data.title ?? chatTitle(items, data.originalTask),
      created: data.sessionStarted ?? now,
      updated: now,
      workspace: this.currentWorkspace(),
      messages: items.filter((i) => i.type === 'user').length,
    };
    await store.saveIfCurrent(meta, { ...data, taskId: id, historyBase: now, historyDirty: undefined }, undefined);
    this.log.appendLine(`[history] kept this workspace's earlier chat in the history as ${this.logName(meta)}`);
  }

  /** Asks for a passphrase in VS Code's own input box (it never passes through the chat view). */
  private async askPassphrase(title: string, prompt: string, validate = false): Promise<string | undefined> {
    return vscode.window.showInputBox({
      title,
      prompt,
      password: true,
      ignoreFocusOut: true,
      validateInput: validate
        ? (v) => {
            try {
              checkPassphrase(v);
              return undefined;
            } catch (e) {
              return errorMessage(e);
            }
          }
        : undefined,
    });
  }

  /** Asks for a new passphrase twice. */
  private async askNewPassphrase(title: string): Promise<string | undefined> {
    const first = await this.askPassphrase(
      title,
      `Choose a passphrase (at least ${MIN_PASSPHRASE_LENGTH} characters; a few unrelated words work well). Without it the chats cannot be recovered.`,
      true,
    );
    if (first === undefined) return undefined;
    const second = await this.askPassphrase(title, 'Type the passphrase again.');
    if (second === undefined) return undefined;
    if (second !== first) {
      void vscode.window.showErrorMessage('The two passphrases do not match. Nothing was changed.');
      return undefined;
    }
    return first;
  }

  /** Asks for the current passphrase (a few tries) and returns the unlocked key. */
  private async verifyPassphrase(title: string): Promise<import('../historyCrypto').HistoryCipher | undefined> {
    const config = await this.historyStore?.encryptionConfig();
    if (!config) return undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const pass = await this.askPassphrase(title, attempt ? 'Wrong passphrase. Try again.' : 'Enter the passphrase of your chat history.');
      if (pass === undefined) return undefined;
      let cipher: import('../historyCrypto').HistoryCipher;
      try {
        cipher = await unlockEncryption(config, pass);
      } catch (e) {
        if (!(e instanceof WrongPassphraseError)) throw e;
        continue;
      }
      // Set up before 1.4.4 with a cheaper scrypt cost: the key is wrapped again with today's (the chats stay as they are).
      if (needsStrongerKdf(config)) {
        try {
          await this.historyStore?.writeEncryptionConfig(await changePassphrase(config, cipher, pass));
          this.log.appendLine('[history] The passphrase key now uses the stronger scrypt cost of version 1.4.4.');
        } catch (e) {
          this.log.appendLine(`[history] Could not strengthen the passphrase key: ${errorMessage(e)}`);
        }
      }
      return cipher;
    }
    void vscode.window.showErrorMessage('Wrong passphrase.');
    return undefined;
  }

  private async rememberKey(remember: boolean): Promise<void> {
    const cipher = this.historyStore?.cipher;
    if (remember && cipher) await this.secrets?.store(HISTORY_KEY_SECRET, cipher.exportKey());
    else await this.secrets?.delete(HISTORY_KEY_SECRET);
    this.keyRemembered = remember && !!cipher;
  }

  /** The buttons of ⚙ → Chat history encryption and of the lock screen. */
  async historyEncryption(action: string): Promise<void> {
    const store = this.historyStore;
    if (!store) {
      void vscode.window.showWarningMessage('The chat history is not available in this window.');
      return;
    }
    if (this.working && action !== 'unlock') {
      void vscode.window.showInformationMessage('Stop the agent (or wait until it finishes) first.');
      return;
    }
    await this.historyQueue;
    try {
      switch (action) {
        case 'setup':
          return await this.setupEncryption();
        case 'unlock': {
          const cipher = await this.verifyPassphrase('Unlock the chat history');
          if (cipher) await this.unlockWith(cipher);
          return;
        }
        case 'lock':
          return await this.lockHistory();
        case 'change':
          return await this.changeHistoryPassphrase();
        case 'disable':
          return await this.disableEncryption();
        case 'remember':
        case 'forget':
          if (this.historyLocked) return;
          await this.rememberKey(action === 'remember');
          await this.postState();
          return;
        case 'reset':
          return await this.resetEncryptedHistory();
      }
    } catch (e) {
      this.log.appendLine(`[encryption] ${action}: ${errorMessage(e)}`);
      void vscode.window.showErrorMessage(`Chat history encryption: ${errorMessage(e)}`);
      await this.postState();
    }
  }

  private async setupEncryption(): Promise<void> {
    const store = this.historyStore!;
    if (await store.encryptionConfig()) {
      this.encryptionOn = true;
      void vscode.window.showInformationMessage('The chat history is already encrypted. Use "Change passphrase" to choose another one.');
      return;
    }
    const passphrase = await this.askNewPassphrase('Encrypt the chat history');
    if (!passphrase) return;
    const remember = await vscode.window.showInformationMessage(
      'Ask for the passphrase each time VSCodium starts, or remember it on this computer? "Remember" keeps the unlocked key in VS Code\'s secret storage, protected by your Windows login: convenient, but anything running as you on this PC could read the chats.',
      { modal: true },
      'Ask each time',
      'Remember on this computer',
    );
    // Cancel (or Escape) cancels everything: nothing is encrypted with a passphrase the user abandoned.
    if (remember === undefined) return;
    const { config, cipher } = await createEncryption(passphrase);
    // Settings first: other windows then stop writing plain text, and if VS Code stops half-way the history
    // is still readable (plain chats are listed in plainIds until they are encrypted).
    const allIds = [...new Set((await store.list()).map((m) => m.id))];
    await store.writeEncryptionConfig({ ...config, plainIds: allIds });
    const { done, failedIds } = await store.reencryptAll(undefined, cipher);
    // From now on only chats that could not be encrypted may be plain text.
    await store.writeEncryptionConfig({ ...config, plainIds: failedIds.length ? failedIds : undefined });
    this.encryptionOn = true;
    await this.rememberKey(remember === 'Remember on this computer');
    this.persist(); // this workspace's chat, encrypted
    this.log.appendLine(`[encryption] turned on: ${done} file(s) encrypted${failedIds.length ? `, ${failedIds.length} chat(s) left as plain text` : ''}`);
    if (failedIds.length) {
      void vscode.window.showWarningMessage(
        `The chat history is encrypted, except ${failedIds.length} chat${failedIds.length === 1 ? '' : 's'} that could not be rewritten (in use by another program?). ${failedIds.length === 1 ? 'It stays' : 'They stay'} readable and ${failedIds.length === 1 ? 'is' : 'are'} encrypted when next saved.`,
      );
    } else {
      void vscode.window.showInformationMessage(
        `The chat history is encrypted (${Math.ceil(done / 2)} chat${Math.ceil(done / 2) === 1 ? '' : 's'}). Keep the passphrase safe: without it the chats cannot be recovered.`,
      );
    }
    await this.postState();
    await this.postHistory();
  }

  /** Forgets the key in this window: the chat is saved encrypted and the view shows the lock screen. */
  private async lockHistory(): Promise<void> {
    const store = this.historyStore!;
    if (!this.encryptionOn || !store.cipher) return;
    this.persist();
    const saved = this.context.workspaceState.get<PersistedTask | EncryptedTask>(TASK_KEY);
    this.lockedTask = saved && 'encrypted' in saved && isEnvelope(saved.encrypted) ? saved.encrypted : undefined;
    store.cipher = undefined;
    this.queue.length = 0;
    this.resetSession();
    this.post({ type: 'items/reset', items: [] });
    this.postUsage();
    await this.postState();
    await this.postHistory();
  }

  private async changeHistoryPassphrase(): Promise<void> {
    const store = this.historyStore!;
    const config = await store.encryptionConfig();
    if (!config) return;
    const cipher = await this.verifyPassphrase('Change the passphrase: current passphrase');
    if (!cipher) return;
    const passphrase = await this.askNewPassphrase('Change the passphrase: new passphrase');
    if (!passphrase) return;
    await store.writeEncryptionConfig(await changePassphrase(config, cipher, passphrase));
    void vscode.window.showInformationMessage('The passphrase was changed.');
  }

  private async disableEncryption(): Promise<void> {
    const store = this.historyStore!;
    if (!(await store.encryptionConfig())) return;
    const cipher = await this.verifyPassphrase('Turn off encryption');
    if (!cipher) return;
    const answer = await vscode.window.showWarningMessage(
      'Decrypt the chat history and store it as plain text again?',
      { modal: true },
      'Decrypt',
    );
    if (answer !== 'Decrypt') return;
    const config = (await store.encryptionConfig())!;
    if (this.lockedTask) await this.unlockWith(cipher); // opens this workspace's chat first
    // 1. "Decrypting": from now on every window writes plain text, so no new file gets the old key.
    await store.writeEncryptionConfig({ ...config, state: 'decrypting' });
    // 2. Decrypt everything, then once more for chats another window saved during the first pass.
    const first = await store.reencryptAll(cipher, undefined);
    const second = await store.reencryptAll(cipher, undefined);
    if (second.failedIds.length) {
      // 3a. Something is still encrypted: keep the key and the settings, so nothing becomes unreadable.
      // The chats already decrypted stay readable as plain text (and are encrypted again when saved).
      store.cipher = cipher;
      const plain = (await store.list()).map((m) => m.id).filter((id) => !second.failedIds.includes(id));
      await store.writeEncryptionConfig({ ...config, state: 'active', plainIds: [...new Set([...(config.plainIds ?? []), ...plain])] });
      this.log.appendLine(`[encryption] turning off failed for ${second.failedIds.length} chat(s); encryption stays on`);
      void vscode.window.showWarningMessage(
        `${second.failedIds.length} chat${second.failedIds.length === 1 ? '' : 's'} could not be decrypted (in use by another program or window?), so encryption stays on and nothing was lost. Close other VSCodium windows and try again.`,
      );
      await this.postState();
      await this.postHistory();
      return;
    }
    // 3b. Everything is plain text: only now are the settings and the key deleted.
    await store.removeEncryptionConfig();
    await this.rememberKey(false);
    this.encryptionOn = false;
    store.cipher = undefined;
    this.persist(); // plain again
    this.log.appendLine(`[encryption] turned off: ${first.done + second.done} file(s) decrypted`);
    void vscode.window.showInformationMessage('The chat history is no longer encrypted.');
    await this.postState();
    await this.postHistory();
  }

  /** Forgotten passphrase: deletes the encrypted history (it cannot be read without the passphrase). */
  private async resetEncryptedHistory(): Promise<void> {
    const store = this.historyStore!;
    if (!(await store.encryptionConfig())) return;
    const answer = await vscode.window.showWarningMessage(
      'Delete the whole encrypted chat history? Without the passphrase it cannot be decrypted, by anyone. Saved chat files (Save / auto-save) are not affected.',
      { modal: true },
      'Delete history',
    );
    if (answer !== 'Delete history') return;
    const count = await store.deleteAll();
    await this.rememberKey(false);
    this.encryptionOn = false;
    this.lockedTask = undefined;
    this.clearQueue();
    await this.context.workspaceState.update(TASK_KEY, undefined);
    this.resetSession();
    this.post({ type: 'items/reset', items: [] });
    this.postUsage();
    void vscode.window.showInformationMessage(`Deleted ${count} encrypted chat${count === 1 ? '' : 's'}. The history is no longer encrypted.`);
    await this.postState();
    await this.postHistory();
  }

  async clearHistory(): Promise<void> {
    if (!this.historyStore) return;
    const count = (await this.historyStore.list()).filter((m) => m.id !== this.taskId).length;
    if (!count) return;
    const answer = await vscode.window.showWarningMessage(
      `Delete ${count} saved chat${count === 1 ? '' : 's'} from the history? The chat open now is kept. This cannot be undone.`,
      { modal: true },
      'Delete',
    );
    if (answer !== 'Delete') return;
    await this.historyQueue;
    await this.historyStore.clear(this.taskId);
    await this.postHistory();
  }
}

/** Two base URLs of the same server: letter case of scheme and host, a default port and a trailing slash do not count. */
export function sameBaseUrl(a: string, b: string): boolean {
  const norm = (s: string) => {
    try {
      const u = new URL(s.trim());
      return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
    } catch {
      return s.trim().replace(/\/+$/, '').toLowerCase();
    }
  };
  return norm(a) === norm(b);
}

/**
 * The name of a connection saved without one. The preset's label, except that an LM Studio on another
 * computer is not called "(local)", and a name another connection already has gets the server's address,
 * so the two can be told apart in the header.
 */
export function defaultConnectionName(kind: ProviderProfile['kind'], baseUrl: string, presetLabel: string | undefined, others: ProviderProfile[], selfId?: string): string {
  let host = '';
  try {
    host = new URL(baseUrl).host;
  } catch {
    // Not a URL: the plain name.
  }
  let name = presetLabel || (kind === 'lmstudio' ? 'LM Studio' : 'OpenAI-compatible server');
  if (kind === 'lmstudio' && host && !isLocalUrl(baseUrl)) name = `LM Studio (${host})`;
  const taken = others.some((p) => p.id !== selfId && p.name.toLowerCase() === name.toLowerCase());
  return taken && host && !name.includes(host) ? `${name.replace(/\s*\([^)]*\)$/, '')} (${host})` : name;
}

function samePath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const na = path.normalize(a).replace(/[\\/]+$/, '');
  const nb = path.normalize(b).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

/** Uncommitted changes (staged + unstaged vs HEAD) and untracked files, for /code-review. */
async function gitChanges(root: string, maxChars: number): Promise<{ diff: string; truncated: boolean; untracked: string[] }> {
  let status: string;
  try {
    status = await runGit(['status', '--porcelain=v1', '-uall'], root);
  } catch (e) {
    const msg = errorMessage(e);
    if (/not a git repository/i.test(msg)) throw new Error('This workspace is not a git repository. Use /code-review <file or folder> instead.');
    if (/ENOENT/.test(msg)) throw new Error('git was not found on PATH. Install Git, or use /code-review <file or folder>.');
    throw new Error(`git failed: ${msg}`);
  }
  const untracked = status
    .split('\n')
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim().replace(/^"|"$/g, ''));
  let diff: string;
  try {
    diff = await runGit(['diff', 'HEAD', '--no-color', '--no-ext-diff'], root);
  } catch {
    // No commits yet: show staged and unstaged changes separately.
    diff = (await runGit(['diff', '--cached', '--no-color', '--no-ext-diff'], root)) + (await runGit(['diff', '--no-color', '--no-ext-diff'], root));
  }
  const truncated = diff.length > maxChars;
  return { diff: truncated ? `${diff.slice(0, maxChars)}\n… [diff truncated]` : diff.trim(), truncated, untracked };
}

const LANGUAGES: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'jsx', '.py': 'python', '.rs': 'rust', '.go': 'go',
  '.java': 'java', '.cs': 'csharp', '.cpp': 'cpp', '.c': 'c', '.h': 'c', '.rb': 'ruby', '.php': 'php', '.json': 'json',
  '.md': 'markdown', '.html': 'html', '.css': 'css', '.sh': 'bash', '.ps1': 'powershell', '.sql': 'sql', '.yml': 'yaml', '.yaml': 'yaml',
};

function languageFor(file: string): string {
  return LANGUAGES[path.extname(file).toLowerCase()] ?? '';
}

/** folder/base.ext, or folder/base-2.ext, -3, ... if the name is taken. */
async function uniquePath(folder: string, base: string, ext: string): Promise<string> {
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(folder, `${base}${i === 1 ? '' : `-${i}`}${ext}`);
    if (!(await pathExists(candidate))) return candidate;
  }
  return path.join(folder, `${base}-${Date.now()}${ext}`);
}

function prettyJson(raw: string): string {
  if (!raw) return '{}';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function clipText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n…[truncated]` : s;
}

/**
 * The first and last lines of a long text, about `max` characters in all, with a note of what was left out.
 * Used for older tool cards in the chat, so a very long chat does not keep every output in memory (the full
 * text is kept compressed and saved as before).
 */
export function shortenMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const headLen = Math.floor(max * 0.6);
  const tailLen = Math.floor(max * 0.3);
  let head = s.slice(0, headLen);
  let tail = s.slice(s.length - tailLen);
  // Cut at line breaks where that keeps most of the text.
  const headCut = head.lastIndexOf('\n');
  if (headCut > headLen * 0.5) head = head.slice(0, headCut);
  const tailCut = tail.indexOf('\n');
  if (tailCut >= 0 && tailCut < tailLen * 0.5) tail = tail.slice(tailCut + 1);
  const lines = s.split('\n').length;
  const short = `${head}\n… [shortened here to save memory: ${lines.toLocaleString('en-US')} lines, ${s.length.toLocaleString('en-US')} characters in all; "Show full output" opens everything] …\n${tail}`;
  // A fresh copy: V8 keeps the whole original string alive behind slices of it, which would undo the saving.
  return Buffer.from(short, 'utf8').toString('utf8');
}

function storableItem(item: UiItem): UiItem {
  if (item.type === 'tool') return { ...item, output: clipText(item.output, 20_000), args: clipText(item.args, 20_000) };
  if (item.type === 'assistant') return { ...item, reasoning: clipText(item.reasoning, 20_000) };
  return item;
}
