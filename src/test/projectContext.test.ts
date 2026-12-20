import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadProjectContext, parseSkill, readSkill } from '../agent/projectContext';

function tempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'la-home-'));
  const write = (base: string, rel: string, text: string) => {
    const p = path.join(base, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  return { root, home, write };
}

test('rules come from the home folder always and from the project only when trusted', async () => {
  const { root, home, write } = tempDirs();
  write(home, '.ai-code-buddy/rules/me.md', 'Answer in English. GLOBALRULE');
  write(root, 'AGENTS.md', 'Run tests with npm test. AGENTSRULE');
  write(root, '.clinerules/style.md', 'Use tabs. CLINERULE');
  write(root, '.clinerules/notes.bin', 'ignored');
  write(root, '.ai-code-buddy/rules/extra.md', 'Prefer small commits. EXTRARULE');

  const trusted = await loadProjectContext({ root, home, trusted: true, maxRuleChars: 10000 });
  assert.deepEqual(
    trusted.rules.map((r) => r.label),
    ['~/.ai-code-buddy/rules/me.md', 'AGENTS.md', '.clinerules/style.md', '.ai-code-buddy/rules/extra.md'],
  );
  for (const token of ['GLOBALRULE', 'AGENTSRULE', 'CLINERULE', 'EXTRARULE']) assert.match(trusted.rulesText, new RegExp(token));
  assert.match(trusted.rulesText, /^## ~\/\.ai-code-buddy\/rules\/me\.md\n/);

  const untrusted = await loadProjectContext({ root, home, trusted: false, maxRuleChars: 10000 });
  assert.deepEqual(untrusted.rules.map((r) => r.scope), ['global']);
  assert.doesNotMatch(untrusted.rulesText, /AGENTSRULE/);

  const off = await loadProjectContext({ root, home, trusted: true, projectRules: false, maxRuleChars: 10000 });
  assert.equal(off.rules.length, 1);

  // A .clinerules *file* (Cline's single-file form) also works.
  const single = tempDirs();
  single.write(single.root, '.clinerules', 'Single file rules. SINGLE');
  const s = await loadProjectContext({ root: single.root, home: single.home, trusted: true, maxRuleChars: 10000 });
  assert.match(s.rulesText, /## \.clinerules\nSingle file rules\. SINGLE/);
});

test('rules are cut off at the budget', async () => {
  const { root, home, write } = tempDirs();
  write(root, 'AGENTS.md', 'x'.repeat(5000));
  write(root, '.clinerules/later.md', 'never included');
  const ctx = await loadProjectContext({ root, home, trusted: true, maxRuleChars: 1000 });
  assert.equal(ctx.rulesTruncated, true);
  assert.ok(ctx.rulesText.length < 1100);
  assert.doesNotMatch(ctx.rulesText, /never included/);
});

test('skills: frontmatter, project overrides global, untrusted folders get only global skills', async () => {
  const { root, home, write } = tempDirs();
  write(home, '.ai-code-buddy/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Global deploy steps\n---\nGLOBAL BODY');
  write(home, '.ai-code-buddy/skills/review/SKILL.md', '---\nname: review\ndescription: "Review checklist"\n---\nReview body');
  write(root, '.ai-code-buddy/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Project deploy steps\n---\n# Deploy\nPROJECT BODY');
  write(root, '.ai-code-buddy/skills/deploy/checklist.md', 'CHECKLIST');
  write(root, '.claude/skills/migrate/SKILL.md', '# Migrations\nHow to write a database migration.');

  const ctx = await loadProjectContext({ root, home, trusted: true, maxRuleChars: 1000 });
  const byName = Object.fromEntries(ctx.skills.map((s) => [s.name, s]));
  assert.equal(byName.deploy.description, 'Project deploy steps');
  assert.equal(byName.deploy.scope, 'project');
  assert.equal(byName.review.description, 'Review checklist');
  assert.equal(byName.migrate.description, 'Migrations How to write a database migration.', 'falls back to the first paragraph');

  const body = await readSkill(byName.deploy, undefined, 5000);
  assert.match(body, /PROJECT BODY/);
  assert.doesNotMatch(body, /^---/m);
  assert.match(body, /- checklist\.md/);
  assert.match(await readSkill(byName.deploy, 'checklist.md', 5000), /CHECKLIST/);
  await assert.rejects(readSkill(byName.deploy, '../../../AGENTS.md', 5000), /inside the skill folder/);

  const untrusted = await loadProjectContext({ root, home, trusted: false, maxRuleChars: 1000 });
  assert.deepEqual(untrusted.skills.map((s) => `${s.name}:${s.scope}`).sort(), ['deploy:global', 'review:global']);
});

test('parseSkill without frontmatter', () => {
  const s = parseSkill('Just some text\n\nmore', 'folder-name');
  assert.equal(s.name, 'folder-name');
  assert.equal(s.description, 'Just some text');
});

test('settings a repository must not control are user-only, and untrusted folders are supported in limited mode', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
  const props = pkg.contributes.configuration.properties;
  for (const key of [
    'aiCodeBuddy.autoApprove.readOnly',
    'aiCodeBuddy.autoApprove.fileEdits',
    'aiCodeBuddy.autoApprove.commands',
    'aiCodeBuddy.commandShell',
    'aiCodeBuddy.windowsPathGuard',
    'aiCodeBuddy.sessionNotesFile',
    'aiCodeBuddy.showDiffBeforeEdits',
  ]) {
    assert.equal(props[key].scope, 'application', key);
  }
  assert.equal(pkg.capabilities.untrustedWorkspaces.supported, 'limited');
  assert.ok(pkg.capabilities.untrustedWorkspaces.restrictedConfigurations.includes('aiCodeBuddy.customInstructions'));
});

test('folders from before version 1.0 (.local-agent) are read where no .ai-code-buddy folder exists, never both', async () => {
  const { root, home, write } = tempDirs();
  write(home, '.local-agent/rules/old.md', 'OLDHOMERULE');
  write(home, '.local-agent/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Old global deploy\n---\nOLD');
  write(root, '.local-agent/rules/old.md', 'OLDPROJECTRULE');
  let ctx = await loadProjectContext({ root, home, trusted: true, maxRuleChars: 10000 });
  assert.deepEqual(
    ctx.rules.map((r) => r.label),
    ['~/.local-agent/rules/old.md', '.local-agent/rules/old.md'],
  );
  assert.equal(ctx.skills[0].description, 'Old global deploy');

  // Once the new folder exists, only it is read.
  write(home, '.ai-code-buddy/rules/new.md', 'NEWHOMERULE');
  write(root, '.ai-code-buddy/rules/new.md', 'NEWPROJECTRULE');
  ctx = await loadProjectContext({ root, home, trusted: true, maxRuleChars: 10000 });
  assert.deepEqual(
    ctx.rules.map((r) => r.label),
    ['~/.ai-code-buddy/rules/new.md', '.ai-code-buddy/rules/new.md'],
  );
  assert.doesNotMatch(ctx.rulesText, /OLD/);
  assert.equal(ctx.skills.length, 0, 'the old skills folder is no longer read either');
});
