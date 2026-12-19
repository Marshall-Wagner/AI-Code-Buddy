import * as vscode from 'vscode';
import { Agent } from './agent/agent';
import { DiffPreview } from './diffPreview';
import { IconManager } from './iconManager';
import { ProfileStore } from './profiles';
import { ChatViewProvider } from './webview/chatViewProvider';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Local AI Agent');
  const profiles = new ProfileStore(context.globalState, context.secrets);
  const diff = new DiffPreview();
  const agent = new Agent(context, profiles, diff, log);
  const icons = new IconManager(context, log);
  const provider = new ChatViewProvider(context.extensionUri, agent, log, icons);
  // An extension update restores the default icon file: put the chosen icon back (shown after the next reload).
  void icons.apply();
  warnIfSettingsAreStale(log);

  context.subscriptions.push(
    log,
    agent,
    icons,
    vscode.workspace.registerTextDocumentContentProvider(DiffPreview.scheme, diff),
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('localAgent.newTask', () => agent.newTask()),
    vscode.commands.registerCommand('localAgent.compactNow', () => agent.compactNow()),
    vscode.commands.registerCommand('localAgent.refreshModels', () => agent.refreshModels()),
    vscode.commands.registerCommand('localAgent.openSettings', () => provider.openSettings()),
    vscode.commands.registerCommand('localAgent.saveChat', () => provider.openSave()),
    vscode.commands.registerCommand('localAgent.setup', () => provider.openOnboarding()),
    vscode.commands.registerCommand('localAgent.showHistory', () => provider.openHistory()),
    // "Open workspace" from another window's history may have focused this window: resume the chat here.
    vscode.window.onDidChangeWindowState((s) => {
      if (!s.focused) return;
      // Encryption may have been turned on or off in another window.
      void agent
        .refreshEncryption()
        .then(() => agent.checkPendingOpen())
        .catch((e) => log.appendLine(`[history] ${e instanceof Error ? e.message : String(e)}`));
    }),
    vscode.commands.registerCommand('localAgent.setApiKey', async () => {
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
      if (e.affectsConfiguration('localAgent')) agent.onSettingsChanged();
      if (e.affectsConfiguration('localAgent.chatHistory')) void agent.postHistory();
      if (e.affectsConfiguration('localAgent.icon')) void icons.refresh();
    }),
    // Project rules, skills and session notes are only loaded once the folder is trusted.
    vscode.workspace.onDidGrantWorkspaceTrust(() => void agent.onTrustGranted()),
    vscode.commands.registerCommand('localAgent.trustFolder', () => vscode.commands.executeCommand('workbench.trust.manage')),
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
  const probe = vscode.workspace.getConfiguration('localAgent').inspect<string>('icon');
  if (probe?.defaultValue !== undefined) return;
  log.appendLine('[update] This window does not know the settings of the installed version yet. Reload the window to finish the update.');
  void vscode.window
    .showWarningMessage('Local AI Agent was updated. Reload the window to finish the update; until then new settings cannot be saved.', 'Reload Window')
    .then((choice) => {
      if (choice) void vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
}

export function deactivate(): void {
  // Disposables registered in activate() are cleaned up by VS Code.
}
