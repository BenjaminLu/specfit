// What Chat and Discuss sessions (src/sdk.ts) know about Claude Code's own tools: how a call is
// shown as a step, how a permission ask is worded, which calls are always refused (an edit
// inside the design's folder), and the system text that tells the agent the rules and where
// the design's linked repos are. The page shows steps and asks (ui/agent-steps.ts) by `kind`.

import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { Lang } from './agent.ts';
import { git, linkedPath, readLinksDetailed } from './link.ts';

/** How the page labels a step: web, git, gh, a shell command, reading files, or another tool by its name. */
export type StepKind = 'web' | 'git' | 'gh' | 'bash' | 'read' | 'other';

/** One call of a built-in tool, as one line. */
export interface ToolStep {
  tool: string;
  kind: StepKind;
  summary: string;
}

/** A call auto mode could not decide on: the person answers. `session`: what "for this conversation" would allow; absent when it may not be offered. */
export interface PermissionAsk extends ToolStep {
  /** The whole command or input. */
  detail: string;
  why?: string;
  session?: string;
}
export type PermissionAnswer = 'allow' | 'session' | 'deny';

/** A call auto mode refused outright. `cut`: its detail is not the whole call, so it may not be allowed from the card. */
export interface PermissionDenied extends ToolStep {
  detail: string;
  why: string;
  cut?: boolean;
  /** Not a call: something the person is told on a card (`noShell`: the agent has no shell, as there is no sandbox). */
  notice?: 'noShell';
}

const MAX_SUMMARY = 300;
const MAX_DETAIL = 4000;

