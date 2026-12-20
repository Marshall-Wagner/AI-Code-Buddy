import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import { readFileSync } from 'fs';
import * as path from 'path';
import {
  CUSTOM_ICON_TYPES,
  customIconSvg,
  dataUrl,
  ICON_PRESETS,
  IconChoice,
  IconPreset,
  parseIconChoice,
  robotIconSvg,
} from './icon';
import { IconView } from './protocol';
import { SECTION } from './settings';

/**
 * Applies the chosen icon. VS Code reads the activity-bar icon from the extension's files when the
 * window loads, so the icon file is rewritten and the new icon appears after a reload. The chat view's
 * start screen shows the choice at once.
 */
export class IconManager implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires after the icon changed (the chat view shows the new one). */
  readonly onDidChange = this.changed.event;
  /** The icon file as it was when this window started, i.e. what its activity bar shows. */
  private readonly loadedSvg: string;
  /** The icon file this window wants (what the activity bar shows after a reload). */
  private wantedSvg?: string;
  private problem?: string;
  private warned = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.OutputChannel,
  ) {
    try {
      this.loadedSvg = readFileSync(this.iconFile, 'utf8');
    } catch {
      this.loadedSvg = '';
    }
  }

  /** When running from source (F5) or in tests, the repository's icon file is left alone. */
  private get developing(): boolean {
    return this.context.extensionMode !== undefined && this.context.extensionMode !== vscode.ExtensionMode.Production;
  }

  /** A reload shows a different icon than this window shows now (also when another window changed it). */
  private get reloadNeeded(): boolean {
    return this.wantedSvg !== undefined && !this.problem && this.wantedSvg.trim() !== this.loadedSvg.trim();
  }

  private choice(): IconChoice {
    return parseIconChoice(vscode.workspace.getConfiguration(SECTION).get<string>('icon'));
  }

  private get iconFile(): string {
    return path.join(this.context.extensionUri.fsPath, 'media', 'icon.svg');
  }

  private get storageDir(): string {
    return this.context.globalStorageUri.fsPath;
  }

  /** The stored copy of the user's image, if there is one. */
  private async customImage(): Promise<{ data: Buffer; ext: string } | undefined> {
    for (const ext of Object.keys(CUSTOM_ICON_TYPES)) {
      try {
        return { data: await fs.readFile(path.join(this.storageDir, `custom-icon${ext}`)), ext };
      } catch {
        // try the next type
      }
    }
    return undefined;
  }

  async view(): Promise<IconView> {
    const choice = this.choice();
    const custom = await this.customImage();
    return {
      choice: choice === 'custom' && !custom ? 'regular' : choice,
      presets: ICON_PRESETS.map((p) => ({ id: p.id, label: p.label, svg: robotIconSvg(p.id, 28) })),
      startSvg: choice !== 'custom' || !custom ? robotIconSvg(choice === 'custom' ? 'regular' : (choice as IconPreset), 52) : undefined,
      customUrl: custom ? dataUrl(custom.data, custom.ext) : undefined,
      reloadNeeded: this.reloadNeeded,
      problem: this.problem,
    };
  }

  /** Writes the activity-bar icon for the current choice. Returns true when the file changed. */
  async apply(): Promise<boolean> {
    const choice = this.choice();
    let svg: string;
    try {
      const custom = choice === 'custom' ? await this.customImage() : undefined;
      svg = custom ? customIconSvg(custom.data, custom.ext) : robotIconSvg(choice === 'custom' ? 'regular' : (choice as IconPreset));
    } catch (e) {
      this.log.appendLine(`[icon] ${e instanceof Error ? e.message : String(e)}`);
      svg = robotIconSvg('regular');
    }
    this.wantedSvg = svg;
    this.problem = undefined;
    if (this.developing) {
      // Writing here would change media/icon.svg in the source folder, which the package then ships.
      if (svg.trim() !== this.loadedSvg.trim()) {
        this.problem = 'Running from source: the activity-bar icon file is not changed (only the start screen shows the choice).';
        this.log.appendLine(`[icon] ${this.problem}`);
      }
      return false;
    }
    try {
      const current = await fs.readFile(this.iconFile, 'utf8').catch(() => '');
      if (current.trim() === svg.trim()) return false;
      await fs.writeFile(this.iconFile, svg, 'utf8');
      this.log.appendLine(`[icon] activity bar icon set to "${choice}" (shown after the window reloads)`);
      return true;
    } catch (e) {
      // The extension folder can be read-only (e.g. installed by an administrator).
      const msg = e instanceof Error ? e.message : String(e);
      this.problem = `The activity-bar icon could not be changed: ${msg}. The extension's folder may be read-only.`;
      this.log.appendLine(`[icon] could not update ${this.iconFile}: ${msg}`);
      if (!this.warned) {
        this.warned = true;
        void vscode.window.showWarningMessage(`AI Code Buddy: ${this.problem}`);
      }
      return false;
    }
  }

  async setChoice(choice: IconChoice): Promise<void> {
    const before = this.choice();
    await vscode.workspace.getConfiguration(SECTION).update('icon', choice === 'regular' ? undefined : choice, vscode.ConfigurationTarget.Global);
    // The same choice again (e.g. another custom image) changes no setting, so no change event follows.
    if (before === choice) await this.refresh();
  }

  /** Re-applies the icon after the setting or the custom image changed. */
  async refresh(): Promise<void> {
    const changed = await this.apply();
    this.changed.fire();
    if (changed) {
      void vscode.window.showInformationMessage('The new icon appears in the activity bar after the window reloads.', 'Reload now').then((c) => {
        if (c) void vscode.commands.executeCommand('workbench.action.reloadWindow');
      });
    }
  }

  /** Lets the user pick an image file; a copy is kept in the extension's storage. */
  async pickCustom(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: { Images: Object.keys(CUSTOM_ICON_TYPES).map((e) => e.slice(1)) },
      openLabel: 'Use as icon',
      title: 'Icon image (a square SVG or a PNG with a transparent background works best)',
    });
    const file = picked?.[0]?.fsPath;
    if (!file) return;
    const ext = path.extname(file).toLowerCase();
    try {
      const data = await fs.readFile(file);
      customIconSvg(data, ext); // validates type and size
      await fs.mkdir(this.storageDir, { recursive: true });
      for (const other of Object.keys(CUSTOM_ICON_TYPES)) await fs.rm(path.join(this.storageDir, `custom-icon${other}`), { force: true });
      await fs.writeFile(path.join(this.storageDir, `custom-icon${ext}`), data);
      if (ext === '.jpg' || ext === '.jpeg') {
        void vscode.window.showInformationMessage(
          'JPEG images have no transparent background, so the activity bar shows them as a filled square. A PNG with transparency or an SVG looks better.',
        );
      }
    } catch (e) {
      void vscode.window.showWarningMessage(`This image cannot be used as the icon: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    // Outside the try: a failure to save the setting is reported as such by the caller, not as a bad image.
    await this.setChoice('custom');
  }

  /** The user's own icon image, for a backup. */
  async exportCustom(): Promise<{ ext: string; base64: string } | undefined> {
    const custom = await this.customImage();
    return custom ? { ext: custom.ext, base64: custom.data.toString('base64') } : undefined;
  }

  /** Restores the icon image from a backup (checked like a picked image). */
  async importCustom(image: { ext: string; base64: string }): Promise<boolean> {
    const ext = String(image.ext).toLowerCase();
    if (!(ext in CUSTOM_ICON_TYPES) || typeof image.base64 !== 'string') return false;
    const data = Buffer.from(image.base64, 'base64');
    try {
      customIconSvg(data, ext);
    } catch {
      return false;
    }
    await fs.mkdir(this.storageDir, { recursive: true });
    for (const other of Object.keys(CUSTOM_ICON_TYPES)) await fs.rm(path.join(this.storageDir, `custom-icon${other}`), { force: true });
    await fs.writeFile(path.join(this.storageDir, `custom-icon${ext}`), data);
    await this.refresh();
    return true;
  }

  dispose(): void {
    this.changed.dispose();
  }
}
