import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyToolOutcome, MistakeTracker } from '../agent/mistakes';
import { analyzePathChange, parseRegQuery, pathModifyingCommand, PathSnapshot } from '../agent/pathGuard';

const obs = (name: string, output: string, args = '{}') => ({ name, args, output });

test('mistake classification separates real mistakes from legitimate failures', () => {
  assert.equal(classifyToolOutcome(obs('read_file', 'Error: the arguments for read_file are not valid JSON (x)')), 'invalid-arguments');
  assert.equal(classifyToolOutcome(obs('read_flie', 'Error: Unknown tool "read_flie". Available tools: ...')), 'unknown-tool');
  assert.equal(classifyToolOutcome(obs('replace_in_file', 'Error: old_text was not found in a.ts. It must match...')), 'edit-mismatch');
  assert.equal(classifyToolOutcome(obs('read_file', 'Error: File not found: src/mian.ts')), 'path-typo');
  assert.equal(
    classifyToolOutcome(obs('run_command', "Exit code: 1\nThe token '&&' is not a valid statement separator in this version.")),
    'command-error',
  );
  assert.equal(classifyToolOutcome(obs('run_command', "Exit code: 1\n'npx' is not recognized as an internal or external command")), 'command-error');
  // A failing test run is part of the work, not a mistake.
  assert.equal(classifyToolOutcome(obs('run_command', 'Exit code: 1\n3 tests failed')), undefined);
  assert.equal(classifyToolOutcome(obs('read_file', 'src/a.ts (10 lines)\n...')), undefined);
  assert.equal(classifyToolOutcome({ ...obs('write_file', 'Updated a.ts'), newProblems: 2 }), 'new-problems');
  assert.equal(classifyToolOutcome({ ...obs('run_command', 'Exit code: 0'), pathDamage: 'PATH damaged' }), 'path-damage');
  assert.equal(classifyToolOutcome({ ...obs('write_file', 'The user declined'), rejected: true }), undefined);
});

test('mistake tracker: streaks, resets, repeats and PATH damage', () => {
  const t = new MistakeTracker(3);
  t.observe(obs('read_file', 'Error: File not found: a'));
  t.observe(obs('read_file', 'Error: File not found: b'));
  t.observe(obs('read_file', 'a.ts (3 lines)\nok')); // success resets
  t.observe(obs('read_file', 'Error: File not found: c'));
  assert.equal(t.shouldFallBack, false);
  t.observe(obs('run_command', 'Exit code: 1\n2 tests failed')); // neutral: neither counts nor resets
  t.observe(obs('read_file', 'Error: File not found: d', '{"path":"d"}'));
  assert.equal(t.shouldFallBack, false, 'two in a row so far');
  t.observe(obs('read_file', 'Error: File not found: e', '{"path":"e"}'));
  assert.equal(t.shouldFallBack, true);

  const repeat = new MistakeTracker(3);
  repeat.observe(obs('read_file', 'Error: File not found: x', '{"path":"x"}'));
  assert.equal(repeat.observe(obs('read_file', 'Error: File not found: x', '{ "path": "x" }')), 'repeated-call');
  assert.equal(repeat.shouldFallBack, true);
  assert.match(repeat.recoveryPrompt(), /Automatic recovery[\s\S]*repeated the same failing action/);

  const path = new MistakeTracker(10);
  path.observe({ ...obs('run_command', 'Exit code: 0'), pathDamage: 'The user PATH changed' });
  assert.equal(path.shouldFallBack, true);
  assert.match(path.recoveryPrompt(), /do not modify the persistent PATH/);
});

test('reg query output is parsed', () => {
  const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\Program Files\\Git\\cmd;%USERPROFILE%\\bin\r\n\r\n';
  assert.deepEqual(parseRegQuery(out), { type: 'REG_EXPAND_SZ', value: 'C:\\Program Files\\Git\\cmd;%USERPROFILE%\\bin' });
  assert.deepEqual(parseRegQuery('\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    \r\n\r\n'), { type: 'REG_SZ', value: '' });
  assert.equal(parseRegQuery('ERROR: The system was unable to find the specified registry key or value.'), undefined);
});

test('PATH changes: harmless additions vs damage', () => {
  const machine = { type: 'REG_EXPAND_SZ', value: 'C:\\Windows\\system32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Program Files\\nodejs;C:\\Program Files\\Git\\cmd;C:\\Python314' };
  const user = { type: 'REG_EXPAND_SZ', value: 'C:\\Users\\me\\bin;C:\\Users\\me\\.cargo\\bin;C:\\Users\\me\\AppData\\Roaming\\npm;C:\\Tools' };
  const before: PathSnapshot = { user, machine };
  const user2 = (value: string): PathSnapshot => ({ machine, user: { type: 'REG_EXPAND_SZ', value } });

  const added = analyzePathChange(before, user2(`${user.value};C:\\NewTool`));
  assert.equal(added.length, 1);
  assert.equal(added[0].damaged, false);
  assert.deepEqual(added[0].added, ['C:\\NewTool']);

  assert.equal(analyzePathChange(before, before).length, 0);
  assert.match(analyzePathChange(before, user2(`%PATH%;C:\\NewTool`))[0].reasons.join(), /literal %PATH%/);
  // setx "%PATH%;x": the system PATH gets copied into the user PATH.
  assert.match(analyzePathChange(before, user2(`${machine.value};${user.value};C:\\NewTool`))[0].reasons.join(), /copied/);
  const long = { machine, user: { type: 'REG_SZ', value: 'C:\\a;'.repeat(300) } };
  assert.match(analyzePathChange(long, { machine, user: { type: 'REG_SZ', value: 'C:\\b;'.repeat(300).slice(0, 1024) } })[0].reasons.join(), /1024/);
  assert.match(analyzePathChange(before, user2('C:\\Tools'))[0].reasons.join(), /3 existing entries were removed/);
  assert.match(analyzePathChange(before, user2(''))[0].reasons.join(), /emptied/);
});

test('commands that permanently change PATH are recognized; session-only changes are not', () => {
  assert.ok(pathModifyingCommand('setx PATH "%PATH%;C:\\x"'));
  assert.ok(pathModifyingCommand('setx /M Path "C:\\x"'));
  assert.ok(pathModifyingCommand("[Environment]::SetEnvironmentVariable('Path', $p, 'User')"));
  assert.ok(pathModifyingCommand('reg add HKCU\\Environment /v Path /d x /f'));
  assert.ok(pathModifyingCommand("Set-ItemProperty -Path 'HKCU:\\Environment' -Name Path -Value x"));
  assert.ok(pathModifyingCommand('setx JAVA_HOME C:\\jdk'));
  assert.equal(pathModifyingCommand('$env:PATH = "C:\\x;" + $env:PATH; node -v'), undefined);
  assert.equal(pathModifyingCommand('set PATH=C:\\x;%PATH% && node -v'), undefined);
  assert.equal(pathModifyingCommand('export PATH="$HOME/bin:$PATH"'), undefined);
  assert.equal(pathModifyingCommand('npm test'), undefined);
});
