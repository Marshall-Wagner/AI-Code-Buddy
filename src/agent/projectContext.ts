/**
 * Rules (instructions added to every request) and skills (how-tos the model loads on demand) from the
 * user's home folder and, in trusted workspaces only, from the project.
 *
 *   Rules:  ~/.ai-code-buddy/rules/*.md            (always: written by the user)
 *           AGENTS.md, .clinerules (file or folder), .ai-code-buddy/rules/*.md   (project, trusted folders only)
 *   Skills: ~/.ai-code-buddy/skills/<name>/SKILL.md (always)
 *           .ai-code-buddy/skills/<name>/SKILL.md, .claude/skills/<name>/SKILL.md (project, trusted folders only)
 *
 * Before version 1.0 the folder was called .local-agent: where no .ai-code-buddy folder exists, the old one
 * is read instead (never both, so nothing is loaded twice).
 */
import * as fs from 'fs/promises';
import * as path from 'path';

export interface RuleFile {
  scope: 'global' | 'project';
  label: string;
  path: string;
  text: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  dir: string;
  scope: 'global' | 'project';
}

export interface ProjectContext {
  rules: RuleFile[];
  /** Rules as they go into the system prompt (within the budget). */
  rulesText: string;
  rulesTruncated: boolean;
  skills: SkillInfo[];
}

export interface LoadOptions {
  root?: string;
  home: string;
  /** Project files are only read in trusted workspaces. */
  trusted: boolean;
  /** Maximum characters of rules in the system prompt. */
  maxRuleChars: number;
  projectRules?: boolean;
}

export const EMPTY_CONTEXT: ProjectContext = { rules: [], rulesText: '', rulesTruncated: false, skills: [] };

/** The extension's folder in the home folder and in projects. */
export const AGENT_DIR = '.ai-code-buddy';
/** Its name before version 1.0, still read where the new one does not exist. */
export const LEGACY_AGENT_DIR = '.local-agent';
const PROJECT_RULE_SOURCES = ['AGENTS.md', '.clinerules'];
const PROJECT_SKILL_DIRS = ['.claude/skills'];
const RULE_EXT = /\.(md|markdown|txt)$/i;
const MAX_FILE = 200_000;
const MAX_SKILLS = 40;

