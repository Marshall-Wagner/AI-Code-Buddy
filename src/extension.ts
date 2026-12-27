import * as vscode from 'vscode';
import { Agent } from './agent/agent';
import { stopAllCommands } from './agent/processes';
import { BackupHost, exportBackupCommand, importBackupCommand } from './backup';
import { DiffPreview } from './diffPreview';
import { IconManager } from './iconManager';
import { ProfileStore } from './profiles';
import { copyLegacyWorkspaceSettings, legacyWorkspaceSettings, migrateLegacySettings, SECTION } from './settings';
import { ChatViewProvider } from './webview/chatViewProvider';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('AI Code Buddy');
  const profiles = new ProfileStore(context.globalState, context.secrets);
  const diff = new DiffPreview();
  const agent = new Agent(context, profiles, diff, log);
  const icons = new IconManager(context, log);
  const provider = new ChatViewProvider(context.extensionUri, agent, log, icons);
  // An extension update restores the default icon file: put the chosen icon back (shown after the next reload).
  void icons.apply();
  warnIfSettingsAreStale(log);
  const pkg = (context.extension?.packageJSON ?? {}) as { version?: string; contributes?: { configuration?: { properties?: Record<string, unknown> } } };
  const backups: BackupHost = {
    profiles,
    history: () => agent.historyForBackup(),
    icons,
    section: SECTION,
    settingKeys: Object.keys(pkg.contributes?.configuration?.properties ?? {}),
    source: { extension: context.extension?.id ?? '', version: pkg.version ?? '' },
    afterImport: () => agent.afterBackupImport(),
    log,
  };
  // Settings saved before version 1.0 under localAgent.*: copied once to the new names.
  void migrateFromLegacy(context, log, backups.settingKeys).catch((e) => log.appendLine(`[update] ${e instanceof Error ? e.message : String(e)}`));

  context.subscriptions.push(
    log,
    agent,
    icons,
    vscode.workspace.registerTextDocumentContentProvider(DiffPreview.scheme, diff),
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('aiCodeBuddy.newTask', () => agent.newTask()),
    vscode.commands.registerCommand('aiCodeBuddy.compactNow', () => agent.compactNow()),
    vscode.commands.registerCommand('aiCodeBuddy.refreshModels', () => agent.refreshModels()),
    vscode.commands.registerCommand('aiCodeBuddy.openSettings', () => provider.openSettings()),
    vscode.commands.registerCommand('aiCodeBuddy.saveChat', () => provider.openSave()),
    vscode.commands.registerCommand('aiCodeBuddy.setup', () => provider.openOnboarding()),
    vscode.commands.registerCommand('aiCodeBuddy.showHistory', () => provider.openHistory()),
    vscode.commands.registerCommand('aiCodeBuddy.exportBackup', () => exportBackupCommand(backups)),
    vscode.commands.registerCommand('aiCodeBuddy.importBackup', () => importBackupCommand(backups)),
    // "Open workspace" from another window's history may have focused this window: resume the chat here.
    vscode.window.onDidChangeWindowState((s) => {
      if (!s.focused) return;
      // Encryption may have been turned on or off in another window.
      void agent
        .refreshEncryption()
        .then(() => agent.checkPendingOpen())
        .catch((e) => log.appendLine(`[history] ${e instanceof Error ? e.message : String(e)}`));
    }),
    vscode.commands.registerCommand('aiCodeBuddy.setApiKey', async () => {
      const profile = profiles.active();
      const key = await vscode.window.showInputBox({
        title: `API key for "${profile.name}"`,
        prompt: 'Stored securely in VS Code SecretStorage. Leave empty and press Enter to remove the saved key.',
        password: true,
        ignoreFocusOut: true,
      });
      if (key === undefined) return;
      await profiles.setApiKey(profile.id, key);
      void vscode.window.showInformationMessage(key.trim() ? `API key saved for "${profile.name}".` : `API key removed for "${profile.name}".`);
      await agent.onProfilesChanged();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(SECTION)) agent.onSettingsChanged();
      if (e.affectsConfiguration('aiCodeBuddy.chatHistory')) void agent.postHistory();
      if (e.affectsConfiguration('aiCodeBuddy.icon')) void icons.refresh();
    }),
    // Project rules, skills and session notes are only loaded once the folder is trusted.
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void agent.onTrustGranted();
      void offerLegacyWorkspaceSettings(context, backups.settingKeys).catch(() => undefined);
    }),
    vscode.commands.registerCommand('aiCodeBuddy.trustFolder', () => vscode.commands.executeCommand('workbench.trust.manage')),
  );

  // The extension also starts with every window (to resume a chat opened with "Open workspace"), so the
  // model list is first loaded when the chat view opens, not here: no server is contacted until then.
}