const oneLine = (s: string, max = MAX_SUMMARY) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** `cd <dir> && rest`: the folder and the rest, so a step reads "dir · git log". */
function splitCd(command: string): { at: string; rest: string } {
  const m = /^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*([\s\S]*)$/.exec(command);
  return m ? { at: m[1]!.replace(/^["']|["']$/g, ''), rest: m[2]! } : { at: '', rest: command };
}

export function stepOf(tool: string, input: unknown): ToolStep {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (tool === 'WebSearch') return { tool, kind: 'web', summary: oneLine(str(i.query)) };
  if (tool === 'WebFetch') return { tool, kind: 'web', summary: oneLine(str(i.url)) };
  if (tool === 'Bash') {
    const { at, rest } = splitCd(str(i.command));
    const word = /^\s*(\S+)/.exec(rest)?.[1] ?? '';
    const kind: StepKind = word === 'git' ? 'git' : word === 'gh' ? 'gh' : 'bash';
    return { tool, kind, summary: oneLine(at ? `${at} · ${rest}` : rest) };
  }
  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    const what = [str(i.pattern), str(i.file_path) || str(i.path)].filter(Boolean).join(' · ');
    return { tool, kind: 'read', summary: oneLine(what) };
  }
  const first = ['file_path', 'notebook_path', 'path', 'url', 'command', 'query', 'pattern', 'description', 'prompt'].map(k => str(i[k])).find(Boolean) ?? '';
  return { tool, kind: 'other', summary: oneLine(first) };
}

const wholeDetail = (tool: string, input: unknown): string => {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return tool === 'Bash' && typeof i.command === 'string' ? i.command : JSON.stringify(input ?? {}, null, 2);
};

/** The whole input, for a card: a command as it is, anything else as JSON; cut when it is too long to show. */
export function detailOf(tool: string, input: unknown): string {
  const text = wholeDetail(tool, input);
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

/** Whether detailOf cuts this call: then the card does not show what would run, and the call may not be allowed. */
export const detailCut = (tool: string, input: unknown) => wholeDetail(tool, input).length > MAX_DETAIL;

/** What the agent hears when a call is too long to show the person. */
export const TOO_LONG_MESSAGE = `This call is too long to show the person in full (over ${MAX_DETAIL} characters), so it cannot be approved. Do not try it another way; split it into shorter calls, or say what you could not do.`;

// ---------------------------------------------------------------- the design's own files

/** The tools that write a file, and where their path is. */
export const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
export const GUARD_MESSAGE =
  "This path is inside the design's own folder or Specfit's own folder (.specfit). Never write it with a file tool: change the design only through your Specfit tools.";
export const BASH_GUARD_MESSAGE =
  "This command names the design's own folder, the designs folder's specfit.json or Specfit's own folder (.specfit). Never touch them with a shell command: read the design with Read, and change it only through your Specfit tools.";

const real = (p: string): string => {
  // The file may not exist yet: its folder, or the nearest one that does, decides.
  let at = p;
  const rest: string[] = [];
  while (!existsSync(at) && dirname(at) !== at) {
    rest.unshift(at.slice(dirname(at).length + 1));
    at = dirname(at);
  }
  try {
    return [realpathSync(at), ...rest].join(sep);
  } catch {
    return p;
  }
};
const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Whether this call would write a file inside `design` (the design's folder) or one of `more` (Specfit's own folder,
 * `.specfit`, whose SDK this process imports; the designs folder, with every design and its specfit.json).
 * `cwd`: where a relative path starts.
 */
export function guardedEdit(tool: string, input: unknown, design: string | undefined, cwd: string, ...more: (string | undefined)[]): boolean {
  if (!EDIT_TOOLS.includes(tool)) return false;
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const raw = str(i.file_path) || str(i.notebook_path) || str(i.path);
  if (!raw) return false;
  const p = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
  return [design, ...more].some(dir => {
    if (!dir) return false;
    const d = resolve(dir);
    return inside(p, d) || inside(real(p), real(d));
  });
}

/** Deny rules for the same, in Claude Code's rule syntax: `//` starts an absolute path. */
export function guardRules(design: string | undefined, ...more: (string | undefined)[]): string[] {
  // resolve() leaves no slash at the end, but for the root. A real path that differs is a rule of its own.
  const dirs = new Set([design, ...more].filter((d): d is string => !!d).flatMap(dir => [resolve(dir), real(resolve(dir))]));
  return [...dirs].flatMap(d => EDIT_TOOLS.map(t => `${t}(/${d === '/' ? '' : d}/**)`));
}

/** The tools that run a shell command, and take it as `command`. */
export const SHELL_TOOLS = ['Bash', 'Monitor', 'PowerShell'];
/** What else runs commands, or agents that may: none is there when the agent has no sandbox. */
export const COMMAND_TOOLS = [...SHELL_TOOLS, 'Workflow'];

export const EXCLUDED_MESSAGE =
  "This command would run outside the sandbox: the person's Claude Code settings exclude it from the sandbox (sandbox.excludedCommands), and here every command must run inside it. Do not try it another way; say what you could not do.";

/** The first word of each pattern in `sandbox.excludedCommands`: `docker:*` and `docker run *` are `docker`. */
export const excludedWords = (patterns: unknown): string[] =>
  Array.isArray(patterns) ? [...new Set(patterns.filter((p): p is string => typeof p === 'string').map(p => /^\s*([^\s:(*]+)/.exec(p)?.[1] ?? '').filter(Boolean))] : [];

/** Whether a shell call has a command, anywhere in a chain or a pipe, whose first word is one of `words`. */
export function excludedCall(tool: string, input: unknown, words: string[]): boolean {
  if (!words.length || !SHELL_TOOLS.includes(tool)) return false;
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return str(i.command)
    .split(/&&|\|\||[;|&\n]/)
    .map(part => /^\s*(?:\w+=\S*\s+)*(\S+)/.exec(part)?.[1] ?? '')
    .some(w => words.includes(w) || words.includes(w.split('/').pop()!));
}

const PATH_END = '(?![^/\\s\'"`;|&<>(){}*?$,:=\\\\])';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The ways a command may write a path: as resolved, as real, and from ~ or $HOME. */
function spellings(p: string): string[] {
  const out = new Set([resolve(p), real(resolve(p))]);
  const h = homedir();
  for (const x of [...out]) if (x === h || x.startsWith(h + sep)) for (const at of ['~', '$HOME', '${HOME}']) out.add(at + x.slice(h.length));
  return [...out];
}

/**
 * Whether a shell command names the design's folder, `<home>/specfit.json` or Specfit's own folder (`.specfit`).
 * A name that only starts the same (`booking-2` for `booking`) is not the folder. Only an early refusal: a relative
 * path, a glob or a variable gets past it. The OS sandbox (src/sdk.ts) is what keeps commands out of those places.
 */
export function guardedBash(tool: string, input: unknown, design: string | undefined, home: string): boolean {
  if (!SHELL_TOOLS.includes(tool)) return false;
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const command = str(i.command);
  if (!command) return false;
  if (/\.specfit(?![\w-])/.test(command)) return true;
  const names = [...(design ? spellings(design) : []), ...spellings(join(home, 'specfit.json'))];
  // The name ends where a path name cannot go on: the end, a slash, a quote, a space or shell punctuation.
  return names.some(n => new RegExp(escapeRe(n) + PATH_END).test(command));
}

// ---------------------------------------------------------------- the system text

/** The linked repos, a line each: path, branch, and origin when git says it. */
function repoLines(design: string): string[] {
  return readLinksDetailed(design).links.map(l => {
    const path = linkedPath(l);
    let origin = '';
    try {
      const r = git(l.repo, ['config', '--get', 'remote.origin.url']);
      if (r.status === 0) origin = String(r.stdout).trim();
    } catch {
      // no git: the path and branch still help
    }
    return `- ${path} (branch ${l.branch}${origin ? `, origin ${origin}` : ''})`;
  });
}

/** What both agents are told about their built-in tools, for the design in `design`. */
export function toolsText(design: string): string {
  const repos = repoLines(design);
  return [
    "## Your own tools",
    '',
    "You also have Claude Code's built-in tools: the web (WebSearch, WebFetch), a shell (Bash, with git and gh), and reading files (Read, Grep, Glob). Use them when the person asks you to look something up, or when the answer needs facts you do not have: a library's behaviour, the history of a piece of code, a pull request. Each call is shown to the person as it runs. Calls that auto mode cannot decide wait for the person's answer; a call that is refused stays refused: do not try it another way, say what you could not do.",
    '',
    `Never write, edit or delete anything in the design's own folder (${resolve(design)}: design.md, files/, source/, .local.json and the rest), with a file tool or a shell command. The design changes only through your Specfit tools.`,
    '',
    'Code history: when the code is in one of the linked repositories below, use git in that local clone (git log, git show, git blame). Otherwise use gh (gh pr view, gh search, gh api). Never search the disk for other clones.',
    ...(repos.length ? ['', 'Linked repositories:', ...repos] : ['', 'This design has no linked repository.']),
    '',
    'When an answer uses what you looked up, end it with one line: `Sources: ` and the links, commit shas or pull requests, separated by " · ".',
  ].join('\n');
}

/** What the person sends when they allow a call auto mode refused: the call itself, and to run it again. */
export function allowText(detail: string, lang: Lang | undefined): string {
  // A cut detail is not the call: quoting it would allow something the person never saw whole.
  if (detail.length > MAX_DETAIL) throw new Error('a cut call cannot be allowed');
  const block = detail.includes('\n');
  const ticks = '`'.repeat(Math.max(block ? 3 : 1, ...[...detail.matchAll(/`+/g)].map(m => m[0].length + 1)));
  const pad = ticks.length > 1 ? ' ' : '';
  const code = block ? `\n${ticks}\n${detail}\n${ticks}\n` : `${ticks}${pad}${detail}${pad}${ticks}`;
  if (lang === 'en') return `I allow this exact call: ${code} Please run it again.`;
  if (lang === 'zh-CN') return `允许执行：${code}请再执行一次。`;
  return `允許執行：${code}請再執行一次。`;
}

// ---------------------------------------------------------------- steps in Chat's progress lines

/** Chat's progress lines are text; a tool step and an answered ask are marked with characters no text has. */
export const STEP_MARK = '\uE000';
export const DONE_MARK = '\uE001';
export const stepLine = (s: ToolStep) => `${STEP_MARK}${s.kind === 'other' ? s.tool : s.kind}${STEP_MARK}${s.summary}`;
export const doneLine = (answer: PermissionAnswer, summary: string) => `${DONE_MARK}${answer === 'deny' ? 'deny' : 'allow'}${DONE_MARK}${summary}`;
