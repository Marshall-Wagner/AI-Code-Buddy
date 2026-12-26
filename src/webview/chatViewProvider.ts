import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Agent } from '../agent/agent';

const MAX_IMAGES = 6;
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};
import { FromWebview, ToWebview } from '../protocol';
import { updateUiSetting } from '../settings';
import { parseIconChoice, robotIconSvg } from '../icon';
import { IconManager } from '../iconManager';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'aiCodeBuddy.chatView';
  private view?: vscode.WebviewView;
  /** Panel to open once the webview has loaded (when a command opened the view). */
  private pendingPanel?: 'openSettings' | 'openSave' | 'openOnboarding' | 'openHistory';

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly agent: Agent,
    private readonly log: vscode.OutputChannel,
    private readonly icons?: IconManager,
  ) {
    agent.connectView(
      (msg) => void this.view?.webview.postMessage(msg),
      () => !!this.view?.visible,
    );
    icons?.onDidChange(() => void this.postIcon());
  }

  private async postIcon(): Promise<void> {
    if (this.icons && this.view) this.post({ type: 'icon', icon: await this.icons.view() });
  }

  /**
   * An action from the view failed: tell the user (not only the log) and show the real state again, so a
   * switch that could not be saved does not look saved.
   */
  private reportFailure(msg: FromWebview, e: unknown): void {
    const text = e instanceof Error ? e.message : String(e);
    this.log.appendLine(`[webview] ${msg.type}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    if (/is not a registered configuration/i.test(text)) {
      // The extension was updated but this window still has the old list of settings; only a reload refreshes it.
      void vscode.window
        .showWarningMessage(
          'AI Code Buddy was updated, but this window still uses the settings of the old version, so the change could not be saved. Reload the window to finish the update.',
          'Reload Window',
        )
        .then((choice) => {
          if (choice) void vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
    } else {
      void vscode.window.showErrorMessage(`AI Code Buddy: ${text}`);
    }
    void this.agent.postState().catch(() => undefined);
    void this.postIcon().catch(() => undefined);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg: FromWebview) => {
      this.handle(msg).catch((e) => this.reportFailure(msg, e));
    });
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
  }

  /** Focuses the view and opens its connection settings panel. */
  async openSettings(): Promise<void> {
    this.pendingPanel = 'openSettings';
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    if (this.view) this.post({ type: 'openSettings' });
  }

  /** Focuses the view and opens the setup wizard. */
  async openOnboarding(): Promise<void> {
    this.pendingPanel = 'openOnboarding';
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    if (this.view) this.post({ type: 'openOnboarding' });
  }

  /** Focuses the view and opens its "Save chat" panel. */
  async openSave(): Promise<void> {
    this.pendingPanel = 'openSave';
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    if (this.view) this.post({ type: 'openSave' });
  }

  /** Focuses the view and opens the chat history. */
  async openHistory(): Promise<void> {
    this.pendingPanel = 'openHistory';
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`);
    if (this.view) this.post({ type: 'openHistory' });
  }

  private post(msg: ToWebview): void {
    void this.view?.webview.postMessage(msg);
  }

  /** Native file picker for images; the webview downscales them and makes thumbnails. */
  private async pickImages(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: { Images: Object.keys(IMAGE_TYPES).map((e) => e.slice(1)) },
      openLabel: 'Attach',
      title: 'Attach images',
    });
    if (!picked?.length) return;
    const files: Array<{ name: string; dataUrl: string }> = [];
    for (const uri of picked.slice(0, MAX_IMAGES)) {
      const name = path.basename(uri.fsPath);
      const mime = IMAGE_TYPES[path.extname(name).toLowerCase()];
      try {
        const stat = await fs.stat(uri.fsPath);
        if (!mime || stat.size > 25 * 1024 * 1024) {
          void vscode.window.showWarningMessage(`${name} was skipped: ${mime ? 'larger than 25 MB' : 'not a supported image type'}.`);
          continue;
        }
        files.push({ name, dataUrl: `data:${mime};base64,${(await fs.readFile(uri.fsPath)).toString('base64')}` });
      } catch (e) {
        void vscode.window.showWarningMessage(`Could not read ${name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (files.length) this.post({ type: 'imagesPicked', files });
  }

  private async handle(msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case 'ready':
        await this.agent.postInit();
        await this.postIcon();
        void this.agent.loadModelsOnce();
        if (this.pendingPanel) {
          this.post({ type: this.pendingPanel });
          this.pendingPanel = undefined;
        }
        return;
      case 'listModels':
        return this.agent.listModels(msg.profileId);
      case 'saveModelSetup':
        return this.agent.saveModelSetup(msg.setup);
      case 'onboardingDone':
        return this.agent.finishOnboarding();
      case 'noticeAction':
        return this.agent.noticeAction(msg.id, msg.action);
      case 'trustFolder':
        await vscode.commands.executeCommand('workbench.trust.manage');
        return;
      case 'continueRestricted':
        return this.agent.continueRestricted();
      case 'switchMode':
        return this.agent.switchMode(msg.mode === 'plan' ? 'plan' : msg.mode === 'chat' ? 'chat' : 'act');
      case 'getSaveDefaults':
        return this.agent.postSaveDefaults();
      case 'pickSaveFolder':
        return this.agent.pickSaveFolder(msg.current);
      case 'saveChat':
        await this.agent.saveChat(msg.folder, msg.fileName, msg.format === 'json' ? 'json' : 'markdown');
        return;
      case 'pickImages':
        return this.pickImages();
      case 'setAutoSave':
        return this.agent.setAutoSave(msg.enabled, msg.folder, msg.format === 'json' ? 'json' : 'markdown');
      case 'openPath':
        await vscode.window.showTextDocument(vscode.Uri.file(msg.path), { preview: false });
        return;
      case 'send': {
        const quote =
          msg.quote && typeof msg.quote.text === 'string' && (msg.quote.from === 'user' || msg.quote.from === 'assistant')
            ? { text: msg.quote.text, from: msg.quote.from }
            : undefined;
        return this.agent.send(msg.text, Array.isArray(msg.images) ? msg.images.slice(0, MAX_IMAGES) : [], quote);
      }
      case 'cancel':
        return this.agent.cancel();
      case 'newTask':
        return this.agent.newTask();
      case 'compact':
        return this.agent.compactNow();
      case 'approval':
        return this.agent.resolveApproval(msg.id, msg.approved, msg.feedback);
      case 'selectProfile':
        return this.agent.selectProfile(msg.id);
      case 'selectModel':
        return this.agent.selectModel(msg.model);
      case 'enterModel':
        return this.agent.enterModel();
      case 'refreshModels':
        return this.agent.refreshModels();
      case 'saveProfile':
        return this.agent.saveProfile(msg.profile, msg.apiKey, msg.clearKey, msg.copyKeyFrom);
      case 'deleteProfile':
        return this.agent.deleteProfile(msg.id);
      case 'testConnection':
        return this.agent.testConnection(msg.profile, msg.apiKey, msg.copyKeyFrom);
      case 'saveChatSetup':
        return this.agent.saveChatSetup(msg.folder ?? '', msg.fileNameTemplate ?? '', msg.format === 'json' ? 'json' : 'markdown', msg.autoSave === true);
      case 'setting':
        await updateUiSetting(msg.key, msg.value);
        return;
      case 'openVsSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:marshall-wagner.ai-code-buddy');
        return;
      case 'copy':
        await vscode.env.clipboard.writeText(msg.text);
        return;
      case 'openLink':
        if (/^https?:\/\//i.test(msg.url)) await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        return;
      case 'listHistory':
        return this.agent.postHistory();
      case 'openHistoryTask':
        return this.agent.openHistoryTask(msg.id);
      case 'openHistoryWorkspace':
        return this.agent.openHistoryWorkspace(msg.id);
      case 'deleteHistory':
        return this.agent.deleteHistory(msg.id);
      case 'clearHistory':
        return this.agent.clearHistory();
      case 'setIcon':
        return this.icons?.setChoice(parseIconChoice(msg.choice));
      case 'pickCustomIcon':
        return this.icons?.pickCustom();
      case 'removeQueued':
        return this.agent.removeQueued(msg.id);
      case 'editQueued':
        return this.agent.editQueued(msg.id);
      case 'resumeQueue':
        return this.agent.resumeQueue();
      case 'showFullOutput':
        return this.agent.showFullOutput(String(msg.id));
      case 'commandControl':
        return this.agent.controlCommand(String(msg.id), msg.action === 'keep' ? 'keep' : 'stop');
      case 'stopProcess':
        return this.agent.stopProcess(String(msg.name));
      case 'showProcessOutput':
        return this.agent.showProcessOutput(String(msg.name));
      case 'backup':
        await vscode.commands.executeCommand(msg.action === 'import' ? 'aiCodeBuddy.importBackup' : 'aiCodeBuddy.exportBackup');
        return;
      case 'getPrice':
        return this.agent.postPriceInfo(String(msg.profileId), String(msg.model));
      case 'setPrice':
        return this.agent.setPrice(String(msg.profileId), String(msg.model), msg.price);
      case 'historyEncryption':
        return this.agent.historyEncryption(msg.action);
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'main.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'main.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${css}" rel="stylesheet">
<title>AI Code Buddy</title>
</head>
<body>
<div id="app">
  <header id="topbar">
    <div class="row">
      <select id="profileSelect" title="Connection profile" aria-label="Connection profile"></select>
      <button id="settingsBtn" class="icon-btn" title="Connection settings" aria-label="Connection settings">⚙</button>
    </div>
    <div class="row">
      <select id="modelSelect" title="Model" aria-label="Model"></select>
      <button id="refreshBtn" class="icon-btn" title="Refresh models" aria-label="Refresh models">↻</button>
    </div>
    <div id="slotInfo" class="slot-info" hidden></div>
    <div id="restrictedBanner" class="status-line warn" hidden>Restricted mode: nothing is loaded from this folder and edits and commands always ask. <button id="bannerTrust" class="link-btn">Trust folder</button></div>
    <div id="modelStatus" class="status-line" hidden></div>
    <div id="contextBox">
      <div class="meter" id="meter"><div class="meter-fill" id="meterFill"></div><div class="meter-mark" id="meterMark"></div></div>
      <div class="context-row">
        <span id="ctxLabel" class="ctx-label"></span>
        <button id="costBtn" class="link-btn cost-btn" hidden></button>
        <button id="compactBtn" class="link-btn" title="Summarize older messages now">Compact</button>
      </div>
      <div id="ctxSource" class="ctx-source"></div>
    </div>
  </header>

  <section id="settingsPanel" class="panel" hidden>
    <div class="panel-head"><h3>Connection</h3><button id="closeSettings" class="icon-btn" title="Close" aria-label="Close">✕</button></div>
    <label class="field">Provider<select id="pfPreset"></select></label>
    <div id="pfPresetNote" class="hint"></div>
    <div class="hint-row"><span></span><button id="pfKeyLink" class="link-btn" hidden>Get an API key ↗</button></div>
    <label class="field">Profile name<input id="pfName" type="text" spellcheck="false"></label>
    <label class="field">Server type
      <select id="pfKind">
        <option value="lmstudio">LM Studio</option>
        <option value="openai">OpenAI-compatible</option>
      </select>
    </label>
    <label class="field">Base URL<input id="pfUrl" type="text" spellcheck="false" placeholder="http://localhost:1234/v1"></label>
    <div id="pfUrlHint" class="hint"></div>
    <label class="field">API key<input id="pfKey" type="password" autocomplete="off" spellcheck="false"></label>
    <div class="hint-row"><span id="pfKeyStatus" class="hint"></span><button id="pfKeyClear" class="link-btn">Remove saved key</button></div>
    <label class="field">Context window (tokens)<input id="pfCtx" type="number" min="0" step="1024" placeholder="Auto-detect"></label>
    <div class="hint">Leave empty to detect it from the server. Set it if detection is wrong, or lower it to cap the cost of each request.</div>
    <label class="check"><input id="pfReasoning" type="checkbox"> Send the model's reasoning back (required by DeepSeek and Z.ai)</label>
    <div class="buttons">
      <button id="pfSave">Save</button>
      <button id="pfTest" class="secondary">Test connection</button>
      <button id="pfNew" class="secondary">New profile</button>
      <button id="pfDuplicate" class="secondary" title="A new profile with this URL and API key, e.g. for different settings">Duplicate</button>
      <button id="pfDelete" class="link-btn danger">Delete</button>
    </div>
    <div id="pfStatus" class="status-line" hidden></div>

    <div class="panel-head" id="priceSection"><h3>Model prices</h3></div>
    <div id="prModel" class="price-model"></div>
    <div id="prSource" class="hint"></div>
    <div class="price-grid">
      <label class="field">Input<input id="prIn" type="number" min="0" step="any" inputmode="decimal" placeholder="0.00"></label>
      <label class="field">Cached input<input id="prCached" type="number" min="0" step="any" inputmode="decimal" placeholder="Same as input"></label>
      <label class="field">Output<input id="prOut" type="number" min="0" step="any" inputmode="decimal" placeholder="0.00"></label>
    </div>
    <div class="price-grid">
      <label class="field">Currency<select id="prCurrency" aria-label="Currency of these prices"></select></label>
      <label class="field">Prices per
        <select id="prUnit">
          <option value="1000000">million tokens</option>
          <option value="1000">thousand tokens</option>
        </select>
      </label>
    </div>
    <div class="buttons">
      <button id="prSave" class="secondary">Save prices</button>
      <button id="prFree" class="secondary" title="This model costs nothing (a free tier, or your own server)">It's free</button>
      <button id="prClear" class="link-btn" hidden>Remove my prices</button>
      <span id="prStatus" class="hint inline-hint"></span>
    </div>
    <div class="hint">The cost next to the context meter is an estimate from the tokens each reply used. Prices you enter are kept on this computer and apply to every chat that used the model, including saved ones.</div>
    <label class="field">Show costs in<select id="prDisplay" aria-label="Currency for costs"></select></label>
    <div id="prRates" class="price-rates"></div>
    <div id="prRatesHint" class="hint" hidden>Exchange rates convert costs between currencies: how much of each currency one US dollar buys. They're only needed when prices and costs use different currencies. Nothing is fetched from the internet, so update them now and then.</div>

    <div class="panel-head"><h3>Context management</h3></div>
    <label class="check"><input id="stCompact" type="checkbox"> Automatically compact the conversation</label>
    <label class="field">Compact at <span id="stThresholdVal"></span>% of the context window
      <input id="stThreshold" type="range" min="30" max="95" step="5">
    </label>
    <label class="field">Default context window (when not detected)<input id="stDefaultCtx" type="number" min="1024" step="1024"></label>
    <label class="field">Max output tokens (0 = server default)<input id="stMaxOut" type="number" min="0" step="256"></label>
    <label class="field">Small context optimizations
      <select id="stSmall">
        <option value="auto">Auto: on for context windows of 48K tokens or less</option>
        <option value="on">Always on</option>
        <option value="off">Off</option>
      </select>
    </label>
    <div id="stSmallHint" class="hint"></div>
    <div class="panel-head"><h3>System prompt</h3></div>
    <label class="field">Your instructions for the model (optional)
      <textarea id="stPrompt" rows="5" spellcheck="false" placeholder="${SYSTEM_PROMPT_PLACEHOLDER}"></textarea>
    </label>
    <label class="field">How to use them
      <select id="stPromptMode">
        <option value="add">Add to the agent's built-in instructions (recommended)</option>
        <option value="replace">Replace the built-in role and guidelines</option>
      </select>
    </label>
    <div id="stPromptHint" class="hint">Sent with every request. Environment details, project rules and context-management notes are always included.</div>
    <div class="buttons"><button id="stPromptSave" class="secondary">Save system prompt</button><span id="stPromptStatus" class="hint inline-hint"></span></div>

    <div class="panel-head"><h3>Chat history encryption</h3></div>
    <div id="encStatus" class="hint"></div>
    <div class="buttons">
      <button id="encSetup" class="secondary">Encrypt with a passphrase…</button>
      <button id="encUnlock" class="secondary">Unlock…</button>
      <button id="encLock" class="secondary">Lock now</button>
      <button id="encChange" class="secondary">Change passphrase…</button>
      <button id="encOff" class="link-btn danger">Turn off encryption…</button>
    </div>
    <label class="check" id="encRememberRow"><input id="encRemember" type="checkbox"> Remember the passphrase on this computer</label>
    <div class="hint">Like a password-protected 7-Zip archive: the chats and their titles are encrypted with AES-256, and only your passphrase opens them; there is no way to recover them without it. "Remember" keeps the unlocked key in VS Code's secret storage, protected by your Windows login. Chats you save as files (Save, auto-save) are not encrypted.</div>

    <div class="panel-head"><h3>Backup</h3></div>
    <div class="hint">One file with your connections, model choices, prices, settings, chat history and icon, for another computer or a fresh install. API keys are only included if you protect them with a passphrase. Encrypted chats stay encrypted.</div>
    <div class="buttons">
      <button id="backupExport" class="secondary">Export backup…</button>
      <button id="backupImport" class="secondary">Import backup…</button>
    </div>

    <div class="panel-head"><h3>Rules and skills</h3></div>
    <div id="projectInfo" class="hint"></div>
    <div class="buttons"><button id="showRules" class="secondary">Show details</button></div>

    <div class="panel-head"><h3>Chat view</h3></div>
    <label class="check"><input id="stTimes" type="checkbox"> Show the time of each message</label>
    <div class="hint">Hover over a time to see the full date. Tool steps also show how long they took.</div>

    <div class="panel-head"><h3>Icon</h3></div>
    <div id="iconGrid" class="icon-grid" role="radiogroup" aria-label="Robot icon"></div>
    <div class="buttons"><button id="iconCustom" class="secondary">Custom image…</button></div>
    <div id="iconHint" class="hint">The activity bar shows a new icon after the window reloads. For your own icon, a square SVG or a PNG with a transparent background works best: the activity bar shows only its shape, in the theme's colour.</div>

    <div class="panel-head"><h3>Models and setup</h3></div>
    <div class="hint">Choose the Act model, a separate Plan model, and a fallback model that takes over when the Act model keeps making mistakes.</div>
    <div class="buttons">
      <button id="openModels" class="secondary">Plan / Act / Fallback models…</button>
      <button id="openWizard" class="link-btn">Run the setup wizard</button>
    </div>
    <button id="openVsSettings" class="link-btn">All settings…</button>
  </section>

  <section id="trustGate" class="onboarding trust-gate" hidden>
    <svg class="trust-icon" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2.5"/>
      <path d="M3 8v9a2 2 0 0 0 2 2h7.5"/>
      <rect x="14.5" y="15" width="7" height="5.5" rx="1"/>
      <path d="M16.2 15v-1.6a1.8 1.8 0 0 1 3.6 0V15"/>
    </svg>
    <h2>Do you trust the files in this folder?</h2>
    <div id="trustPath" class="trust-path"></div>
    <p>AI Code Buddy loads project rules (<code>AGENTS.md</code>, <code>.clinerules</code>), skills and session notes from this folder, and can read, edit, and run its files. Only continue if you trust where it came from.</p>
    <div class="buttons trust-buttons"><button id="trustBtn">Trust folder</button></div>
    <button id="restrictedBtn" class="link-btn">Continue without trusting</button>
    <p class="hint">Without trust, nothing is loaded from the folder automatically and every file edit and command needs your approval.</p>
  </section>

  <section id="lockGate" class="onboarding trust-gate" hidden>
    <svg class="trust-icon" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10.5" rx="2"/>
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>
      <path d="M12 14.5v2.5"/>
    </svg>
    <h2>Your chat history is encrypted</h2>
    <p>Enter your passphrase to open your chats, like opening a password-protected 7-Zip archive.</p>
    <div class="buttons trust-buttons"><button id="lockUnlock">Unlock…</button></div>
    <button id="lockForgot" class="link-btn">Forgot the passphrase?</button>
  </section>

  <section id="onboarding" class="onboarding" hidden>
    <div class="ob-step" data-step="welcome">
      <h2>Welcome to AI Code Buddy</h2>
      <p>Let's connect an AI provider and choose the models the agent uses.</p>
      <ul class="ob-list">
        <li><b>Plan mode</b> explores your code without changing anything and proposes a plan.</li>
        <li><b>Act mode</b> edits files and runs commands, with your approval.</li>
        <li>Plan and Act can use <b>different models</b>, e.g. a strong cloud model to plan and a local model to act.</li>
        <li>An optional <b>fallback model</b> takes over in Act mode when the main model keeps making mistakes or damages the Windows PATH.</li>
      </ul>
      <div class="buttons"><button id="obStart">Set up</button><button id="obSkip" class="secondary">Skip for now</button></div>
      <p class="hint">Moving from another computer, or from a version before 1.0? <button id="obRestore" class="link-btn">Restore from a backup…</button></p>
    </div>

    <div class="ob-step" data-step="provider" hidden>
      <h3>Step 1 of 3: Connect a provider</h3>
      <label class="field">Start from<select id="obSaved"></select></label>
      <div class="hint">Pick a saved connection to reuse its address and API key, or set up a new one.</div>
      <label class="field">Provider<select id="obPreset"></select></label>
      <div id="obPresetNote" class="hint"></div>
      <div class="hint-row"><span></span><button id="obKeyLink" class="link-btn" hidden>Get an API key ↗</button></div>
      <label class="field">Base URL<input id="obUrl" type="text" spellcheck="false"></label>
      <label class="field">API key<input id="obKey" type="password" autocomplete="off" spellcheck="false"></label>
      <div id="obKeyHint" class="hint" hidden></div>
      <div class="buttons"><button id="obTest" class="secondary">Test connection</button></div>
      <div id="obStatus" class="status-line" hidden></div>
      <div class="buttons">
        <button id="obBack1" class="secondary">Back</button>
        <button id="obSaveProvider">Save and continue</button>
      </div>
      <button id="obUseExisting" class="link-btn">I already set up a provider: choose models</button>
    </div>

    <div class="ob-step" data-step="models" hidden>
      <h3>Step 2 of 3: Choose models</h3>
      <div class="ob-slot" data-slot="act">
        <div class="ob-slot-title">Act model <span class="hint">does the work: edits files, runs commands</span></div>
      </div>
      <label class="check"><input id="obSeparatePlan" type="checkbox"> Use a different model for Plan mode</label>
      <div class="ob-slot" data-slot="plan" hidden>
        <div class="ob-slot-title">Plan model <span class="hint">explores and plans, read-only</span></div>
      </div>
      <label class="check"><input id="obFallback" type="checkbox"> Use a fallback model when the Act model keeps making mistakes</label>
      <div class="ob-slot" data-slot="fallback" hidden>
        <div class="ob-slot-title">Fallback model <span class="hint">takes over the task to fix the problems</span></div>
        <label class="field">Switch after this many mistakes in a row<input id="obFallbackAfter" type="number" min="1" max="10" step="1"></label>
      </div>
      <button id="obAddProvider" class="link-btn">+ Add another provider</button>
      <div id="obModelsStatus" class="status-line" hidden></div>
      <div class="buttons"><button id="obBack2" class="secondary">Back</button><button id="obFinish">Next</button></div>
    </div>

    <div class="ob-step" data-step="chats" hidden>
      <h3>Step 3 of 3: Chats and system prompt</h3>
      <h4>Saving chats</h4>
      <p class="hint">Every chat is kept in the chat history automatically. You can also save chats as files, for example to keep them with a project.</p>
      <div class="field">
        <span>Folder for saved chats</span>
        <div class="row">
          <input id="obChatFolder" type="text" spellcheck="false" aria-label="Folder for saved chats">
          <button id="obChatBrowse" class="secondary">Browse…</button>
        </div>
      </div>
      <div class="hint">Relative paths are inside the workspace and ~ is your home folder. The default is a <code>chat-sessions</code> folder in each workspace.</div>
      <label class="field">File name<input id="obChatName" type="text" spellcheck="false"></label>
      <div class="hint">Placeholders: <code>{date}</code> <code>{time}</code> <code>{title}</code> (first words of the task) <code>{workspace}</code>. Example: <span id="obChatPreview" class="mono"></span></div>
      <label class="field">Format
        <select id="obChatFormat">
          <option value="markdown">Markdown (.md): readable transcript</option>
          <option value="json">JSON (.json): complete data</option>
        </select>
      </label>
      <label class="check"><input id="obChatAuto" type="checkbox"> Save every chat to a file automatically after each reply</label>
      <label class="check" id="obEncryptRow"><input id="obEncrypt" type="checkbox"> <span>Encrypt the chat history with a passphrase <span class="optional">(optional, like a password-protected 7-Zip archive)</span></span></label>

      <h4>System prompt <span class="optional">(optional)</span></h4>
      <label class="field">Your instructions for the model, sent with every request
        <textarea id="obPrompt" rows="4" spellcheck="false" placeholder="${SYSTEM_PROMPT_PLACEHOLDER}"></textarea>
      </label>
      <label class="field">How to use them
        <select id="obPromptMode">
          <option value="add">Add to the agent's built-in instructions (recommended)</option>
          <option value="replace">Replace the built-in role and guidelines</option>
        </select>
      </label>
      <div class="hint">Leave it empty to use only the agent's built-in instructions. You can change it later under ⚙ → System prompt.</div>
      <div id="obChatStatus" class="status-line" hidden></div>
      <div class="buttons"><button id="obBack3" class="secondary">Back</button><button id="obChatSave">Save and finish</button></div>
      <button id="obChatSkip" class="link-btn">Skip: keep the current settings</button>
    </div>

    <div class="ob-step" data-step="done" hidden>
      <h3>You're all set</h3>
      <ul class="ob-list">
        <li>Switch between <b>Plan</b>, <b>Act</b> and <b>Chat</b> with the selector under the input box, or type <code>/plan</code> or <code>/act</code>.</li>
        <li>After a plan, click <b>Act on this plan</b> to carry it out.</li>
        <li>Type <code>/</code> for commands such as <code>/code-review</code>, <code>/fix</code> and <code>/compact</code>.</li>
        <li>Earlier chats are under <b>History</b> (the clock icon at the top of this view), with their workspace.</li>
        <li>Change models any time under ⚙ → Plan / Act / Fallback models.</li>
      </ul>
      <div class="buttons"><button id="obClose">Start</button></div>
    </div>
  </section>

  <section id="savePanel" class="panel" hidden>
    <div class="panel-head"><h3>Save chat</h3><button id="closeSave" class="icon-btn" title="Close" aria-label="Close">✕</button></div>
    <div class="field">
      <span>Folder</span>
      <div class="row">
        <input id="svFolder" type="text" spellcheck="false" aria-label="Folder">
        <button id="svBrowse" class="secondary">Browse…</button>
      </div>
    </div>
    <div class="hint">Relative paths are inside the workspace and ~ is your home folder. Missing folders are created.</div>
    <label class="field">File name<input id="svName" type="text" spellcheck="false"></label>
    <div class="hint">Leave empty to use the suggested name shown in the box.</div>
    <label class="field">Format
      <select id="svFormat">
        <option value="markdown">Markdown (.md): readable transcript</option>
        <option value="json">JSON (.json): complete data</option>
      </select>
    </label>
    <div class="buttons"><button id="svSave">Save</button></div>
    <div id="svStatus" class="status-line" hidden><span id="svStatusText"></span> <button id="svOpen" class="link-btn" hidden>Open file</button></div>
    <label class="check"><input id="svAuto" type="checkbox"> Automatically save this chat after every reply</label>
    <div id="svAutoInfo" class="hint"></div>
  </section>

  <section id="historyPanel" class="panel" hidden>
    <div class="panel-head"><h3>History</h3><button id="closeHistory" class="icon-btn" title="Close" aria-label="Close">✕</button></div>
    <input id="historySearch" type="search" placeholder="Search chats" aria-label="Search chats" spellcheck="false">
    <label class="check"><input id="historyHere" type="checkbox"> Only chats from this workspace</label>
    <div id="historyList" class="history-list" role="list"></div>
    <div id="historyEmpty" class="hint" hidden></div>
    <div class="buttons"><button id="historyClear" class="link-btn danger">Delete all chats…</button></div>
  </section>

  <main id="messages" aria-live="polite">
    <div id="emptyState" class="empty">
      <div id="welcomeIcon" class="welcome-icon" aria-hidden="true">${robotIconSvg('regular', 52)}</div>
      <h2>What can I do for you?</h2>
      <p class="hint">Describe a task below. <b>Plan</b> explores and proposes a plan, <b>Act</b> edits files and runs commands, <b>Chat</b> only talks.</p>
      <div id="recentBox" class="recent" hidden>
        <div class="recent-head"><span>${ICONS.history} RECENT</span><button id="viewAllHistory" class="link-btn">View all ›</button></div>
        <div id="recentList" role="list"></div>
      </div>
    </div>
  </main>

  <footer id="composer" title="Paste images with Ctrl+V, or hold Shift while dropping image files here">
    <div id="autoApprove" class="auto-approve">
      <button id="aaToggle" class="aa-toggle" aria-expanded="false" aria-controls="aaPanel">
        <span class="aa-label">Auto-approve:</span><span id="aaSummary" class="aa-summary"></span><span class="aa-chev" aria-hidden="true">›</span>
      </button>
      <div id="aaPanel" class="aa-panel" hidden>
        <div class="hint">Let the agent take these actions without asking for approval.</div>
        <label class="aa-row" title="read_file, list_files, search_files and find_symbol inside the workspace"><input id="aaRead" type="checkbox">${ICONS.search}<span>Read files</span></label>
        <label class="aa-row" title="write_file and replace_in_file inside the workspace"><input id="aaWrite" type="checkbox">${ICONS.edit}<span>Edit files</span></label>
        <label class="aa-row" title="run_command"><input id="aaCmd" type="checkbox">${ICONS.terminal}<span>Execute commands</span></label>
        <label class="aa-row" title="fetch_url. Addresses on this computer or your local network always ask."><input id="aaWeb" type="checkbox">${ICONS.globe}<span>Fetch web content</span></label>
        <div class="aa-row aa-push" title="git push and GitHub CLI commands that publish changes (gh pr create, gh release create, ...). This choice applies whatever Execute commands is set to.">
          ${ICONS.push}<span>Git push / GitHub</span>
          <select id="aaPush" aria-label="Git push and GitHub changes">
            <option value="ask">Ask every time</option>
            <option value="auto">Auto-approve</option>
            <option value="block">Block</option>
          </select>
        </div>
        <div class="aa-row aa-steps" title="How many tool steps the agent takes for one message before it pauses and asks you to continue.">
          ${ICONS.steps}<span>Pause after</span>
          <input id="aaSteps" type="number" min="1" max="100000" step="1" aria-label="Tool steps before pausing">
          <span>tool steps</span>
          <label class="aa-never"><input id="aaNoLimit" type="checkbox"> Never pause</label>
        </div>
        <div class="hint">Files outside the workspace, commands that change the Windows PATH, and everything in an untrusted folder always ask.</div>
      </div>
    </div>
    <div id="procBox" class="queue procs" hidden>
      <div class="queue-head"><span id="procTitle"></span></div>
      <div id="procList" role="list"></div>
    </div>
    <div id="queueBox" class="queue" hidden>
      <div class="queue-head"><span id="queueTitle"></span><button id="queueResume" class="link-btn" hidden>Resume</button></div>
      <div id="queueList" role="list"></div>
    </div>
    <div id="slashMenu" class="slash-menu" role="listbox" hidden></div>
    <div id="quoteBox" class="quote-box" hidden></div>
    <div id="attachments" class="attachments" hidden></div>
    <div id="attachWarn" class="hint warn-text" hidden></div>
    <textarea id="input" rows="3" placeholder="Describe a task, or type / for commands… (Enter to send, Shift+Enter for a new line)"></textarea>
    <div class="composer-row">
      <div class="left">
        <div class="mode-picker">
          <button id="modeBtn" class="mode-btn" aria-haspopup="listbox" aria-expanded="false" aria-controls="modeMenu" title="Mode. Plan: read-only exploration and a plan. Act: edits files and runs commands. Chat: no tools.">
            <span id="modeLabel">Act</span><span class="mode-chev" aria-hidden="true">▴</span>
          </button>
          <div id="modeMenu" class="mode-menu" role="listbox" aria-label="Mode" hidden>
            <div class="mode-opt" role="option" data-mode="plan" tabindex="-1"><span class="mode-name">Plan</span><span class="mode-desc">Explores and plans, changes nothing</span></div>
            <div class="mode-opt" role="option" data-mode="act" tabindex="-1"><span class="mode-name">Act</span><span class="mode-desc">Edits files and runs commands</span></div>
            <div class="mode-opt" role="option" data-mode="chat" tabindex="-1"><span class="mode-name">Chat</span><span class="mode-desc">Just talks, no tools</span></div>
          </div>
        </div>
        <button id="newTaskBtn" class="secondary" title="Start a new task">New task</button>
        <button id="saveBtn" class="secondary" title="Save this chat to a file">Save</button>
        <button id="attachBtn" class="secondary" title="Attach images (or paste them with Ctrl+V)">Image</button>
      </div>
      <div class="right">
        <button id="stopBtn" class="danger-btn" hidden>Stop</button>
        <button id="sendBtn">Send</button>
      </div>
    </div>
  </footer>
</div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

const SYSTEM_PROMPT_PLACEHOLDER =
  'e.g. Reply in English. Use TypeScript with strict types. Explain changes briefly. Never commit without asking.';

/** Small line icons (inline SVG, so no icon font or external file is needed). */
const svg = (body: string, size = 14, cls = 'icon') =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  search: svg('<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5.5 5.5"/>'),
  edit: svg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  terminal: svg('<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17"/>'),
  globe: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.6 5.4 3.6 8.5s-1.1 5.9-3.6 8.5c-2.5-2.6-3.6-5.4-3.6-8.5s1.1-5.9 3.6-8.5z"/>'),
  push: svg('<circle cx="6" cy="18" r="2"/><circle cx="6" cy="6" r="2"/><path d="M6 8v8"/><path d="M18 20v-9a3 3 0 0 0-3-3H10"/><path d="M15 16l3-3 3 3"/>'),
  history: svg('<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4"/><path d="M12 7.5V12l3 2"/>', 13),
  steps: svg('<path d="M4 19h4v-4h4v-4h4V7h4"/><path d="M4 5v4"/><path d="M4 5h4"/>'),
};

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
