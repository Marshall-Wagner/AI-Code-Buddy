// Builds releases/ai-code-buddy-<version>.vsix (the extension ID is marshall-wagner.ai-code-buddy).
const { execFileSync } = require('child_process');
const path = require('path');
const { version } = require('../package.json');

const vsce = path.join(__dirname, '..', 'node_modules', '@vscode', 'vsce', 'vsce');
const out = path.join('releases', `ai-code-buddy-${version}.vsix`);
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--out', out], {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..'),
});