/**
 * After an update that was not followed by a full window reload, VS Code can run the new code while it
 * still knows only the old version's settings: saving any new setting then fails. Detect that early and
 * offer the reload instead of letting the first click fail.
 */
function warnIfSettingsAreStale(log: vscode.OutputChannel): void {
  const probe = vscode.workspace.getConfiguration(SECTION).inspect<string>('icon');
  if (probe?.defaultValue !== undefined) return;
  log.appendLine('[update] This window does not know the settings of the installed version yet. Reload the window to finish the update.');
  void vscode.window
    .showWarningMessage('AI Code Buddy was updated. Reload the window to finish the update; until then new settings cannot be saved.', 'Reload Window')
    .then((choice) => {
      if (choice) void vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
}

const LEGACY_SETTINGS_COPIED = 'aiCodeBuddy.legacySettingsCopied';
const LEGACY_WORKSPACE_ASKED = 'aiCodeBuddy.legacyWorkspaceSettingsAsked';

/**
 * Version 1.0 renamed the settings from localAgent.* to aiCodeBuddy.*. The user's own values are copied once,
 * silently (the old ones stay, so an older version still finds them); a project's own values are only copied
 * when the user agrees, since that writes to the project's .vscode/settings.json.
 */
export async function migrateFromLegacy(context: vscode.ExtensionContext, log: vscode.OutputChannel, keys: string[]): Promise<void> {
  if (!context.globalState.get<boolean>(LEGACY_SETTINGS_COPIED)) {
    const n = await migrateLegacySettings(keys);
    await context.globalState.update(LEGACY_SETTINGS_COPIED, true);
    if (n) log.appendLine(`[update] Copied ${n} of your settings from the old names (localAgent.*) to the new ones (aiCodeBuddy.*).`);
  }
  await offerLegacyWorkspaceSettings(context, keys);
}

export async function offerLegacyWorkspaceSettings(context: vscode.ExtensionContext, keys: string[]): Promise<void> {
  // An untrusted folder's settings are not used for everything; it can be offered once the folder is trusted.
  if (vscode.workspace.isTrusted === false || context.workspaceState.get<boolean>(LEGACY_WORKSPACE_ASKED)) return;
  const values = legacyWorkspaceSettings(keys);
  const n = Object.keys(values).length;
  if (!n) return;
  const choice = await vscode.window.showInformationMessage(
    `This project's settings use the names from before AI Code Buddy 1.0 (localAgent.*). Copy ${n === 1 ? 'it' : `these ${n} settings`} to the new names (aiCodeBuddy.*)?`,
    'Copy Settings',
    "Don't Copy",
  );
  if (!choice) return; // dismissed: asked again next time
  await context.workspaceState.update(LEGACY_WORKSPACE_ASKED, true);
  if (choice === 'Copy Settings') await copyLegacyWorkspaceSettings(values);
}

export function deactivate(): Promise<void> {
  // Disposables registered in activate() are cleaned up by VS Code. Programs the agent started end with
  // VS Code, as they would in its terminals: commands left running, background processes, and a command
  // or page check that is still in the middle of its step.
  return stopAllCommands();
}