async function readSmallFile(p: string): Promise<string | undefined> {
  try {
    const st = await fs.stat(p);
    if (!st.isFile() || st.size > MAX_FILE) return undefined;
    const text = await fs.readFile(p, 'utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return undefined;
  }
}

/** A rule source is either a file (any name) or a folder of .md/.txt files. */
async function ruleFiles(target: string): Promise<string[]> {
  try {
    const st = await fs.stat(target);
    if (st.isFile()) return [target];
    if (!st.isDirectory()) return [];
    const entries = await fs.readdir(target, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && RULE_EXT.test(e.name))
      .map((e) => path.join(target, e.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Splits YAML-style frontmatter (name/description) from a SKILL.md. */
export function parseSkill(md: string, fallbackName: string): { name: string; description: string; body: string } {
  let body = md.replace(/\r\n/g, '\n');
  const meta: Record<string, string> = {};
  if (body.startsWith('---\n')) {
    const end = body.indexOf('\n---', 4);
    if (end > 0) {
      for (const line of body.slice(4, end).split('\n')) {
        const m = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line);
        if (m) meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, '');
      }
      body = body.slice(end + 4).replace(/^[^\n]*\n/, '');
    }
  }
  const firstParagraph = body
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^#+\s*/gm, '').trim())
    .find(Boolean);
  const description = (meta.description || firstParagraph || '').replace(/\s+/g, ' ');
  return {
    name: (meta.name || fallbackName).trim(),
    description: description.length > 240 ? `${description.slice(0, 240)}…` : description,
    body: body.trim(),
  };
}

async function skillsIn(dir: string, scope: SkillInfo['scope']): Promise<SkillInfo[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SkillInfo[] = [];
  for (const e of entries.filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const skillDir = path.join(dir, e.name);
    const md = (await readSmallFile(path.join(skillDir, 'SKILL.md'))) ?? (await readSmallFile(path.join(skillDir, 'skill.md')));
    if (md === undefined) continue;
    const parsed = parseSkill(md, e.name);
    out.push({ name: parsed.name, description: parsed.description, dir: skillDir, scope });
  }
  return out;
}

/** `.ai-code-buddy` under `base` if it exists, else `.local-agent` (from before version 1.0). */
export async function agentDir(base: string): Promise<string> {
  const current = path.join(base, AGENT_DIR);
  try {
    if ((await fs.stat(current)).isDirectory()) return AGENT_DIR;
  } catch {
    // not there
  }
  try {
    if ((await fs.stat(path.join(base, LEGACY_AGENT_DIR))).isDirectory()) return LEGACY_AGENT_DIR;
  } catch {
    // not there either
  }
  return AGENT_DIR;
}

export async function loadProjectContext(o: LoadOptions): Promise<ProjectContext> {
  const rules: RuleFile[] = [];
  const homeDir = await agentDir(o.home);
  for (const file of await ruleFiles(path.join(o.home, homeDir, 'rules'))) {
    const text = await readSmallFile(file);
    if (text?.trim()) rules.push({ scope: 'global', label: `~/${homeDir}/rules/${path.basename(file)}`, path: file, text });
  }
  const project = o.trusted && !!o.root && o.projectRules !== false;
  const projectDir = project ? await agentDir(o.root!) : AGENT_DIR;
  if (project) {
    for (const source of [...PROJECT_RULE_SOURCES, `${projectDir}/rules`]) {
      for (const file of await ruleFiles(path.join(o.root!, source))) {
        const text = await readSmallFile(file);
        if (text?.trim()) {
          rules.push({ scope: 'project', label: path.relative(o.root!, file).split(path.sep).join('/'), path: file, text });
        }
      }
    }
  }

  let rulesText = '';
  let rulesTruncated = false;
  for (const r of rules) {
    const block = `## ${r.label}\n${r.text.trim()}\n\n`;
    if (rulesText.length + block.length > o.maxRuleChars) {
      const room = o.maxRuleChars - rulesText.length;
      if (room > 200) rulesText += `${block.slice(0, room)}\n…[rules truncated to fit the context window]`;
      rulesTruncated = true;
      break;
    }
    rulesText += block;
  }

  // Project skills override global skills with the same name.
  const byName = new Map<string, SkillInfo>();
  for (const s of await skillsIn(path.join(o.home, homeDir, 'skills'), 'global')) byName.set(s.name.toLowerCase(), s);
  if (project) {
    for (const dir of [`${projectDir}/skills`, ...PROJECT_SKILL_DIRS]) {
      for (const s of await skillsIn(path.join(o.root!, dir), 'project')) byName.set(s.name.toLowerCase(), s);
    }
  }
  return { rules, rulesText: rulesText.trim(), rulesTruncated, skills: [...byName.values()].slice(0, MAX_SKILLS) };
}

/** The full SKILL.md (or another file of the skill), for the load_skill tool. */
export async function readSkill(skill: SkillInfo, file: string | undefined, maxChars: number): Promise<string> {
  if (file && file.trim() && !/^skill\.md$/i.test(file.trim())) {
    const target = path.resolve(skill.dir, file.trim());
    const rel = path.relative(skill.dir, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('The file must be inside the skill folder.');
    const text = await readSmallFile(target);
    if (text === undefined) throw new Error(`Not found in skill "${skill.name}": ${file}`);
    return clip(`Skill "${skill.name}", file ${rel.split(path.sep).join('/')}:\n${text}`, maxChars);
  }
  const md = (await readSmallFile(path.join(skill.dir, 'SKILL.md'))) ?? (await readSmallFile(path.join(skill.dir, 'skill.md'))) ?? '';
  const others = (await listFiles(skill.dir, skill.dir, 0)).filter((f) => !/^skill\.md$/i.test(f));
  const list = others.length ? `\n\nOther files in this skill (open with load_skill and "file"):\n${others.map((f) => `- ${f}`).join('\n')}` : '';
  return clip(`Skill "${skill.name}":\n${parseSkill(md, skill.name).body}${list}`, maxChars);
}

async function listFiles(base: string, dir: string, depth: number): Promise<string[]> {
  if (depth > 3) return [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(base, full, depth + 1)));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
    if (out.length > 50) break;
  }
  return out.slice(0, 50);
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n…[truncated]` : s;
}
