// What Chat and Discuss sessions (src/sdk.ts) know about Claude Code's own tools: how a call is
// shown as a step, how a permission ask is worded, which calls are always refused (an edit
// inside the design's folder), and the system text that tells the agent the rules and where
// the design's linked repos are. The page shows steps and asks (ui/agent-steps.ts) by `kind`.

import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { Lang } from './agent.ts';
import { git, linkedPath, readLinksDetailed } from './link.ts';
import { readRefs } from './refs.ts';

/** How the page labels a step: web, git, gh, a shell command, reading files, the browser, or another tool by its name. */
export type StepKind = 'web' | 'git' | 'gh' | 'bash' | 'read' | 'browser' | 'other';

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
  /** Not a call: something the person is told on a card (`noShell`: the agent has no shell, as there is no sandbox; `noBrowser`: no browser, as there is no node to run it). */
  notice?: 'noShell' | 'noBrowser';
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
  if (tool.startsWith(BROWSER_PREFIX)) {
    const name = tool.slice(BROWSER_PREFIX.length);
    const args = JSON.stringify(i);
    return { tool, kind: 'browser', summary: oneLine(str(i.url) || (args === '{}' ? name : `${name} ${args}`)) };
  }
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
  if (tool === 'Bash' && typeof i.command === 'string') return i.command;
  const json = JSON.stringify(input ?? {}, null, 2);
  return tool.startsWith(BROWSER_PREFIX) ? `${tool.slice(BROWSER_PREFIX.length)} ${json}` : json;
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

// ---------------------------------------------------------------- the browser

/**
 * The browser is chrome-devtools-mcp, attached to the person's own Chrome with their logins (src/sdk.ts). These of
 * its tools only read: they run without asking. Every other one acts on a page as the person, and is asked each time.
 */
export const BROWSER_PREFIX = 'mcp__browser__';
const BROWSER_READS = new Set([
  'list_pages',
  'select_page',
  'new_page',
  'navigate_page',
  'take_snapshot',
  'take_screenshot',
  'wait_for',
  'list_console_messages',
  'get_console_message',
  'list_network_requests',
  'get_network_request',
  'resize_page',
]);

/**
 * Whether a browser call only reads. Opening a page reads only an http(s) address with no script of the agent's, on a
 * host trusted for the session (`hosts`, trustedHosts): any other address may carry what the agent read out, or change
 * something with the person's cookies, so it is asked.
 */
export function browserReads(tool: string, input: unknown, hosts: ReadonlySet<string>): boolean {
  if (!tool.startsWith(BROWSER_PREFIX) || !BROWSER_READS.has(tool.slice(BROWSER_PREFIX.length))) return false;
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if ('initScript' in i) return false;
  if (!('url' in i)) return true;
  if (typeof i.url !== 'string' || !/^https?:\/\//i.test(i.url.trim())) return false;
  try {
    return hosts.has(new URL(i.url.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** The call as it runs: a navigation never accepts a "leave this page?" dialog, so unsaved input in the tab stays. */
export const browserInput = (tool: string, input: Record<string, unknown>): Record<string, unknown> =>
  tool === `${BROWSER_PREFIX}navigate_page` ? { ...input, handleBeforeUnload: 'dismiss' } : input;

const HOST_RE = /\bhttps?:\/\/([^\s/?#:'"<>()\[\]]+)|(?<![\w@.-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?![\w-])/gi;
/** The hosts a text names: in an http(s) address, or bare (`docs.acme.io`). */
export function hostsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(HOST_RE)) out.add((m[1] ?? m[2]!).replace(/^[^@]*@/, '').toLowerCase());
  return [...out];
}

/** The host of a git remote: `https://host/…`, `ssh://git@host/…` or `git@host:…`. */
const remoteHost = (url: string): string | null => {
  const m = /^[a-z+]+:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url) ?? /^[^@\s]+@([^:\s]+):/.exec(url);
  return m ? m[1]!.toLowerCase() : null;
};

/**
 * The hosts the browser opens without asking: those of the design's references (its Confluence pages, issues, links),
 * of its linked repos' origins, and those the person named in their own messages (`said`). Never a host from the
 * agent's text, a page or the design.
 */
export function trustedHosts(design: string, said: string[]): Set<string> {
  const out = new Set<string>();
  for (const r of readRefs(design)) {
    try {
      out.add(new URL(r.url).hostname.toLowerCase());
    } catch {
      // not an address
    }
  }
  for (const l of readLinksDetailed(design).links) {
    try {
      const r = git(l.repo, ['config', '--get', 'remote.origin.url']);
      const h = r.status === 0 ? remoteHost(String(r.stdout).trim()) : null;
      if (h) out.add(h);
    } catch {
      // no git
    }
  }
  for (const t of said) for (const h of hostsIn(t)) out.add(h);
  return out;
}

export const BROWSER_GUARD_MESSAGE =
  "This file path is inside the designs folder or Specfit's own folder (.specfit). The browser may not write or read files there: use a path under the temp dir, and read the design with Read.";

/** Whether a browser call has a file path argument (screenshot, trace, heap or upload) inside one of `dirs`. */
export function guardedBrowser(tool: string, input: unknown, cwd: string, ...dirs: (string | undefined)[]): boolean {
  if (!tool.startsWith(BROWSER_PREFIX)) return false;
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return Object.entries(i).some(([k, v]) => {
    if (!/path$/i.test(k) || typeof v !== 'string' || !v) return false;
    const p = isAbsolute(v) ? resolve(v) : resolve(cwd, v);
    return dirs.some(dir => {
      if (!dir) return false;
      const d = resolve(dir);
      return inside(p, d) || inside(real(p), real(d));
    });
  });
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
    "You also have Claude Code's built-in tools: the web (WebSearch, WebFetch), a shell (Bash, with git and gh), reading files (Read, Grep, Glob), and a browser. Use them when the person asks you to look something up, or when the answer needs facts you do not have: a library's behaviour, the history of a piece of code, a pull request. Each call is shown to the person as it runs. Calls that auto mode cannot decide wait for the person's answer; a call that is refused stays refused: do not try it another way, say what you could not do.",
    '',
    "The browser (the `mcp__browser__` tools) is the person's own Chrome, logged in as them: use it to read pages the web tools cannot reach, such as Confluence or a private GitHub page. Open a page, then take a snapshot to read it. Never click, type, comment, edit, approve or submit anything, unless the person asked for that exact action in this conversation; each action waits for their approval. Confluence and similar pages are read only. If Chrome cannot be reached, tell the person to open chrome://inspect/#remote-debugging in Chrome, allow remote debugging, and ask again.",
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
