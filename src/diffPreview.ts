import * as vscode from 'vscode';
import * as path from 'path';

/** Shows proposed file changes in VS Code's diff editor using in-memory documents. */
export class DiffPreview implements vscode.TextDocumentContentProvider {
  static readonly scheme = 'ai-code-buddy-diff';
  private readonly docs = new Map<string, string>();
  private counter = 0;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }

  /** Opens the diff and returns a function that closes it again. */
  async show(target: vscode.Uri, original: string, proposed: string, title: string): Promise<() => Promise<void>> {
    const id = String(++this.counter);
    const name = path.basename(target.fsPath) || 'file';
    const left = vscode.Uri.from({ scheme: DiffPreview.scheme, path: `/${id}/original/${name}` });
    const right = vscode.Uri.from({ scheme: DiffPreview.scheme, path: `/${id}/proposed/${name}` });
    this.docs.set(left.toString(), original);
    this.docs.set(right.toString(), proposed);
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true, preserveFocus: true });

    return async () => {
      try {
        const tabs = vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === right.toString());
        if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
      } finally {
        // Released even when the tab could not be closed (the file contents can be large).
        this.docs.delete(left.toString());
        this.docs.delete(right.toString());
      }
    };
  }
}
