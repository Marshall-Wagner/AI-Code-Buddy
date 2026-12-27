/** Checking UIs: test reports, the hidden-browser page check, app inspection (Android and Windows) and screenshots. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { tempDir } from './tempDirs';
import { AddressInfo } from 'node:net';
import { decodePng, encodePng, pngSize, scaleRgb, screenshotImages } from '../agent/png';
import { findReports, looksLikeTestCommand, parseJUnit, summarizeReports, testReportNote } from '../agent/testReports';
import { checkPage, findBrowser, parseAction } from '../agent/browserCheck';
import { adbInputText, describeUiNodes, findAdb, inspectWindow, parseAdbDevices, parseAndroidAction, parseUiDump } from '../agent/appInspect';

const signal = new AbortController().signal;

// ---------------------------------------------------------------------------------------------
// Screenshots

test('PNG: decode, shrink and encode keep the picture; screenshots get a version for the model and a thumbnail', () => {
  // A 200×100 picture: left half red, right half blue.
  const width = 200;
  const height = 100;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      if (x < 100) data[o] = 255;
      else data[o + 2] = 255;
    }
  }
  const png = encodePng({ width, height, data });
  assert.deepEqual(pngSize(png), { width, height });
  const back = decodePng(png)!;
  assert.equal(back.width, width);
  assert.deepEqual([...back.data.slice(0, 3)], [255, 0, 0]);
  assert.deepEqual([...back.data.slice((width - 1) * 3, width * 3)], [0, 0, 255]);

  const small = scaleRgb(back, 50);
  assert.deepEqual([small.width, small.height], [50, 25]);
  assert.deepEqual([...small.data.slice(0, 3)], [255, 0, 0]);
  assert.deepEqual([...small.data.slice(49 * 3, 50 * 3)], [0, 0, 255]);

  const images = screenshotImages(png, 'Screenshot of a test', 120, 40);
  const model = Buffer.from(images.dataUrl.split(',')[1], 'base64');
  const thumb = Buffer.from(images.thumb.split(',')[1], 'base64');
  assert.deepEqual(pngSize(model), { width: 120, height: 60 });
  assert.deepEqual(pngSize(thumb), { width: 40, height: 20 });
  assert.equal(images.name, 'Screenshot of a test');
  // Not a PNG it understands: passed on as it is.
  assert.equal(decodePng(Buffer.from('not a png')), undefined);
});

// ---------------------------------------------------------------------------------------------
// Test reports

const GRADLE_REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="com.example.CalculatorTest" tests="3" skipped="1" failures="1" errors="0">
  <testcase name="adds" classname="com.example.CalculatorTest" time="0.01"/>
  <testcase name="divides" classname="com.example.CalculatorTest" time="0.02">
    <failure message="org.opentest4j.AssertionFailedError: expected: &lt;2&gt; but was: &lt;3&gt;" type="org.opentest4j.AssertionFailedError"><![CDATA[org.opentest4j.AssertionFailedError: expected: <2> but was: <3>
	at org.junit.jupiter.api.AssertionUtils.fail(AssertionUtils.java:151)
	at com.example.CalculatorTest.divides(CalculatorTest.kt:21)
	at java.base/java.lang.reflect.Method.invoke(Method.java:580)
]]></failure>
  </testcase>
  <testcase name="later" classname="com.example.CalculatorTest"><skipped/></testcase>
</testsuite>`;

const JEST_REPORT = `<testsuites name="jest tests">
  <testsuite name="cart.test.ts">
    <testcase classname="cart adds items" name="cart adds items"/>
    <testcase classname="cart totals" name="cart totals"><error message="TypeError: total is not a function">TypeError: total is not a function
    at Object.&lt;anonymous&gt; (src/cart.test.ts:12:5)
    at node_modules/jest-circus/build/run.js:1:1</error></testcase>
  </testsuite>
</testsuites>`;

test('JUnit reports: failures with their message and the project\'s stack lines; all passed in one line', () => {
  const gradle = parseJUnit(GRADLE_REPORT, '/p/app/build/test-results/test/TEST-com.example.CalculatorTest.xml');
  assert.deepEqual(gradle.cases.map((c) => c.status), ['passed', 'failed', 'skipped']);
  assert.equal(gradle.cases[1].message, 'org.opentest4j.AssertionFailedError: expected: <2> but was: <3>');
  const jest = parseJUnit(JEST_REPORT, '/p/junit.xml');
  assert.equal(jest.cases[1].status, 'error');
  assert.equal(jest.cases[1].suite, 'cart.test.ts');

  const summary = summarizeReports([gradle, jest], '/p');
  assert.match(summary, /^Test reports written by this command \(2 files in app\/build\/test-results\/test, \.\): 5 tests, 2 failed, 1 skipped\.\nFailed:/);
  assert.match(summary, /- CalculatorTest > divides: org\.opentest4j\.AssertionFailedError: expected: <2> but was: <3>\n {4}at com\.example\.CalculatorTest\.divides\(CalculatorTest\.kt:21\)/);
  assert.doesNotMatch(summary, /AssertionUtils|reflect\.Method|jest-circus/, 'framework lines are left out');
  assert.match(summary, /- cart totals > cart totals \(error\): TypeError: total is not a function\n {4}at Object\.<anonymous> \(src\/cart\.test\.ts:12:5\)/);

  assert.equal(summarizeReports([parseJUnit('<testsuite name="s"><testcase name="a"/><testcase name="b"/></testsuite>', '/p/r.xml')], '/p'), 'Test reports written by this command (1 file in .): 2 tests, all passed.');
  assert.equal(summarizeReports([], '/p'), '');

  for (const c of ['./gradlew test', 'gradlew.bat connectedAndroidTest', 'mvn -q verify', 'npm test', 'npx playwright test', 'pytest --junitxml=r.xml', 'gradle build']) assert.ok(looksLikeTestCommand(c), c);
  for (const c of ['npm install', 'git status', 'ls build']) assert.ok(!looksLikeTestCommand(c), c);
});

test('only reports written by the command are found, not older ones or ones in node_modules', async () => {
  const root = tempDir('acb-reports-');
  const write = (rel: string, body: string, ageMs = 0) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    if (ageMs) fs.utimesSync(file, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs));
  };
  write('app/build/test-results/old/TEST-Old.xml', GRADLE_REPORT, 60 * 60_000);
  const since = Date.now() - 1000;
  write('app/build/test-results/testDebugUnitTest/TEST-New.xml', GRADLE_REPORT);
  write('node_modules/pkg/test-results/junit.xml', GRADLE_REPORT);
  write('app/build/intermediates/res/values/test.xml', '<resources/>');
  write('app/src/main/res/layout/main.xml', '<LinearLayout/>');
  const found = (await findReports(root, since)).map((f) => path.relative(root, f).split(path.sep).join('/'));
  assert.deepEqual(found, ['app/build/test-results/testDebugUnitTest/TEST-New.xml']);
  assert.match(await testReportNote(root, since), /3 tests, 1 failed, 1 skipped/);
  assert.equal(await testReportNote(root, Date.now() + 60_000), '');
});

// ---------------------------------------------------------------------------------------------
// The page check

test('page steps are read from plain text; mistakes say how to write them', () => {
  assert.deepEqual(parseAction('click text=Add item'), { kind: 'click', target: 'text=Add item', raw: 'click text=Add item' });
  assert.deepEqual(parseAction('fill #name | Alice Smith'), { kind: 'fill', target: '#name', text: 'Alice Smith', raw: 'fill #name | Alice Smith' });
  assert.deepEqual(parseAction('select #size | Large'), { kind: 'select', target: '#size', text: 'Large', raw: 'select #size | Large' });
  assert.deepEqual(parseAction('wait 2s'), { kind: 'wait', ms: 2000, raw: 'wait 2s' });
  assert.deepEqual(parseAction('wait 99999'), { kind: 'wait', ms: 10_000, raw: 'wait 99999' });
  assert.deepEqual(parseAction('wait_for Saved'), { kind: 'wait_for', text: 'Saved', raw: 'wait_for Saved' });
  assert.deepEqual(parseAction('goto /cart'), { kind: 'goto', url: '/cart', raw: 'goto /cart' });
  assert.throws(() => parseAction('fill #name Alice'), /"fill <selector or text=Label> \| <text>"/);
  assert.throws(() => parseAction('hover #menu'), /unknown step/);

  const exists = (p: string) => p.includes('Edge');
  assert.equal(
    findBrowser('', 'win32', { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' }, exists)?.path,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  );
  assert.equal(findBrowser('', 'win32', {}, () => false), undefined);
  assert.equal(findBrowser('C:\\tools\\chrome.exe', 'win32', {}, () => true)?.name, 'Google Chrome');
});

let pageServer: http.Server;
let pageBase = '';
const SHOP = `<!doctype html><html><head><title>Shop</title></head><body>
<h1>Shopping list</h1>
<label for="item">Item name</label><input id="item">
<button id="add" onclick="add()">Add item</button>
<ul id="list"></ul>
<script>
function add() { const li = document.createElement('li'); li.textContent = document.getElementById('item').value; document.getElementById('list').append(li); fetch('/api/save', { method: 'POST' }); }
console.error('Something went wrong');
setTimeout(() => { null.boom(); }, 10);
</script></body></html>`;

before(async () => {
  pageServer = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.end(SHOP);
    } else if (req.url === '/api/save') {
      res.statusCode = 500;
      res.end('no');
    } else {
      res.statusCode = 404;
      res.end('missing');
    }
  });
  await new Promise<void>((r) => pageServer.listen(0, '127.0.0.1', r));
  pageBase = `http://127.0.0.1:${(pageServer.address() as AddressInfo).port}`;
});

after(() => {
  pageServer.closeAllConnections();
  pageServer.close();
});

const browser = findBrowser('');

test('the page check runs the page in a hidden browser: errors, failed requests, steps, controls, text and a screenshot', { skip: !browser && 'no Edge or Chrome installed' }, async () => {
  const r = await checkPage({
    url: `${pageBase}/`,
    actions: ['fill text=Item name | Milk', 'click text=Add item', 'wait_for Milk'].map(parseAction),
    screenshot: true,
    browser: browser!,
    timeoutMs: 15_000,
    signal,
    maxTextChars: 2000,
    blockLocalNetwork: false,
  });
  assert.match(r.report, /^Opened http:\/\/127\.0\.0\.1:\d+\/ \(HTTP 200\) in a hidden /);
  assert.match(r.report, /\nTitle: Shop\n/);
  assert.match(r.report, /1\. fill text=Item name \| Milk: filled input text "Item name"\n2\. click text=Add item: clicked button "Add item"\n3\. wait_for Milk: appeared after/);
  assert.match(r.report, /Errors in the page \(1\):\n- TypeError: Cannot read properties of null \(reading 'boom'\)/);
  assert.match(r.report, /- error: Something went wrong/);
  assert.match(r.report, /Failed requests \(1\):\n- POST http:\/\/127\.0\.0\.1:\d+\/api\/save: HTTP 500/);
  assert.match(r.report, /- input text "Item name" \(#item\) \[value "Milk"\]/);
  assert.match(r.report, /Visible text:\nShopping list[\s\S]*Milk/);
  assert.ok(r.screenshot && pngSize(r.screenshot)?.width === 1280);

  // A step that fails ends the steps.
  const failed = await checkPage({ url: `${pageBase}/`, actions: ['click #nope', 'click #add'].map(parseAction), screenshot: false, browser: browser!, timeoutMs: 10_000, signal, maxTextChars: 500, blockLocalNetwork: false });
  assert.match(failed.report, /1\. click #nope: not done: no element matches\n\(The remaining 1 step were not done\.\)/);

  // A public page may not reach this computer: with that protection on, a local address is not loaded at all.
  const blocked = await checkPage({ url: `${pageBase}/`, actions: [], screenshot: false, browser: browser!, timeoutMs: 10_000, signal, maxTextChars: 500, blockLocalNetwork: true });
  assert.match(blocked.report, /^Could not open .*ERR_BLOCKED_BY_CLIENT/);

  // Nothing listening (on an ordinary port: browsers refuse some low ones outright).
  const closed = http.createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise((r) => closed.close(r));
  const refused = await checkPage({ url: `http://127.0.0.1:${closedPort}/`, actions: [], screenshot: false, browser: browser!, timeoutMs: 10_000, signal, maxTextChars: 500, blockLocalNetwork: false });
  assert.match(refused.report, /ERR_CONNECTION_REFUSED[\s\S]*is the server running/);
});

// ---------------------------------------------------------------------------------------------
// Android

const UI_DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.shop" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focused="false" scrollable="false" password="false" bounds="[0,0][1080,2400]">
<node index="0" text="Shopping list" resource-id="com.example.shop:id/title" class="android.widget.TextView" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focused="false" scrollable="false" password="false" bounds="[40,100][1040,200]" />
<node index="1" text="Milk &amp; eggs" resource-id="com.example.shop:id/item_input" class="android.widget.EditText" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focused="true" scrollable="false" password="false" bounds="[40,250][1040,350]" />
<node index="2" text="" resource-id="com.example.shop:id/add_button" class="android.widget.ImageButton" content-desc="Add" checkable="false" checked="false" clickable="true" enabled="true" focused="false" scrollable="false" password="false" bounds="[900,400][1040,540]" />
<node index="3" text="Urgent" resource-id="" class="android.widget.CheckBox" content-desc="" checkable="true" checked="true" clickable="true" enabled="false" focused="false" scrollable="false" password="false" bounds="[40,400][400,500]" />
<node index="4" text="" resource-id="" class="android.view.View" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focused="false" scrollable="false" password="false" bounds="[0,0][10,10]" />
</node></hierarchy>`;

test('Android: devices, the screen dump, steps and typed text are read and written the way adb needs them', () => {
  const devices = parseAdbDevices('List of devices attached\nemulator-5554          device product:sdk_gphone64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1\nR58M12345    unauthorized usb:1-1 transport_id:2\n\n');
  assert.deepEqual(devices, [
    { serial: 'emulator-5554', state: 'device', model: 'sdk_gphone64_x86_64' },
    { serial: 'R58M12345', state: 'unauthorized', model: undefined },
  ]);

  const nodes = parseUiDump(UI_DUMP);
  assert.equal(nodes.length, 6);
  assert.equal(nodes[2].text, 'Milk & eggs');
  assert.deepEqual([nodes[3].x, nodes[3].y], [970, 470]);
  assert.deepEqual(describeUiNodes(nodes), [
    '- TextView "Shopping list" (id title) at 540,150',
    '- EditText "Milk & eggs" (id item_input, clickable, focused) at 540,300',
    '- ImageButton "Add" (id add_button, clickable) at 970,470',
    '- CheckBox "Urgent" (clickable, checked, disabled) at 220,450',
  ]);

  assert.deepEqual(parseAndroidAction('tap text=Add'), { kind: 'tap', by: 'text', value: 'Add', raw: 'tap text=Add' });
  assert.deepEqual(parseAndroidAction('tap id=add_button'), { kind: 'tap', by: 'id', value: 'add_button', raw: 'tap id=add_button' });
  assert.deepEqual(parseAndroidAction('tap 540, 1200'), { kind: 'tap', by: 'point', value: '540, 1200', x: 540, y: 1200, raw: 'tap 540, 1200' });
  assert.deepEqual(parseAndroidAction('key back'), { kind: 'key', code: 4, name: 'BACK', raw: 'key back' });
  assert.deepEqual(parseAndroidAction('swipe 500,1500 500,500'), { kind: 'swipe', x1: 500, y1: 1500, x2: 500, y2: 500, ms: 300, raw: 'swipe 500,1500 500,500' });
  assert.deepEqual(parseAndroidAction('launch com.example.shop'), { kind: 'launch', pkg: 'com.example.shop', raw: 'launch com.example.shop' });
  assert.throws(() => parseAndroidAction('launch rm -rf /'), /package name/);
  assert.throws(() => parseAndroidAction('key SELFDESTRUCT'), /unknown key/);

  assert.equal(adbInputText('Milk & eggs (2)'), 'Milk%s\\&%seggs%s\\(2\\)');
  assert.equal(adbInputText("it's $5; ok"), "it\\'s%s\\$5\\;%sok");
  assert.throws(() => adbInputText('Café'), /plain ASCII/);

  const sep = path.sep;
  const sdk = findAdb('', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PATH: '' }, 'win32', (p) => p === 'C:\\Users\\me\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe');
  assert.equal(sdk, 'C:\\Users\\me\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe');
  assert.equal(findAdb('', { HOME: '/home/me', PATH: '/usr/bin:/opt/tools' }, 'linux', (p) => p === '/opt/tools/adb'), '/opt/tools/adb');
  assert.equal(findAdb('', {}, 'linux', () => false), undefined);
  assert.ok(sep);
});

// ---------------------------------------------------------------------------------------------
// Windows

test('Windows: a window is found by its title; its controls are listed and only it is pictured', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  // A small window of its own, off-screen and without taking the focus, that closes by itself.
  const title = `AI Code Buddy test window ${Date.now().toString(36)}`;
  const script = path.join(tempDir('acb-window-'), 'window.ps1');
  fs.writeFileSync(
    script,
    [
      'param([string]$Title)',
      'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
      "Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition 'using System.Windows.Forms; public class QuietForm : Form { protected override bool ShowWithoutActivation { get { return true; } } }'",
      '$f = New-Object QuietForm; $f.Text = $Title; $f.StartPosition = "Manual"; $f.Location = New-Object System.Drawing.Point(-3000, -3000); $f.Size = New-Object System.Drawing.Size(360, 200); $f.ShowInTaskbar = $false',
      '$b = New-Object System.Windows.Forms.Button; $b.Text = "Add item"; $b.Location = New-Object System.Drawing.Point(20, 60); $b.Size = New-Object System.Drawing.Size(120, 30)',
      '$t = New-Object System.Windows.Forms.TextBox; $t.Text = "Milk"; $t.Location = New-Object System.Drawing.Point(20, 20)',
      '$f.Controls.AddRange(@($b, $t))',
      '$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = 30000; $timer.add_Tick({ $f.Close() }); $timer.Start()',
      '[System.Windows.Forms.Application]::Run($f)',
    ].join('\n'),
  );
  const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const win = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Title', title], { stdio: 'ignore' });
  try {
    let r: Awaited<ReturnType<typeof inspectWindow>> | undefined;
    for (let i = 0; i < 20 && !r?.report.startsWith('Window '); i++) {
      await new Promise((ok) => setTimeout(ok, 500));
      r = await inspectWindow({ match: title, screenshot: true, signal });
    }
    assert.match(r!.report.split('\n')[0], new RegExp(`^Window "${title}" \\(powershell, process \\d+\\)\\.$`));
    assert.match(r!.report, /"Add item"/);
    assert.match(r!.report, /"Milk"/);
    // The window is 360×200 with its invisible resize borders; the picture shows only the visible frame.
    const size = pngSize(r!.screenshot!)!;
    assert.ok(size.width > 330 && size.width < 360 && size.height > 180 && size.height < 200, JSON.stringify(size));
    const missing = await inspectWindow({ match: `no window ${Date.now()}`, screenshot: false, signal });
    assert.match(missing.report.split('\n')[0], /^No open window has "no window \d+" in its title or as its program name\. Open windows:$/);
  } finally {
    win.kill();
  }
});
