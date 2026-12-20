// `specfit skills install [--claude|--codex] [--force]`: copies the skills Specfit ships
// (skills/<name>/…) into the agent's own skills folder, so the captain can also call
// /design-apply, /design-chat and /design-import by hand in Claude Code or Codex.
//
// Claude Code: $CLAUDE_CONFIG_DIR/skills, else ~/.claude/skills.
// Codex:       $CODEX_HOME/skills, else ~/.codex/skills.
//
// The skills folder itself may be a link (kept in a dotfiles repo, say); inside it a
// link is never followed: a skill folder or file that is a link is refused, and files
// are written through a temp file and a rename, which replaces a path, never follows
// it. A skill that is already there and differs is left alone unless --force, and the
// refusal says how it differs. Files in an installed skill that Specfit does not ship
// are kept. Nothing is written unless every skill can be.

import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

export type SkillsAgent = 'claude' | 'codex';

/** Only work inside Specfit, which gives the agent its tools: never installed. */
const INSIDE_ONLY = ['design-discuss', 'design-chat-session', 'design-scope', 'design-generate', 'design-review-upstream'];

export const SHIPPED_SKILLS = join(import.meta.dir, '..', 'skills');

/** The agent's skills folder, from the environment (HOME, CLAUDE_CONFIG_DIR, CODEX_HOME). */
export function skillsDir(agent: SkillsAgent, env: Record<string, string | undefined> = process.env): string {
  const home = env.HOME || homedir();
  if (agent === 'codex') return join(env.CODEX_HOME || join(home, '.codex'), 'skills');
  return join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills');
}

export class SkillsInstallError extends Error {}

export interface SkillPlan {
  name: string;
  /** new: not there; same: identical; differs: there and different (replaced only with force). */
  state: 'new' | 'same' | 'differs';
  /** For `differs`: one line per file, e.g. `SKILL.md: replacing it adds 3 lines and removes 1`. */
  diff: string[];
}

/** The files of a shipped skill, relative to its folder, sorted. Only regular files. */
function shippedFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...shippedFiles(p, base));
    else if (e.isFile()) out.push(relative(base, p));
  }
  return out.sort();
}

/** What lstat says is at `p`: nothing, a folder, a regular file, or something else (a link, a pipe…). */
function kindAt(p: string): 'none' | 'dir' | 'file' | 'other' {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? 'other' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
    throw e;
  }
}

/** Lines only in a, lines only in b (a longest-common-subsequence line diff). */
function lineDiff(a: string, b: string): { removed: number; added: number } {
  const x = a.split('\n');
  const y = b.split('\n');
  const row = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let prev = 0;
    for (let j = 1; j <= y.length; j++) {
      const keep = row[j]!;
      row[j] = x[i - 1] === y[j - 1] ? prev + 1 : Math.max(row[j]!, row[j - 1]!);
      prev = keep;
    }
  }
  const common = row[y.length]!;
  return { removed: x.length - common, added: y.length - common };
}

/** Refuses a link (or anything not a folder) on the way from the skills folder down to `rel`'s folder. */
function checkPath(target: string, skill: string, rel: string): void {
  const parts = [skill, ...rel.split('/').slice(0, -1)];
  for (let i = 1; i <= parts.length; i++) {
    const p = join(target, ...parts.slice(0, i));
    const k = kindAt(p);
    if (k === 'other') throw new SkillsInstallError(`${p} is a link or not a folder; Specfit does not follow links in the skills folder. Remove it, then install again.`);
    if (k === 'file') throw new SkillsInstallError(`${p} is a file, not a folder. Remove it, then install again.`);
    if (k === 'none') return;
  }
  const file = join(target, skill, rel);
  const k = kindAt(file);
  if (k !== 'none' && k !== 'file') throw new SkillsInstallError(`${file} is a link or not a regular file; Specfit does not follow links in the skills folder. Remove it, then install again.`);
}

/** Compares each shipped skill with what is in `target`. Throws on a link or a non-file in the way. */
export function planInstall(target: string, source = SHIPPED_SKILLS): SkillPlan[] {
  const plans: SkillPlan[] = [];
  for (const e of readdirSync(source, { withFileTypes: true }).filter(d => d.isDirectory() && !INSIDE_ONLY.includes(d.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = e.name;
    const files = shippedFiles(join(source, name));
    for (const f of files) checkPath(target, name, f);
    if (kindAt(join(target, name)) === 'none') {
      plans.push({ name, state: 'new', diff: [] });
      continue;
    }
    const diff: string[] = [];
    for (const f of files) {
      const dest = join(target, name, f);
      const ours = readFileSync(join(source, name, f), 'utf8');
      if (kindAt(dest) === 'none') {
        diff.push(`${f}: not there; installing adds it`);
        continue;
      }
      const theirs = readFileSync(dest, 'utf8');
      if (theirs === ours) continue;
      const d = lineDiff(theirs, ours);
      diff.push(`${f}: replacing it adds ${d.added} line${d.added === 1 ? '' : 's'} and removes ${d.removed}`);
    }
    plans.push({ name, state: diff.length ? 'differs' : 'same', diff });
  }
  return plans;
}

export interface InstallResult {
  target: string;
  plans: SkillPlan[];
  /** Lines saying what was done (or, refused, why not). */
  report: string[];
  ok: boolean;
}

/** Installs every shipped skill into `target`, or nothing when one differs and `force` is not set. `agent` words the hint to force it. */
export function installSkills(target: string, opts: { force?: boolean; source?: string; agent?: SkillsAgent } = {}): InstallResult {
  const source = opts.source ?? SHIPPED_SKILLS;
  mkdirSync(target, { recursive: true });
  if (!statSync(target).isDirectory()) throw new SkillsInstallError(`${target} is not a folder`);
  const plans = planInstall(target, source);
  const blocked = plans.filter(p => p.state === 'differs');
  if (blocked.length && !opts.force) {
    return {
      target,
      plans,
      ok: false,
      report: [
        ...blocked.flatMap(p => [`${p.name}: a different version is already in ${join(target, p.name)}:`, ...p.diff.map(d => `  ${d}`)]),
        `Nothing was installed. To replace ${blocked.length === 1 ? 'it' : 'them'} with Specfit's: specfit skills install${opts.agent === 'codex' ? ' --codex' : ''} --force`,
      ],
    };
  }
  const report: string[] = [];
  for (const p of plans) {
    const dir = join(target, p.name);
    if (p.state === 'same') {
      report.push(`${p.name}: already up to date in ${dir}`);
      continue;
    }
    for (const f of shippedFiles(join(source, p.name))) {
      checkPath(target, p.name, f);
      const dest = join(dir, f);
      mkdirSync(join(dest, '..'), { recursive: true });
      const tmp = `${dest}.specfit-${process.pid}.tmp`;
      try {
        writeFileSync(tmp, readFileSync(join(source, p.name, f)), { flag: 'wx' });
        renameSync(tmp, dest);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    report.push(p.state === 'new' ? `${p.name}: installed in ${dir}` : `${p.name}: replaced in ${dir} (${p.diff.join('; ')})`);
  }
  return { target, plans, ok: true, report };
}
