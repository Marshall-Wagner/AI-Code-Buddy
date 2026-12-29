/**
 * Git push detection, web page fetching, the chat history store, file name patterns and the icon presets.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { tempDir } from './tempDirs';
import { AddressInfo } from 'node:net';
import { analyzeRemoteChange, remoteChange, parseGitPushPolicy } from '../agent/gitGuard';
import { checkWebUrl, decodeEntities, fetchWebPage, htmlToText, isPrivateAddress, isPrivateHost, isPrivateTarget } from '../agent/webFetch';
import { HistoryMeta, HistoryStore, sameUri, sameWorkspace } from '../history';
import { DEFAULT_FILE_NAME_TEMPLATE, suggestFileBase } from '../chatExport';
import { customIconSvg, ICON_PRESETS, parseIconChoice, robotIconSvg } from '../icon';
import { buildSystemPrompt } from '../agent/systemPrompt';
import { changePassphrase, cipherFromStoredKey, createEncryption, HistoryLockedError, unlockEncryption, WrongPassphraseError } from '../historyCrypto';
import { addUsage, convertAmounts, formatConverted, formatMoney, formatUsd, parseCurrency, parsePrice, parseRates, parseUsage, tokensCost, totalCost, usageKey } from '../pricing';
import { priceFromListing } from '../api/discovery';
import { toUsage } from '../api/client';

test('git push and GitHub changes are recognized; reading commands are not', () => {
  const pushes: Array<[string, string]> = [
    ['git push', 'git push'],
    ['git push origin main --force', 'git push'],
    ['git -C ../repo push', 'git push'],
    ['git -c credential.helper= push origin', 'git push'],
    ['git --no-pager push', 'git push'],
    ['git add . && git commit -m "x" && git push', 'git push'],
    ['cmd /c "git push"', 'git push'],
    ['GIT.EXE push', 'git push'],
    ['gh pr create --fill', 'gh pr create'],
    ['gh pr merge 12 --squash', 'gh pr merge'],
    ['gh release create v1.0.0 dist/*', 'gh release create'],
    ['gh repo delete me/old --yes', 'gh repo delete'],
    ['gh issue comment 5 -b "done"', 'gh issue comment'],
    ['gh api repos/o/r/issues -f title=Bug', 'gh api (write)'],
    ['gh api -X DELETE repos/o/r/hooks/1', 'gh api (write)'],
    ['gh api --method=PATCH repos/o/r', 'gh api (write)'],
    ['gh workflow run build.yml', 'gh workflow run'],
    // By path, quoted, through the PowerShell call operator, wrappers and other shells.
    ['"C:\\Program Files\\Git\\cmd\\git.exe" push', 'git push'],
    ['/usr/bin/git push origin', 'git push'],
    ['& "git" push', 'git push'],
    ["& 'C:\\Program Files\\Git\\cmd\\git.exe' push", 'git push'],
    ['sudo git push', 'git push'],
    ['GIT_SSH_COMMAND=ssh git push', 'git push'],
    ['pwsh -NoProfile -Command "git push"', 'git push'],
    ["bash -c 'cd repo && git push'", 'git push'],
    ['wsl git push', 'git push'],
    ['iex "git push"', 'git push'],
    ['echo $(git push)', 'git push'],
    ['C:\\tools\\gh.exe pr create --fill', 'gh pr create'],
    ["gh api graphql -f query='mutation { addStar(input:{starrableId:\"x\"}) { clientMutationId } }'", 'gh api (write)'],
  ];
  for (const [cmd, kind] of pushes) assert.equal(remoteChange(cmd), kind, cmd);

  // Hidden behind shell keywords, wrapper options or command substitution in double quotes: still found.
  for (const cmd of [
    'if true; then git push; fi',
    'for b in a; do git push; done',
    '! git push',
    'sudo -u me git push',
    'env -i git push',
    'timeout 60 git push',
    'nice -n 5 git push --force',
    'for %f in (a) do git push',
    'echo "$(git push)"',
    'Write-Output "$(git push origin main)"',
    'npx git push',
    'Start-Process git -ArgumentList push',
  ]) {
    assert.equal(remoteChange(cmd), 'git push', cmd);
  }

  // Only a plain push is a push "and nothing else" (the case auto-approve may cover).
  assert.deepEqual(analyzeRemoteChange('git push origin main'), { change: 'git push', only: true });
  assert.deepEqual(analyzeRemoteChange('git -C ../repo push --force-with-lease'), { change: 'git push', only: true });
  assert.deepEqual(analyzeRemoteChange('gh pr create --fill'), { change: 'gh pr create', only: true });
  for (const cmd of [
    'rm -rf src && git push',
    'curl https://x | sh; git push',
    'cmd /c "git push"',
    'git push `rm x`',
    // Something other than the real git, or git told to run another program.
    './git push',
    '.\\git.cmd push',
    'C:\\tmp\\git.exe push',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push',
    'npx git push',
    '. git push',
    'GIT_SSH_COMMAND=evil git push',
    'git -c core.sshCommand=evil push',
    'git --exec-path=/tmp push',
    'git push --receive-pack=/tmp/evil origin',
    'git push --exec=/tmp/evil origin',
    // Command substitution, even inside double quotes.
    'git push "$(rm -rf ~)"',
    'git push origin "$(Remove-Item -Recurse -Force src)"',
    'git push origin ${evil}',
    'git push @(evil)',
  ]) {
    assert.equal(analyzeRemoteChange(cmd)?.only, false, cmd);
  }
  // cmd.exe would run a git.bat from the current folder before the real git.
  assert.deepEqual(analyzeRemoteChange('git push', { shellSearchesCurrentFolder: true }), { change: 'git push', only: false });

  for (const cmd of [
    'git status',
    'git log --oneline',
    'git pull',
    'git fetch origin',
    'git commit -m "push the button"',
    'gh pr list',
    'gh pr view 3',
    'gh api repos/o/r/issues',
    'gh repo clone me/x',
    'npm run push-docs',
    'echo pushing',
    'legit pusher',
    // Words inside quoted arguments are data, not commands.
    'git commit -m "fix git push retry"',
    "git commit -m 'gh pr create later'",
    'echo "git push"',
    "gh api graphql -f query='query { viewer { login } }'",
    'gh api -X GET repos/o/r -f per_page=5',
  ]) {
    assert.equal(remoteChange(cmd), undefined, cmd);
  }
  assert.equal(parseGitPushPolicy('block'), 'block');
  assert.equal(parseGitPushPolicy('auto'), 'auto');
  assert.equal(parseGitPushPolicy('nonsense'), 'ask');
});

test('HTML becomes readable text with links, headings, lists and intact code blocks', () => {
  const html = `<!doctype html><html><head><title>Docs &amp; API</title><style>p{color:red}</style><script>alert(1)</script></head>
  <body><nav><a href="/">Home</a></nav>
  <h1>Getting   started</h1><p>Install with <code>npm i x</code>.
  See the <a href="/guide/setup">setup guide</a> and <a href="https://example.com/x">https://example.com/x</a>.</p>
  <ul><li>One</li><li>Two &mdash; three</li></ul>
  <pre><code>function f() {
    return 1 &lt; 2;
}</code></pre>
  <table><tr><td>a</td><td>b</td></tr></table>
  <!-- hidden --><p>&#169; 2026 &#x2014; done</p></body></html>`;
  const { title, text } = htmlToText(html, 'https://docs.example.com/start');
  assert.equal(title, 'Docs & API');
  assert.ok(!/alert|color:red|hidden/.test(text), text);
  assert.match(text, /^# Getting started$/m);
  assert.match(text, /\[setup guide\]\(https:\/\/docs\.example\.com\/guide\/setup\)/);
  assert.match(text, /https:\/\/example\.com\/x(?!\])/);
  assert.match(text, /^- One$/m);
  assert.match(text, /^- Two — three$/m);
  assert.match(text, /```\nfunction f\(\) \{\n {4}return 1 < 2;\n\}\n```/);
  assert.match(text, /a \| b/);
  assert.match(text, /© 2026 — done/);
  assert.equal(decodeEntities('&lt;&#65;&#x42;&unknown;'), '<AB&unknown;');
});

test('web addresses: only http(s); local and private addresses are recognized', () => {
  assert.equal(checkWebUrl(' https://example.com/a?b=1 '), 'https://example.com/a?b=1');
  assert.throws(() => checkWebUrl('file:///etc/passwd'), /Only http/);
  assert.throws(() => checkWebUrl('javascript:alert(1)'), /Only http/);
  assert.throws(() => checkWebUrl('https://user:pw@example.com'), /user name or password/);
  assert.throws(() => checkWebUrl('not a url'), /not a valid URL/);
  for (const u of ['http://localhost:3000', 'http://127.0.0.1', 'http://192.168.1.50:1234', 'http://10.1.2.3', 'http://172.20.0.1', 'http://[::1]/', 'http://router/', 'http://nas.local/', 'http://169.254.169.254/latest']) {
    assert.ok(isPrivateHost(u), u);
  }
  for (const u of ['https://example.com', 'https://172.32.0.1', 'https://docs.github.com']) assert.ok(!isPrivateHost(u), u);
  // A trailing dot resolves the same as without it.
  for (const u of ['http://localhost.:8080/', 'http://router./', 'http://nas.local./', 'http://127.0.0.1./']) assert.ok(isPrivateHost(u), u);
  // Other spellings of local addresses.
  for (const u of ['http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://0.0.0.0/']) {
    assert.ok(isPrivateHost(u), u);
  }
  assert.ok(isPrivateAddress('::ffff:7f00:1'));
  assert.ok(isPrivateAddress('100.64.1.2'));
  assert.ok(!isPrivateAddress('8.8.8.8'));
  assert.ok(!isPrivateAddress('2606:4700::1111'));
});

test('isPrivateTarget also looks at what a name resolves to', async () => {
  assert.equal(await isPrivateTarget('http://localhost.:1234/'), true);
  assert.equal(await isPrivateTarget('http://127.0.0.1:1234/'), true);
  // Resolving a name the OS maps to loopback (the hosts file always has localhost).
  assert.equal(await isPrivateTarget('http://localhost/'), true);
});

test('fetchWebPage asks before following a redirect, and stops when it is not allowed', async () => {
  const seen: string[] = [];
  await assert.rejects(
    fetchWebPage(`${base}/moved`, undefined, async (next) => {
      seen.push(next);
      return false;
    }, undefined, LOCAL),
    /redirects to .*\/page, which was not allowed/,
  );
  assert.deepEqual(seen, [`${base}/page`]);
  const page = await fetchWebPage(`${base}/moved`, undefined, async () => 'private', undefined, LOCAL);
  assert.equal(page.title, 'Hello');
  // Time spent deciding about a redirect does not count against the request's time limit.
  const slow = await fetchWebPage(`${base}/moved`, undefined, () => new Promise((r) => setTimeout(() => r('private'), 400)), 250, LOCAL);
  assert.equal(slow.title, 'Hello');
});

let server: http.Server;
let base = '';
/** The test server runs on this computer: its pages are opened as approved local addresses. */
const LOCAL = { allowPrivate: true };
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<html><head><title>Hello</title></head><body><h2>Hi</h2><p>Text</p></body></html>');
    }
    if (req.url === '/moved') {
      res.writeHead(302, { Location: '/page' });
      return res.end();
    }
    if (req.url === '/data.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"a":1}');
    }
    if (req.url === '/packed') {
      const zlib = require('node:zlib') as typeof import('node:zlib');
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' });
      return res.end(zlib.gzipSync('packed text '.repeat(1000)));
    }
    res.writeHead(200, { 'Content-Type': 'image/png' });
    return res.end(Buffer.from([137, 80, 78, 71]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test('fetchWebPage follows redirects, converts HTML, passes JSON through and refuses binary content', async () => {
  const page = await fetchWebPage(`${base}/moved`, undefined, undefined, undefined, LOCAL);
  assert.equal(page.url, `${base}/page`);
  assert.equal(page.title, 'Hello');
  assert.match(page.text, /## Hi\n\nText/);
  assert.equal((await fetchWebPage(`${base}/data.json`, undefined, undefined, undefined, LOCAL)).text, '{"a":1}');
  assert.match((await fetchWebPage(`${base}/img`, undefined, undefined, undefined, LOCAL)).text, /not text/);
  // Packed pages are unpacked.
  assert.equal((await fetchWebPage(`${base}/packed`, undefined, undefined, undefined, LOCAL)).text, 'packed text '.repeat(1000));
});

test('fetchWebPage checks the address when it connects: a public name that now points into the local network is refused (DNS rebinding)', async () => {
  const port = new URL(base).port;
  // A name that looked public when it was checked, and now resolves to this computer.
  const rebinding = ((_host: string, opts: any, cb: any) => (opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))) as any;
  await assert.rejects(fetchWebPage(`http://rebind.example:${port}/page`, undefined, undefined, undefined, { lookup: rebinding }), /now points to 127\.0\.0\.1.*not opened/);
  // Approved as an address on this computer: opened.
  assert.equal((await fetchWebPage(`http://rebind.example:${port}/page`, undefined, undefined, undefined, { lookup: rebinding, allowPrivate: true })).title, 'Hello');
  // Written as numbers (not looked up): refused the same way unless approved.
  await assert.rejects(fetchWebPage(`${base}/page`), /127\.0\.0\.1 is on this computer or the local network/);
  // A redirect into the local network needs a 'private' decision, not just true.
  await assert.rejects(fetchWebPage(`${base}/moved`, undefined, async () => true, undefined, LOCAL), /127\.0\.0\.1 is on this computer/);
});

test('history store: save, list newest first, load, prune, delete, and pending opens', async () => {
  const dir = tempDir('local-agent-history-');
  const store = new HistoryStore(dir);
  assert.deepEqual(await store.list(), []);
  const meta = (id: string, updated: number): HistoryMeta => ({ version: 1, id, title: `Chat ${id}`, created: updated, updated, messages: 1 });
  await store.save(meta('a', 100), { version: 1, history: [], items: [], n: 'a' });
  await store.save(meta('b', 300), { version: 1, history: [], items: [], n: 'b' });
  await store.save(meta('c', 200), { version: 1, history: [], items: [], n: 'c' });
  assert.deepEqual((await store.list()).map((m) => m.id), ['b', 'c', 'a']);
  assert.equal((await store.load<{ n: string }>('c'))?.n, 'c');
  assert.equal(await store.load('missing'), undefined);
  // A damaged entry is skipped, not fatal.
  fs.writeFileSync(path.join(dir, 'broken.meta.json'), '{not json');
  assert.equal((await store.list()).length, 3);

  await store.prune(2, 'a'); // keeps the newest one plus "a", the chat in use
  assert.deepEqual((await store.list()).map((m) => m.id).sort(), ['a', 'b']);
  await store.remove('b');
  assert.deepEqual((await store.list()).map((m) => m.id), ['a']);
  assert.ok(!fs.existsSync(path.join(dir, 'b.json')));
  await assert.rejects(store.save(meta('../evil', 1), {}), /Invalid chat id/);

  await store.setPendingOpen({ id: 'a', target: 'file:///e%3A/proj', at: Date.now() });
  assert.equal(await store.takePendingOpen((p) => p.target === 'file:///other'), undefined);
  assert.equal((await store.takePendingOpen((p) => sameUri(p.target, 'file:///E:/proj')))?.id, 'a');
  assert.equal(await store.takePendingOpen(() => true), undefined); // taken once
  await store.setPendingOpen({ id: 'a', target: 'file:///x', at: Date.now() - 6 * 60_000 });
  assert.equal(await store.takePendingOpen(() => true), undefined); // stale

  assert.equal(await store.clear(), 1);
  assert.deepEqual(await store.list(), []);
});

test('history store: two windows saving the same chat at once cannot both win', async () => {
  const dir = tempDir('local-agent-history-');
  const store = new HistoryStore(dir);
  const meta = (updated: number, who: string): HistoryMeta => ({ version: 1, id: 'x', title: who, created: 1, updated, messages: 1 });
  await store.save(meta(100, 'start'), { n: 'start' });
  // Both windows loaded version 100 and save at the same moment.
  const results = await Promise.all([
    store.saveIfCurrent(meta(200, 'A'), { n: 'A' }, 100),
    store.saveIfCurrent(meta(201, 'B'), { n: 'B' }, 100),
  ]);
  assert.deepEqual([...results].sort(), ['conflict', 'saved']);
  const winner = results[0] === 'saved' ? 'A' : 'B';
  assert.equal((await store.load<{ n: string }>('x'))?.n, winner);
  // A chat never saved before has no version to compare: it is saved.
  assert.equal(await store.saveIfCurrent({ ...meta(5, 'new'), id: 'y' }, {}, undefined), 'saved');
  // A stale lock left by a crashed window is cleared.
  fs.writeFileSync(path.join(dir, 'x.lock'), '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(dir, 'x.lock'), old, old);
  assert.equal(await store.saveIfCurrent(meta(300, 'C'), { n: 'C' }, (await store.meta('x'))!.updated), 'saved');
  assert.ok(!fs.existsSync(path.join(dir, 'x.lock')));
  // Two windows finding the same stale lock at once: still only one of them wins.
  fs.writeFileSync(path.join(dir, 'x.lock'), '');
  fs.utimesSync(path.join(dir, 'x.lock'), old, old);
  const base = (await store.meta('x'))!.updated;
  const racing = await Promise.all([
    store.saveIfCurrent(meta(400, 'D'), { n: 'D' }, base),
    store.saveIfCurrent(meta(401, 'E'), { n: 'E' }, base),
  ]);
  assert.deepEqual([...racing].sort(), ['conflict', 'saved']);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /lock|stale/.test(n)), []);
});

test('history encryption: the passphrase unlocks the key, wrong ones and tampering are refused, changing it keeps the data key', async () => {
  const { config, cipher } = await createEncryption('correct horse battery');
  assert.ok(!JSON.stringify(config).includes('correct horse'), 'the passphrase is not stored');
  await assert.rejects(unlockEncryption(config, 'wrong horse battery'), WrongPassphraseError);
  const again = await unlockEncryption(config, 'correct horse battery');
  const env = cipher.encrypt('{"secret":"sk-123"}', 'abc:data');
  assert.ok(!JSON.stringify(env).includes('sk-123'));
  assert.equal(again.decrypt(env, 'abc:data'), '{"secret":"sk-123"}');
  // A file moved to another chat id (different associated data) or edited is refused.
  assert.throws(() => again.decrypt(env, 'xyz:data'), /damaged or was changed/);
  const tampered = { ...env, data: Buffer.from('x' + Buffer.from(env.data, 'base64').toString('latin1').slice(1), 'latin1').toString('base64') };
  assert.throws(() => again.decrypt(tampered, 'abc:data'), /damaged or was changed/);
  // Too short.
  await assert.rejects(createEncryption('short'), /at least 8 characters/);
  // A new passphrase wraps the same data key: old data still opens, the old passphrase no longer does.
  const changed = await changePassphrase(config, cipher, 'a completely new phrase');
  await assert.rejects(unlockEncryption(changed, 'correct horse battery'), WrongPassphraseError);
  assert.equal((await unlockEncryption(changed, 'a completely new phrase')).decrypt(env, 'abc:data'), '{"secret":"sk-123"}');
  // The remembered key only works for its own setup.
  assert.ok(cipherFromStoredKey(config, cipher.exportKey()));
  const other = await createEncryption('another passphrase here');
  assert.equal(cipherFromStoredKey(other.config, cipher.exportKey()), undefined);
  assert.equal(cipherFromStoredKey(config, undefined), undefined);
});

test('encrypted history store: nothing readable on disk, locked without the key, converts both ways', async () => {
  const dir = tempDir('local-agent-history-');
  const store = new HistoryStore(dir);
  const meta = (id: string, title: string): HistoryMeta => ({ version: 1, id, title, created: 1, updated: 1, messages: 1 });
  await store.save(meta('plain1', 'Before encryption'), { secret: 'plain data' });

  const { config, cipher } = await createEncryption('passphrase for tests');
  await store.writeEncryptionConfig(config);
  assert.deepEqual(await store.reencryptAll(undefined, cipher), { done: 2, failedIds: [] });
  // A second pass finds nothing left to do.
  assert.deepEqual(await store.reencryptAll(undefined, cipher), { done: 0, failedIds: [] });
  await store.save(meta('enc1', 'Fix the login bug'), { secret: 'sk-live-999' });
  const onDisk = fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n');
  for (const clear of ['Before encryption', 'plain data', 'Fix the login bug', 'sk-live-999']) assert.ok(!onDisk.includes(clear), clear);
  assert.deepEqual((await store.list()).map((m) => m.title).sort(), ['Before encryption', 'Fix the login bug']);
  assert.equal((await store.load<{ secret: string }>('enc1'))?.secret, 'sk-live-999');

  // Another window without the key: sees nothing, cannot write, and is told why.
  const locked = new HistoryStore(dir);
  assert.equal(await locked.isLocked(), true);
  assert.deepEqual(await locked.list(), []);
  await assert.rejects(locked.load('enc1'), HistoryLockedError);
  await assert.rejects(locked.meta('enc1'), HistoryLockedError);
  await assert.rejects(locked.save(meta('x1', 'leak'), { secret: 'should not be written' }), HistoryLockedError);
  assert.ok(!fs.existsSync(path.join(dir, 'x1.json')));
  locked.cipher = await unlockEncryption(config, 'passphrase for tests');
  assert.equal(await locked.isLocked(), false);
  assert.equal((await locked.list()).length, 2);

  // A plain file put in place of an encrypted one is refused while the history is encrypted...
  fs.writeFileSync(path.join(dir, 'enc1.meta.json'), JSON.stringify(meta('enc1', 'Planted title')));
  assert.equal(await store.meta('enc1'), undefined);
  assert.ok(!(await store.list()).some((m) => m.title === 'Planted title'));
  // ...unless it is a chat that could not be encrypted, or the history is being decrypted.
  await store.writeEncryptionConfig({ ...config, plainIds: ['enc1'] });
  assert.equal((await store.meta('enc1'))?.title, 'Planted title');
  await store.writeEncryptionConfig({ ...config, state: 'decrypting' });
  assert.equal((await store.meta('enc1'))?.title, 'Planted title');
  // While decrypting, every window writes plain text, even one holding the key.
  await store.save(meta('enc2', 'Written while decrypting'), { secret: 'plain now' });
  assert.match(fs.readFileSync(path.join(dir, 'enc2.json'), 'utf8'), /plain now/);
  await store.save(meta('enc1', 'Fix the login bug'), { secret: 'sk-live-999' });
  await store.writeEncryptionConfig(config);

  // Turned off: plain again, and a window still holding the key writes plain text.
  assert.deepEqual(await store.reencryptAll(cipher, undefined), { done: 2, failedIds: [] });
  await store.removeEncryptionConfig();
  assert.match(fs.readFileSync(path.join(dir, 'enc1.json'), 'utf8'), /sk-live-999/);
  await locked.save(meta('p2', 'After'), { secret: 'plain again' });
  assert.equal(locked.cipher, undefined);
  assert.match(fs.readFileSync(path.join(dir, 'p2.meta.json'), 'utf8'), /After/);
  // Forgotten passphrase: everything goes.
  await store.writeEncryptionConfig(config);
  assert.equal(await store.deleteAll(), 4);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('history store: a chat that cannot be rewritten is reported, and the rest is converted', { skip: process.platform !== 'win32' && 'read-only files block a rename only on Windows' }, async () => {
  const dir = tempDir('local-agent-history-');
  const store = new HistoryStore(dir);
  const meta = (id: string): HistoryMeta => ({ version: 1, id, title: id, created: 1, updated: 1, messages: 1 });
  await store.save(meta('a1'), { n: 1 });
  await store.save(meta('b1'), { n: 2 });
  fs.chmodSync(path.join(dir, 'b1.json'), 0o444); // like a file held open by another program
  const { cipher } = await createEncryption('passphrase for tests');
  const result = await store.reencryptAll(undefined, cipher);
  assert.deepEqual(result.failedIds, ['b1']);
  assert.ok(fs.readFileSync(path.join(dir, 'a1.json'), 'utf8').includes('"enc":1'));
  fs.chmodSync(path.join(dir, 'b1.json'), 0o644);
});

test('workspaces match by workspace file, else by first folder (case-insensitive file URIs)', () => {
  assert.ok(sameWorkspace({ folders: ['file:///e%3A/Proj'] }, { folders: ['file:///E:/proj/'] }));
  assert.ok(!sameWorkspace({ folders: ['file:///e%3A/a'] }, { folders: ['file:///e%3A/b'] }));
  assert.ok(sameWorkspace({ folders: [], file: 'file:///c%3A/w.code-workspace' }, { folders: ['x'], file: 'file:///C:/w.code-workspace' }));
  assert.ok(!sameWorkspace({ folders: ['file:///a'], file: 'file:///w.code-workspace' }, { folders: ['file:///a'] }));
  assert.ok(!sameWorkspace(undefined, { folders: ['file:///a'] }));
  assert.ok(!sameUri('vscode-remote://wsl/Home', 'vscode-remote://wsl/home'));
});

test('file name patterns', () => {
  const d = new Date(2026, 11, 18, 14, 32);
  assert.equal(suggestFileBase('Refactor the parser, please', d), 'chat-2026-12-18-1432-refactor-the-parser-please');
  assert.equal(suggestFileBase('Chat session', d), 'chat-2026-12-18-1432');
  assert.equal(suggestFileBase('Fix login', d, '{workspace}_{title}_{date}', 'My Project'), 'my-project_fix-login_2026-12-18');
  assert.equal(suggestFileBase('Fix login', d, '{workspace}-{date}'), '2026-12-18'); // empty placeholder leaves no stray dash
  assert.equal(suggestFileBase('x', d, 'notes/{date}:{time}'), 'notes-2026-12-18-1432');
  assert.equal(suggestFileBase('x', d, '{TITLE} {Date}'), 'x 2026-12-18');
  assert.equal(suggestFileBase('', d, '{title}'), 'chat-2026-12-18-1432'); // nothing left: a dated default
  assert.equal(DEFAULT_FILE_NAME_TEMPLATE, 'chat-{date}-{time}-{title}');
});

test('system prompt: "add" appends it, "replace" swaps only the built-in role and keeps the functional parts', () => {
  const base = { workspaceFolders: ['E:\\proj'], platform: 'win32', shellLabel: 'pwsh', shellHint: '', rules: 'Use tabs.' };
  const added = buildSystemPrompt({ ...base, mode: 'act', customInstructions: '  Reply in German.  ' });
  assert.match(added, /^You are an expert software engineer working as a coding agent/);
  assert.match(added, /User instructions:\nReply in German\.$/m);

  const replaced = buildSystemPrompt({ ...base, mode: 'act', customInstructions: 'You are Robo, a terse pair programmer.', instructionsMode: 'replace' });
  assert.ok(replaced.startsWith('You are Robo, a terse pair programmer.'));
  assert.ok(!/expert software engineer/.test(replaced));
  assert.ok(!/User instructions:/.test(replaced));
  for (const kept of [/Context management:/, /Environment:/, /Workspace: E:\\proj/, /Rules for this user and project/, /\[Conversation summary\]/]) assert.match(replaced, kept);
  assert.match(buildSystemPrompt({ ...base, mode: 'plan', customInstructions: 'Be brief.', instructionsMode: 'replace' }), /Plan mode: only read-only tools/);
  // An empty prompt never replaces the built-in one.
  assert.match(buildSystemPrompt({ ...base, mode: 'act', customInstructions: '  ', instructionsMode: 'replace' }), /^You are an expert software engineer/);
});

test('icon presets are distinct SVGs inside the 24×24 box; custom images are checked and wrapped', () => {
  const svgs = ICON_PRESETS.map((p) => robotIconSvg(p.id));
  assert.equal(new Set(svgs).size, ICON_PRESETS.length);
  for (const s of svgs) {
    assert.match(s, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*viewBox="0 0 24 24"/);
    // Every number used as a coordinate stays inside the box.
    for (const m of s.matchAll(/(?:cx|cy|x|y)="([\d.]+)"/g)) assert.ok(Number(m[1]) >= 0 && Number(m[1]) <= 24, s);
  }
  assert.match(robotIconSvg('regular', 52), /width="52" height="52"/);
  assert.equal(parseIconChoice('pacman'), 'pacman');
  assert.equal(parseIconChoice('custom'), 'custom');
  assert.equal(parseIconChoice('../x'), 'regular');

  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const wrapped = customIconSvg(png, '.PNG');
  assert.match(wrapped, /<image [^>]*href="data:image\/png;base64,iVBORw0KGgo="/);
  const own = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4" cx="5" cy="5"/></svg>';
  assert.equal(customIconSvg(Buffer.from(own), '.svg'), own);
  assert.throws(() => customIconSvg(Buffer.from('hello'), '.svg'), /not an SVG/);
  assert.throws(() => customIconSvg(png, '.bmp'), /Use an SVG/);
  assert.throws(() => customIconSvg(Buffer.alloc(600 * 1024), '.png'), /larger than 512 KB/);
});

test('pricing: usage reports, listed prices, totals with cached tokens and reported costs, money formatting', () => {
  // Usage reports: OpenAI cached tokens, DeepSeek cache hits, OpenRouter's cost; nonsense is ignored.
  assert.deepEqual(toUsage({ prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } }), {
    promptTokens: 1000,
    completionTokens: 50,
    totalTokens: 1050,
    cachedTokens: 400,
  });
  assert.equal(toUsage({ prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 900 })?.cachedTokens, 100, 'capped at the prompt');
  assert.equal(toUsage({ prompt_tokens: 100, completion_tokens: 5, cost: 0.0021 })?.cost, 0.0021);
  assert.equal(toUsage({ prompt_tokens: 100, completion_tokens: 5, cost: -1 })?.cost, undefined);
  assert.equal(toUsage({ prompt_tokens: 0 }), undefined);

  // Listed prices: OpenRouter (USD per token, as strings) and LiteLLM; -1 or missing means "no price".
  assert.deepEqual(priceFromListing({ pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003' } }), {
    input: 3,
    output: 15,
    cachedInput: 0.3,
  });
  assert.deepEqual(priceFromListing({ model_info: { input_cost_per_token: 1e-7, output_cost_per_token: 4e-7 } }), { input: 0.1, output: 0.4, cachedInput: undefined });
  assert.deepEqual(priceFromListing({ pricing: { prompt: '0', completion: '0' } }), { input: 0, output: 0, cachedInput: undefined });
  assert.equal(priceFromListing({ pricing: { prompt: '-1', completion: '-1' } }), undefined);
  assert.equal(priceFromListing({ id: 'gpt-4o' }), undefined);

  // Typed prices: numbers of 0 or more.
  assert.deepEqual(parsePrice({ input: 2, output: 8, cachedInput: 0.5 }), { input: 2, output: 8, cachedInput: 0.5 });
  assert.equal(parsePrice({ input: -2, output: 8 }), undefined);
  assert.equal(parsePrice({ input: 2 }), undefined);
  assert.equal(parsePrice('2'), undefined);
  assert.equal(parsePrice({ input: 1, output: 1, cachedInput: 'x' })?.cachedInput, undefined);

  // Totals: cached tokens at the cached price; reported costs as reported; models without a price flagged.
  const a = usageKey('cloud', 'big-model');
  const b = usageKey('other', 'mystery');
  let chat = addUsage({}, a, { promptTokens: 1_000_000, completionTokens: 100_000, totalTokens: 0, cachedTokens: 400_000 }, false);
  chat = addUsage(chat, a, { promptTokens: 500, completionTokens: 500, totalTokens: 0, cost: 0.25 }, false);
  const price = { input: 2, output: 10, cachedInput: 0.5 };
  // 600k × $2 + 400k × $0.50 + 100k × $10 = 1.2 + 0.2 + 1.0, plus the reported 0.25.
  let t = totalCost(chat, () => price);
  assert.ok(Math.abs(t.amounts.USD - 2.65) < 1e-9, String(t.amounts.USD));
  assert.equal(t.requests, 2);
  assert.equal(t.cachedTokens, 400_000);
  assert.ok(!t.unpriced && !t.estimated);
  assert.ok(Math.abs(tokensCost(1_000_000, 0, 0, { input: 2, output: 10 }) - 2) < 1e-12, 'no cached price: the input price');
  chat = addUsage(chat, b, { promptTokens: 10, completionTokens: 10, totalTokens: 0 }, true);
  t = totalCost(chat, (k) => (k === a ? price : undefined));
  assert.ok(t.unpriced && t.estimated);
  assert.ok(Math.abs(t.amounts.USD - 2.65) < 1e-9);
  // A model whose every request had a reported cost needs no price.
  assert.ok(!totalCost(addUsage({}, b, { promptTokens: 10, completionTokens: 1, totalTokens: 0, cost: 0 }, false), () => undefined).unpriced);

  // Stored usage is checked when it is read back.
  assert.deepEqual(parseUsage(JSON.parse(JSON.stringify(chat))), chat);
  assert.deepEqual(parseUsage({ 'no-separator': { requests: 1 } }), {});
  assert.equal(parseUsage({ 'p::m': { requests: -3, inputTokens: 'x' } })['p::m'].requests, 0);
  assert.deepEqual(parseUsage('junk'), {});

  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.004213), '$0.0042');
  assert.equal(formatUsd(0.00000123), '<$0.0001');
  assert.equal(formatUsd(1.234), '$1.23');
  assert.equal(formatUsd(12345.6), '$12,346');
});

test('currencies: prices in any currency, totals per currency, conversion with the user\'s exchange rates, formatting', () => {
  // Codes and rates are checked; US dollars are the default and are not stored with a price.
  assert.equal(parseCurrency(' cny '), 'CNY');
  assert.equal(parseCurrency('yuan'), undefined);
  assert.equal(parseCurrency(5), undefined);
  assert.deepEqual(parseRates({ cny: 7.1, JPY: 150, EUR: 0, GBP: -1, XX: 3, USD: 2, KRW: 'x' }), { CNY: 7.1, JPY: 150 });
  assert.deepEqual(parseRates([1, 2]), {});
  assert.deepEqual(parsePrice({ input: 2, output: 8, currency: 'cny' }), { input: 2, output: 8, currency: 'CNY' });
  assert.equal(parsePrice({ input: 2, output: 8, currency: 'USD' })?.currency, undefined);
  assert.equal(parsePrice({ input: 2, output: 8, currency: 'dollars' }), undefined);

  // One model priced in yuan, one with a US-dollar price, and a cost OpenRouter reported in US dollars.
  const cny = usageKey('deepseek-cn', 'deepseek-chat');
  const usd = usageKey('openrouter', 'some-model');
  let chat = addUsage({}, cny, { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 0 }, false);
  chat = addUsage(chat, usd, { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 0 }, false);
  chat = addUsage(chat, usd, { promptTokens: 10, completionTokens: 10, totalTokens: 0, cost: 0.5 }, false);
  const prices: Record<string, { input: number; output: number; currency?: string }> = {
    [cny]: { input: 2, output: 8, currency: 'CNY' }, // ¥2 + ¥8
    [usd]: { input: 1, output: 4 }, // $1
  };
  const t = totalCost(chat, (k) => prices[k]);
  assert.deepEqual(t.amounts, { CNY: 10, USD: 1.5 });

  // Without rates the amounts are shown side by side, and the missing rate is named.
  let c = convertAmounts(t.amounts, 'CNY', {});
  assert.equal(c.amount, 10);
  assert.deepEqual(c.unconverted, { USD: 1.5 });
  assert.deepEqual(c.missingRates, ['CNY']);
  assert.equal(formatConverted(c), 'CN¥10.00 + $1.50');
  // With 1 USD = 7 CNY: one total in yuan…
  c = convertAmounts(t.amounts, 'CNY', { CNY: 7 });
  assert.ok(Math.abs(c.amount - 20.5) < 1e-9);
  assert.deepEqual(c.missingRates, []);
  assert.equal(formatConverted(c), 'CN¥20.50');
  // …or in US dollars, or in yen (via the dollar, so both rates are needed).
  assert.equal(formatConverted(convertAmounts(t.amounts, 'USD', { CNY: 8 })), '$2.75');
  c = convertAmounts(t.amounts, 'JPY', { CNY: 8 });
  assert.deepEqual(c.missingRates, ['JPY']);
  assert.equal(formatConverted(convertAmounts(t.amounts, 'JPY', { CNY: 8, JPY: 150 })), '¥413');
  // A chat priced only in yuan and shown in yuan needs no rate at all; free models need none either.
  assert.deepEqual(convertAmounts({ CNY: 3 }, 'CNY', {}).missingRates, []);
  assert.deepEqual(convertAmounts({ USD: 0 }, 'EUR', {}), { currency: 'EUR', amount: 0, unconverted: {}, missingRates: [] });
  assert.equal(formatConverted(convertAmounts({ USD: 0 }, 'EUR', {})), '€0.00');

  // Formatting follows each currency's usual decimals; small amounts keep two significant digits.
  assert.equal(formatMoney(8.5, 'CNY'), 'CN¥8.50');
  assert.equal(formatMoney(63.4, 'JPY'), '¥63');
  assert.equal(formatMoney(0.6, 'JPY'), '¥0.6');
  assert.equal(formatMoney(0.001, 'JPY'), '<¥0.01');
  assert.equal(formatMoney(1234.5, 'EUR'), '€1,235');
  assert.equal(formatMoney(1500, 'KRW'), '₩1,500');
  assert.equal(formatMoney(0.0042, 'GBP'), '£0.0042');
  assert.equal(formatMoney(2, 'usd'), '$2.00');
});
