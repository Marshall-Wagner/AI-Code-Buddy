import * as path from 'path';

/**
 * Commands that always ask, even when commands are auto-approved (OWASP LLM06, excessive agency): those that
 * destroy work or data in a way that is hard to undo, run a script straight from the internet, publish
 * something, or stop programs by name. Git push and GitHub changes have their own setting (gitGuard.ts),
 * and commands that change the persistent PATH have the PATH guard.
 */
const RISKY: Array<[RegExp, string]> = [
  // rm -rf, rm -r, rm --recursive; PowerShell Remove-Item -Recurse and its aliases; cmd rd /s, del /s.
  [/\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*\b|-[a-zA-Z]*R[a-zA-Z]*\b|--recursive\b)/, 'deletes files and folders recursively'],
  [/\b(?:remove-item|ri|rmdir|rd|del|erase|rm)\b[^|;&\n]*\s-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?\b/i, 'deletes files and folders recursively'],
  [/\b(?:rd|rmdir)\s+(?:\/q\s+)?\/s\b|\b(?:del|erase)\b[^|&\n]*\s\/s\b/i, 'deletes files and folders recursively'],
  [/\bfind\b[^|;&\n]*\s-(?:delete\b|exec\s+rm\b)/, 'deletes the files it finds'],
  [/\bformat\s+[a-z]:|\b(?:format-volume|clear-disk|initialize-disk|diskpart)\b|\bmkfs(?:\.\w+)?\b|\bdd\b[^|;&\n]*\bof=\/dev\//i, 'erases a disk or partition'],
  // Git: work that is not committed yet, or branches and stashes, are gone afterwards.
  [/\bgit\b[^|;&\n]*\sreset\b[^|;&\n]*\s--hard\b/, 'throws away uncommitted changes (git reset --hard)'],
  [/\bgit\b[^|;&\n]*\sclean\b[^|;&\n]*\s(?:-[a-zA-Z]*f|--force)/, 'deletes untracked files (git clean)'],
  [/\bgit\b[^|;&\n]*\s(?:checkout|restore)\s+(?:--\s+)?\.(?=\s|$|;|&|\|)/, 'throws away uncommitted changes in every file'],
  [/\bgit\b[^|;&\n]*\sbranch\b[^|;&\n]*\s-D\b/, 'deletes a branch even if it is not merged'],
  [/\bgit\b[^|;&\n]*\sstash\s+(?:drop|clear)\b/, 'deletes stashed changes'],
  [/\bgit\b[^|;&\n]*\sfilter-(?:branch|repo)\b/, 'rewrites the Git history'],
  // A script from the internet, run without being looked at.
  [/\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/, 'downloads a script and runs it'],
  [/\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]*\|\s*(?:iex|invoke-expression)\b/i, 'downloads a script and runs it'],
  [/\b(?:iex|invoke-expression)\b[^;\n]*\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b/i, 'downloads a script and runs it'],
  // Publishing: outside this computer, and not taken back easily.
  [/\b(?:npm|yarn|pnpm|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b|\bdotnet\s+nuget\s+push\b|\bgem\s+push\b|\bvsce\s+publish\b|\bovsx\s+publish\b/i, 'publishes a package or image'],
  // Databases.
  [/\bdrop\s+(?:database|schema|table)\b|\btruncate\s+table\b/i, 'deletes data in a database'],
  // Other programs of the user, and the computer itself.
  [/\btaskkill\b[^|;&\n]*\s\/im\b|\bstop-process\b[^|;&\n]*\s-name\b|\b(?:pkill|killall)\b|\bkill\s+-9\s+-1\b/i, 'stops programs by name, including ones the agent did not start'],
  [/\b(?:shutdown|restart-computer|stop-computer)\b|\breboot\b/i, 'shuts down or restarts the computer'],
  [/\breg(?:\.exe)?\s+delete\b|\bremove-item\b[^|;&\n]*\b(?:hklm|hkcu|registry)::?/i, 'deletes registry entries'],
];

/** Why a command always asks ("deletes files and folders recursively"), or undefined. */
export function riskyCommand(command: string): string | undefined {
  const c = command.replace(/\s+/g, ' ');
  for (const [re, why] of RISKY) if (re.test(c)) return why;
  return undefined;
}

/**
 * Files that usually hold passwords, keys or tokens (OWASP LLM02, sensitive information disclosure): reading
 * them always asks, search_files leaves them out, and a command that names one asks. Examples and templates
 * (.env.example) are ordinary files.
 */
const SECRET_FILE =
  /^(?:\.env(?:\.(?![\w.-]*\b(?:example|sample|template|dist|defaults?|schema)\b)[\w.-]+)?|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|\.htpasswd|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|secrets?(?:\.[\w-]+)?\.(?:json|ya?ml|toml|env|ini)|[\w.-]+\.(?:pem|key|p12|pfx|jks|keystore|kdbx|tfvars|ppk)|service[-_]?account[\w.-]*\.json|[\w.-]*credentials[\w.-]*\.json|local\.settings\.json)$/i;

export function isSecretFile(file: string): boolean {
  return SECRET_FILE.test(path.basename(file.replace(/[\\/]+$/, '')));
}

/** The first file name in a command that usually holds secrets ("cat .env"), or undefined. */
export function secretFileIn(command: string): string | undefined {
  for (const token of command.split(/[\s"'`|;&<>()=,]+/)) {
    const t = token.replace(/^[@:]+/, '');
    if (t && !t.startsWith('-') && !/[*?]/.test(t) && isSecretFile(t)) return path.basename(t.replace(/[\\/]+$/, ''));
  }
  return undefined;
}
