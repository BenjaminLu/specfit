// The agent session on the Claude Agent SDK, run on the `claude` already on the PATH, with
// its login, for Discuss (src/discuss/sdk.ts) and Chat (src/chat-session.ts). Only those two use
// the SDK, so it is not a dependency: it is installed the first time, after the person agrees, in
// `<designs folder>/.specfit/sdk/`, without its own copy of Claude Code, and imported from there.
//
// The agent has Claude Code's built-in tools (the web, a shell, reading files), loads the person's own
// user settings, and runs in auto mode: what auto mode cannot decide is asked of the person through
// `onAsk`, and what it refuses is said through `onDenied` (src/agent-tools.ts). Its own tools, which
// change the design, run in this process. It also has a browser: chrome-devtools-mcp, installed with the SDK and
// started by it, attached to the person's running Chrome with their logins. A hook decides each browser call
// before auto mode: reading runs, every action on a page waits for the person, each time.
//
// What keeps the shell out of the designs folder (the designs, specfit.json, `.specfit` with the SDK this
// process imports) is Claude Code's OS sandbox (sandboxOf): every command runs in it, it may not write the
// designs folder, and no command may ask to run outside it; it reads and reaches the network as the
// person's CLI does, so git and gh work. Where it cannot run, the agent has no Bash at
// all. The agent runs in an empty folder of its own under the temp dir (agentDir), which the sandbox lets
// it write. File tools may not write the design's folder or `.specfit` (rules, a hook, canUseTool). The
// Bash hook that refuses a command naming those places is only a cheap early refusal: a command can name
// them in many other ways. Behind all of it, what a turn changed in the design's folder or specfit.json
// that Specfit did not write is put back when the turn ends, and the turn fails (src/turn-guard.ts).

import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { NOT_LOGGED_IN, QUIET } from './agent.ts';
import { BROWSER_GUARD_MESSAGE, BROWSER_PREFIX, browserInput, browserReads, guardedBrowser, BASH_GUARD_MESSAGE, COMMAND_TOOLS, EXCLUDED_MESSAGE, excludedCall, excludedWords, SHELL_TOOLS, detailCut, detailOf, guardedBash, guardedEdit, TOO_LONG_MESSAGE, guardRules, GUARD_MESSAGE, stepOf, EDIT_TOOLS, type PermissionAnswer, type PermissionAsk, type PermissionDenied, type ToolStep } from './agent-tools.ts';
import { designHome } from './home.ts';
import { holdForeign } from './store.ts';
import { markTurn, undoneText, undoTurn, type TurnMarks } from './turn-guard.ts';

const SDK = '@anthropic-ai/claude-agent-sdk';
/** The browser tool: an MCP server the SDK starts, attached to the person's running Chrome. */
const BROWSER = 'chrome-devtools-mcp';
const PINNED: Record<string, string> = { [SDK]: '0.3.348', zod: '4.6.7', [BROWSER]: '1.17.0' };

/**
 * Claude Code cuts the middle out of an error over about 11,000 characters, and puts another answer over
 * 50,000 in a file, which an agent without file tools cannot read. A tool may raise the second, up to 500,000.
 */
const MAX_ERROR = 10_000;
const LONG = { 'anthropic/maxResultSizeChars': 500_000 };

/** How long a session stays open with nothing to do, and how long a turn may go without output. */
export const limits = { idleMs: 10 * 60_000, silentMs: 5 * 60_000 };

// The parts of the two packages used here; their own types are only there once installed.
export interface Schema { min(n: number): Schema; max(n: number): Schema; describe(s: string): Schema }
export interface Zod { string(): Schema; array(x: Schema): Schema; object(shape: Record<string, Schema>): Schema }
interface ToolResult { isError?: boolean; content: { type: 'text'; text: string }[] }
interface Message {
  type: string;
  subtype?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  error?: string;
  message?: { content: { type: string; text?: string; id?: string; name?: string; input?: unknown }[] };
  is_error?: boolean;
  result?: string;
  errors?: string[];
  startup_failure_reason?: string;
  // A `permission_denied` system message.
  tool_name?: string;
  tool_use_id?: string;
  decision_reason?: string;
}
/** The options canUseTool gets, as far as they are used here. */
interface AskOptions {
  signal?: AbortSignal;
  suggestions?: { type: string; rules?: { toolName: string; ruleContent?: string }[]; behavior?: string; directories?: string[]; destination: string }[];
  decisionReason?: string;
  title?: string;
  description?: string;
  suppressAlwaysAllowRule?: boolean;
  autoModeUnchecked?: true;
}
type Permission = { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] } | { behavior: 'deny'; message: string };
interface Sdk {
  query(p: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }): AsyncIterable<Message> & { close(): void };
  tool(name: string, description: string, shape: Record<string, Schema>, handler: (args: any) => Promise<ToolResult>): object;
  createSdkMcpServer(o: { name: string; version: string; alwaysLoad: boolean; tools: unknown[] }): unknown;
}

// ---------------------------------------------------------------- install

/** The same folder for every design, also with `--here`: never inside a project. */
const homeDir = () => designHome({ cwd: process.cwd(), env: process.env });
export const specfitDir = () => join(homeDir(), '.specfit');
export const sdkDir = () => join(specfitDir(), 'sdk');

/**
 * Where the agent runs: an empty folder per design under the temp dir, outside the designs folder. The
 * sandbox lets a command write its cwd and the temp dir, so neither may hold a design, a specfit.json or
 * `.specfit`. Native sessions are kept per folder, so it is the same one for a design every time. The
 * parent is this user's own (`specfit-agent-<uid>`), and not a link; when it is not (on a shared /tmp
 * another user could make it first), a fresh folder of its own is used instead, and the session is new.
 */
export function agentDir(design: string | undefined): string {
  const uid = process.getuid?.();
  const root = join(tmpdir(), `specfit-agent-${uid ?? 'user'}`);
  const at = design ?? homeDir();
  const key = createHash('sha256').update(existsSync(at) ? realpathSync(at) : resolve(at)).digest('hex').slice(0, 16);
  const dir = join(root, key);
  const ours = (d: string) => {
    const st = lstatSync(d, { throwIfNoEntry: false });
    return !!st && st.isDirectory() && !st.isSymbolicLink() && (uid === undefined || st.uid === uid);
  };
  try {
    for (const d of [root, dir]) {
      mkdirSync(d, { mode: 0o700, recursive: true });
      if (!ours(d)) throw new Error(`${d} is not this user's own folder`);
    }
    return dir;
  } catch {
    return mkdtempSync(join(tmpdir(), 'specfit-agent-'));
  }
}

type UserSandbox = { excludedCommands?: unknown; network?: { allowUnixSockets?: unknown; allowMachLookup?: unknown } };

/** The `sandbox` block of the person's own Claude Code user settings, which merges into the one Specfit passes. */
function userSandbox(): UserSandbox {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  try {
    return (JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as { sandbox?: UserSandbox }).sandbox ?? {};
  } catch {
    return {};
  }
}

/** The patterns the person's own Claude Code settings run outside the sandbox (`sandbox.excludedCommands`), by first word. */
const excludedOfUser = (): string[] => excludedWords(userSandbox().excludedCommands);

/** The Mach services the sandbox lets a command reach on macOS: what git and gh need to check certificates and read the keychain. */
const MACH = ['com.apple.trustd.agent', 'com.apple.trustd', 'com.apple.SecurityServer', 'com.apple.securityd.xpc'];

/**
 * Whether the person's settings open a way out of the sandbox that Specfit cannot switch off, as these lists merge
 * rather than replace: a Unix socket (a Docker daemon writes wherever it is told) or a Mach service beyond MACH.
 */
export function userWidensSandbox(): boolean {
  const net = userSandbox().network ?? {};
  const sockets = Array.isArray(net.allowUnixSockets) && net.allowUnixSockets.length > 0;
  const mach = Array.isArray(net.allowMachLookup) && net.allowMachLookup.some(m => !MACH.includes(String(m)));
  return sockets || mach;
}

/** Where Claude Code's sandbox runs (macOS and Linux); a test may say otherwise. */
export const sandbox = { supported: () => process.platform === 'darwin' || process.platform === 'linux' };

/** A result that says the sandbox could not start. */
const noSandbox = (m: Message) =>
  m.startup_failure_reason === 'sandbox_required_unavailable' || (!!m.is_error && /sandbox/i.test([m.result ?? '', ...(m.errors ?? [])].join('\n')) && /unavailable|not available|cannot start|could not start|not supported|missing/i.test([m.result ?? '', ...(m.errors ?? [])].join('\n')));

/** What the agent is told, and the person shown, when it has no shell. */
export const NO_SHELL_MESSAGE =
  "The sandbox that keeps shell commands out of the designs folder is not available on this computer, so this conversation runs without a shell (Bash). Web search, web fetch and reading files still work.";

/**
 * The sandbox of every shell command: it may not write the designs folder, and may not ask to run outside it.
 * git and gh work as in the person's CLI: their credentials are not masked, any host may be reached, and on
 * macOS the trust and keychain services that TLS and gh's token need are reachable.
 */
export function sandboxOf(...dirs: string[]): Record<string, unknown> {
  const deny = new Set(dirs.flatMap(d => [resolve(d), existsSync(d) ? realpathSync(d) : resolve(d)]));
  // The person's user settings merge in: every switch that weakens the sandbox is set here, so this wins.
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    allowAppleEvents: false,
    enableWeakerNestedSandbox: false,
    allowNestedUserNamespaces: false,
    allowNewRepositories: false,
    enableWeakerNetworkIsolation: false,
    credentials: { preset: 'none' },
    network: { allowedDomains: ['*'], allowAllUnixSockets: false, allowMachLookup: MACH },
    filesystem: { disabled: false, denyWrite: [...deny] },
  };
}

const claudePath = () => Bun.which('claude', { PATH: process.env.PATH ?? '' });

const versionOf = (name: string): string | null => {
  try {
    return String(JSON.parse(readFileSync(join(sdkDir(), 'node_modules', name, 'package.json'), 'utf8')).version);
  } catch {
    return null;
  }
};
const installed = () => Object.entries(PINNED).every(([name, version]) => versionOf(name) === version);

export const sdkState = (): 'ready' | 'absent' | 'noCli' => (!claudePath() ? 'noCli' : installed() ? 'ready' : 'absent');
/** An install from an earlier Specfit: the SDK is there, but not all of what this one needs (the browser). */
export const sdkOld = (): boolean => !installed() && versionOf(SDK) !== null;

/** The Node versions chrome-devtools-mcp 1.17.0 runs on (its `engines`): it does not run under Bun. */
export const BROWSER_NODE = '20.19+, 22.12+ or 23+';
const nodeFits = (v: string): boolean => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major >= 23;
};
/** The `node` on the PATH when its version runs the browser; null when there is none, or it is too old. */
export async function browserNode(): Promise<string | null> {
  const node = Bun.which('node', { PATH: process.env.PATH ?? '' });
  if (!node) return null;
  try {
    const p = Bun.spawn([node, '--version'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
    const kill = setTimeout(() => p.kill(), 5000);
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    clearTimeout(kill);
    return code === 0 && nodeFits(out) ? node : null;
  } catch {
    return null;
  }
}
export const NO_BROWSER_MESSAGE = `The browser needs Node.js ${BROWSER_NODE} on the PATH, and there is none here: this conversation runs without the browser.`;

/** The browser server, as the SDK starts it: from the installed package, with `node`, attached to the person's running Chrome. */
const browserServer = (node: string) => ({
  type: 'stdio',
  command: node,
  args: [join(sdkDir(), 'node_modules', BROWSER, 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js'), '--autoConnect', '--no-usage-statistics', '--no-performance-crux'],
  // Nothing fetched or sent while it runs: no update check, no usage statistics.
  env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' },
});
/** How long a hook may wait for the person to answer a browser action. */
const ASK_HOOK_S = 24 * 3600;

let installing: Promise<void> | null = null;
/**
 * Installs the SDK; `onLine` gets what bun prints. Throws with bun's last lines when it fails, and then the state is
 * `absent`. Called again meanwhile (from another design), it is the same install.
 */
export const installSdk = (onLine: (l: string) => void): Promise<void> => (installing ??= install(onLine).finally(() => (installing = null)));

async function install(onLine: (l: string) => void): Promise<void> {
  const dir = sdkDir();
  mkdirSync(dir, { recursive: true });
  // The designs folder may be in a git repo.
  writeFileSync(join(specfitDir(), '.gitignore'), '*\n');
  // Without a package.json here, bun would add the packages to a project above.
  if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{ "name": "specfit-sdk", "private": true }\n');
  const lines: string[] = [];
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn('bun', ['add', '--omit=optional', ...Object.entries(PINNED).map(([n, v]) => `${n}@${v}`)], { cwd: dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const out of [child.stdout, child.stderr]) {
      let rest = '';
      const line = (l: string) => {
        if (l.trim()) (lines.push(l), onLine(l));
      };
      out.setEncoding('utf8');
      out.on('data', (s: string) => {
        const parts = (rest + s).split(/\r?\n/);
        rest = parts.pop()!;
        parts.forEach(line);
      });
      out.on('end', () => line(rest));
    }
    child.on('error', e => reject(new Error(`bun could not run: ${e.message}`)));
    child.on('close', resolve);
  });
  if (code === 0 && installed()) return;
  // Half an install must not look like a whole one.
  rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
  throw new Error(`bun add failed (exit code ${code}): ${lines.slice(-5).join('\n')}`);
}

// ---------------------------------------------------------------- the session

async function load(): Promise<{ sdk: Sdk; z: Zod }> {
  const sdk = (await import(Bun.resolveSync(SDK, sdkDir()))) as Sdk;
  const { z } = (await import(Bun.resolveSync('zod', sdkDir()))) as { z: Zod };
  return { sdk, z };
}

/** The messages to the CLI, as they come; ends with `end`. */
function inbox() {
  const waiting: string[] = [];
  let ended = false;
  let wake = () => {};
  return {
    push: (text: string) => (waiting.push(text), wake()),
    end: () => ((ended = true), wake()),
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (waiting.length) yield { type: 'user', message: { role: 'user', content: waiting.shift()! }, parent_tool_use_id: null };
        if (ended) return;
        await new Promise<void>(r => (wake = r));
      }
    },
  };
}

const MAX_SESSION_LABEL = 120;

/**
 * What "for this conversation" would allow, and the permission updates that do it: only when every suggestion
 * adds allow rules, and the label shows them all. Anything else (a mode, rules replaced or removed, folders, a
 * deny, a label too long to show) is not offered: the person would allow more than the button says.
 */
function sessionGrant(suggestions: NonNullable<AskOptions['suggestions']>): { label: string; updates: unknown[] } | null {
  if (!suggestions.length || suggestions.some(s => s.type !== 'addRules' || s.behavior !== 'allow' || !s.rules?.length)) return null;
  const updates = suggestions.map(s => ({
    type: 'addRules',
    rules: s.rules!.map(r => ({ toolName: String(r.toolName), ...(typeof r.ruleContent === 'string' ? { ruleContent: r.ruleContent } : {}) })),
    behavior: 'allow',
    destination: 'session',
  }));
  const label = [...new Set(updates.flatMap(u => u.rules.map(r => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName))))].join(', ');
  return label && label.length <= MAX_SESSION_LABEL ? { label, updates } : null;
}

/** What the CLI says when it is told to resume a session it does not have. */
const NO_SESSION = /no conversation found/i;

export type TurnEnd = { ok: true; session: string } | { ok: false; reason: 'missing' | 'login' | 'gone' | 'agent' | 'stopped' | 'timeout'; detail: string };

/** A tool of the agent. Its text is what the agent gets back; with `ok` false, as an error unless it is too long for one. */
export interface AgentTool {
  name: string;
  /** It may answer with a whole design. */
  long?: boolean;
  description: string;
  shape(z: Zod): Record<string, Schema>;
  run(args: any): { ok: boolean; text: string };
}
export interface SdkSession {
  send(text: string): Promise<TurnEnd>;
  /** The end of the running turn; null when none runs. */
  running(): Promise<TurnEnd> | null;
  stop(): void;
  close(): void;
}

interface Live { push(text: string): void; close(): void }

/**
 * A session on the SDK. The CLI runs from the first message until it has been idle for a while,
 * and the next message starts it again on the same native session. A turn that fails, is stopped
 * or goes silent ends the CLI too.
 */
export function openSession(o: {
  system: string;
  model?: string;
  resume: string | null;
  tools: AgentTool[];
  /** What a tool answers once its turn is over. */
  stopped: string;
  /** Each piece of text the agent writes. */
  onText(text: string): void;
  /** The design's folder: no file tool may write inside it. */
  design?: string;
  /** Each call of a built-in tool the agent makes. */
  onTool?(step: ToolStep): void;
  /** A call auto mode asks about; `signal` aborts when the turn ends first. Without it, such calls are denied. */
  onAsk?(ask: PermissionAsk, signal: AbortSignal): Promise<PermissionAnswer>;
  /** A call auto mode refused. */
  onDenied?(denied: PermissionDenied): void;
  /** The hosts the browser may open without asking, read at each call (trustedHosts in src/agent-tools.ts). */
  trusted?(): Iterable<string>;
}): SdkSession {
  let session = o.resume; // the native session of the last turn that ended well
  /** The designs folder this design is in: `<home>`, or `./design` with --here. */
  const designs = o.design ? dirname(resolve(o.design)) : homeDir();
  let live: Live | null = null;
  /** `guard`: the design's marks for this turn, and the hold on foreign changes to design.md (src/store.ts). */
  let turn: { resolve(e: TurnEnd): void; ended: Promise<TurnEnd>; guard: { marks: Promise<TurnMarks> | null; release(): void } | null } | null = null;
  /** The check after the last turn, while it runs: the next turn waits for it. */
  let settling: Promise<TurnEnd> | null = null;
  let closed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let silent: ReturnType<typeof setTimeout> | undefined;
  /** Aborted when the running turn ends: the asks it is waiting on are denied. */
  let asks = new AbortController();
  /** How many asks wait for the person: the turn is not silent meanwhile. */
  let waiting = 0;
  /** No sandbox here: the agent runs without Bash. The person is told once. */
  let noShell = false;
  let toldNoShell = false;
  const tellNoShell = () => {
    if (toldNoShell) return;
    toldNoShell = true;
    o.onDenied?.({ tool: 'Bash', kind: 'bash', summary: 'Bash', detail: '', why: NO_SHELL_MESSAGE, cut: true, notice: 'noShell' });
  };
  /** The node that runs the browser, looked for once; without one the session has no browser, and the person is told once. */
  let node: string | null | undefined;
  /** The SDK once loaded, and the text of the running turn: a run that finds no sandbox is started again without a shell. */
  let mod: { sdk: Sdk; z: Zod } | null = null;
  let turnText = '';

  const drop = () => {
    clearTimeout(idle);
    const l = live;
    live = null;
    l?.close();
  };
  const finish = (e: TurnEnd) => {
    clearTimeout(silent);
    const t = turn;
    turn = null;
    asks.abort();
    if (!t) return;
    const g = t.guard;
    // A turn that did not end well stops the agent first: a command still running must not write after the check.
    // One that did keeps its process for the next message; the sandbox keeps a lingering command out of the design.
    if (!e.ok) drop();
    if (!g) return t.resolve(e);
    // What the agent's shell changed behind its Specfit tools is put back, and the turn fails on it.
    const check = (async (): Promise<TurnEnd> => {
      try {
        const marks = await g.marks;
        const r = marks ? await undoTurn(marks) : null;
        if (r?.undone.length) {
          // The conversation holds what was undone: its process and its native session go, and the next turn starts afresh.
          drop();
          session = null;
          return { ok: false, reason: 'agent', detail: undoneText(r) };
        }
      } catch (err) {
        drop();
        return { ok: false, reason: 'agent', detail: `the design folder could not be checked after the turn: ${err instanceof Error ? err.message : String(err)}` };
      } finally {
        g.release();
      }
      return e;
    })();
    const mine = (settling = check.finally(() => {
      if (settling === mine) settling = null;
    }));
    void check.then(t.resolve);
  };
  const failed = (detail: string, login = false) => {
    const gone = !!session && NO_SESSION.test(detail);
    if (gone) session = null;
    finish({ ok: false, reason: gone ? 'gone' : login || NOT_LOGGED_IN.test(detail) ? 'login' : 'agent', detail });
  };
  const heard = () => {
    clearTimeout(silent);
    if (turn && !waiting) silent = setTimeout(() => finish({ ok: false, reason: 'timeout', detail: `no output for ${Math.round(limits.silentMs / 60_000)} minutes` }), limits.silentMs);
  };

  const start = ({ sdk, z }: { sdk: Sdk; z: Zod }): Live => {
    if (!noShell && (!sandbox.supported() || userWidensSandbox())) {
      noShell = true;
      tellNoShell();
    }
    const input = inbox();
    let stderr = '';
    let login = false;
    /** The calls of this run, by id: a refusal names only the id. */
    const calls = new Map<string, { name: string; input: unknown }>();
    const cwd = agentDir(o.design);
    const excluded = excludedOfUser();
    const guard = (name: string, input: unknown): string | null =>
      guardedBrowser(name, input, cwd, designs, specfitDir())
        ? BROWSER_GUARD_MESSAGE
        : guardedEdit(name, input, o.design, cwd, specfitDir(), designs)
        ? GUARD_MESSAGE
        : guardedBash(name, input, o.design, designs)
          ? BASH_GUARD_MESSAGE
          : excludedCall(name, input, excluded)
            ? EXCLUDED_MESSAGE
            : null;
    const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
    /** Asks the person about a call; `grant`: what "for this conversation" would add, if it may be offered. */
    const askPerson = async (name: string, input: Record<string, unknown>, why: string, grant: { label: string; updates: unknown[] } | null, abort?: AbortSignal): Promise<Permission> => {
      const ask = o.onAsk;
      if (!ask || !turn || live !== me) return { behavior: 'deny', message: 'Nobody can approve this call now. Do not try it another way.' };
      const step = stepOf(name, input);
      if (detailCut(name, input)) {
        o.onDenied?.({ ...step, detail: detailOf(name, input), why: TOO_LONG_MESSAGE, cut: true });
        return { behavior: 'deny', message: TOO_LONG_MESSAGE };
      }
      const signal = abort ? AbortSignal.any([asks.signal, abort]) : asks.signal;
      if (signal.aborted) return { behavior: 'deny', message: 'The turn is over.' };
      waiting++;
      clearTimeout(silent);
      let answer: PermissionAnswer;
      try {
        const gone = new Promise<PermissionAnswer>(r => signal.addEventListener('abort', () => r('deny'), { once: true }));
        answer = await Promise.race([ask({ ...step, detail: detailOf(name, input), ...(why ? { why } : {}), ...(grant ? { session: grant.label } : {}) }, signal), gone]);
      } catch {
        answer = 'deny';
      } finally {
        waiting--;
        heard();
      }
      if (signal.aborted || answer === 'deny') return { behavior: 'deny', message: 'The person did not allow this call. Do not try it another way; say what you could not do.' };
      return {
        behavior: 'allow',
        updatedInput: input,
        ...(answer === 'session' && grant ? { updatedPermissions: grant.updates } : {}),
      };
    };
    /** A browser call: reading runs, anything else is the person's to allow, each time. */
    const browserCall = async (name: string, input: Record<string, unknown>, abort?: AbortSignal): Promise<Permission> => {
      const p = browserReads(name, input, new Set(o.trusted?.() ?? [])) ? ({ behavior: 'allow', updatedInput: input } as const) : await askPerson(name, input, '', null, abort);
      return p.behavior === 'allow' ? { behavior: 'allow', updatedInput: browserInput(name, input) } : p;
    };
    const canUseTool = async (name: string, input: Record<string, unknown>, opts: AskOptions = {}): Promise<Permission> => {
      const guarded = guard(name, input);
      if (guarded) return { behavior: 'deny', message: guarded };
      if (name.startsWith(BROWSER_PREFIX)) return browserCall(name, input, opts.signal);
      const grant = !opts.suppressAlwaysAllowRule && !opts.autoModeUnchecked ? sessionGrant(opts.suggestions ?? []) : null;
      const why = [opts.title, opts.decisionReason, opts.description].filter((x, i, all): x is string => !!x?.trim() && all.indexOf(x) === i).join(' — ');
      return askPerson(name, input, why, grant, opts.signal);
    };
    const q = sdk.query({
      prompt: input,
      options: {
        cwd,
        pathToClaudeCodeExecutable: claudePath()!,
        // Replaces the whole environment. A startup failure (no sandbox) ends with a result that says why.
        env: { ...process.env, ...QUIET, CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1' },
        ...(noShell ? {} : { sandbox: sandboxOf(designs, specfitDir()) }),
        ...(o.model ? { model: o.model } : {}),
        ...(session ? { resume: session } : {}),
        systemPrompt: o.system,
        // Claude Code's own tools and the person's own settings, as in their CLI; auto mode decides, and asks through canUseTool.
        tools: { type: 'preset', preset: 'claude_code' },
        settingSources: ['user'],
        permissionMode: 'auto',
        canUseTool,
        strictMcpConfig: true,
        allowedTools: o.tools.map(t => `mcp__specfit__${t.name}`),
        disallowedTools: [...guardRules(o.design, specfitDir(), designs), ...(noShell ? COMMAND_TOOLS : [])],
        hooks: {
          PreToolUse: [
            ...[EDIT_TOOLS.join('|'), SHELL_TOOLS.join('|')].map(matcher => ({
              matcher,
              hooks: [
                async (h: { tool_name?: string; tool_input?: unknown }) => {
                  const guarded = guard(h.tool_name ?? '', h.tool_input);
                  return guarded ? deny(guarded) : {};
                },
              ],
            })),
            {
              // The browser is decided here, before auto mode: reading runs, an action waits for the person.
              matcher: `${BROWSER_PREFIX}.*`,
              timeout: ASK_HOOK_S,
              hooks: [
                async (h: { tool_name?: string; tool_input?: unknown }, _id: string | undefined, opts?: { signal?: AbortSignal }) => {
                  const name = h.tool_name ?? '';
                  const input = (h.tool_input && typeof h.tool_input === 'object' ? h.tool_input : {}) as Record<string, unknown>;
                  const guarded = guard(name, input);
                  if (guarded) return deny(guarded);
                  const p = await browserCall(name, input, opts?.signal);
                  return p.behavior === 'deny' ? deny(p.message) : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: p.updatedInput } };
                },
              ],
            },
          ],
        },
        mcpServers: {
          ...(node ? { browser: browserServer(node) } : {}),
          specfit: sdk.createSdkMcpServer({
            name: 'specfit',
            version: '1',
            alwaysLoad: true,
            tools: o.tools.map(t => ({
              ...sdk.tool(t.name, t.description, t.shape(z), async (args: unknown) => {
                const { ok, text } = live === me && turn ? t.run(args) : { ok: false, text: o.stopped };
                return { ...(ok || text.length > MAX_ERROR ? {} : { isError: true }), content: [{ type: 'text', text }] };
              }),
              ...(t.long ? { _meta: LONG } : {}),
            })),
          }),
        },
        verbatimPrompts: true, // an "@path" in the design must not pull in a file
        includePartialMessages: true, // a long answer being written is output too
        stderr: (s: string) => void (stderr = (stderr + s).slice(-4000)),
      },
    });
    const me: Live = { push: input.push, close: () => (input.end(), q.close()) };

    const onMessage = (m: Message) => {
      heard();
      if (m.type === 'assistant') {
        for (const b of m.message?.content ?? []) {
          if (b.type !== 'tool_use' || !b.id || !b.name) continue;
          calls.set(b.id, { name: b.name, input: b.input });
          if (calls.size > 500) calls.delete(calls.keys().next().value!);
          // Its own tools show what they do in their own way; a subagent's steps are its own.
          if (turn && !m.parent_tool_use_id && !b.name.startsWith('mcp__specfit__')) o.onTool?.(stepOf(b.name, b.input));
        }
      }
      if (m.type === 'system' && m.subtype === 'permission_denied' && turn && m.tool_name) {
        const call = m.tool_use_id ? calls.get(m.tool_use_id) : undefined;
        const input = call?.input ?? {};
        if (!guard(m.tool_name, input))
          o.onDenied?.({ ...stepOf(m.tool_name, input), detail: detailOf(m.tool_name, input), ...(detailCut(m.tool_name, input) ? { cut: true } : {}), why: m.decision_reason || (typeof (m as { message?: unknown }).message === 'string' ? ((m as { message?: unknown }).message as string) : '') });
      }
      if (m.type === 'assistant' && !m.parent_tool_use_id) {
        // With `error` set, the text is the CLI's, not the agent's; it comes again in the result.
        if (m.error) login ||= m.error === 'authentication_failed' || m.error === 'oauth_org_not_allowed';
        else if (turn) for (const b of m.message?.content ?? []) if (b.type === 'text' && b.text?.trim()) o.onText(b.text);
      }
      if (m.type !== 'result') return;
      if (!noShell && noSandbox(m) && turn && mod) {
        // The same turn again, with no shell: never a shell without the sandbox.
        noShell = true;
        tellNoShell();
        drop();
        live = start(mod);
        live.push(turnText);
        return;
      }
      if (m.is_error || !m.session_id) return failed(m.result || m.errors?.join('\n') || 'the agent failed', login);
      session = m.session_id;
      finish({ ok: true, session });
      clearTimeout(idle);
      idle = setTimeout(drop, limits.idleMs);
    };
    void (async () => {
      let why = 'claude ended before it answered';
      try {
        for await (const m of q) {
          if (live !== me) return;
          onMessage(m);
        }
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      }
      if (live !== me) return;
      drop();
      failed([why, stderr.trim()].filter(Boolean).join('\n'), login);
    })();
    return me;
  };

  return {
    running: () => turn?.ended ?? settling,
    send: text =>
      new Promise(resolve => {
        if (closed) return resolve({ ok: false, reason: 'stopped', detail: 'the session is closed' });
        if (turn) return resolve({ ok: false, reason: 'agent', detail: 'a turn is running already' });
        const state = sdkState();
        if (state !== 'ready') return resolve({ ok: false, reason: 'missing', detail: state === 'noCli' ? 'claude is not on the PATH' : 'the Claude Agent SDK is not installed' });
        const { promise: ended, resolve: end } = Promise.withResolvers<TurnEnd>();
        const guard = o.design ? { marks: null as Promise<TurnMarks> | null, release: () => {} } : null;
        const mine = (turn = { resolve: end, ended, guard });
        asks = new AbortController();
        resolve(ended);
        clearTimeout(idle);
        heard();
        void (async () => {
          try {
            await settling;
            if (turn !== mine) return;
            if (guard && o.design) {
              // A hand edit since the last turn is the person's (markTurn); from then on, the agent's is held.
              guard.marks = markTurn(o.design, designs);
              guard.release = holdForeign(o.design);
              await guard.marks;
            }
            if (turn !== mine) return;
            const loaded = live ? null : (mod ??= await load());
            if (turn !== mine) return;
            if (node === undefined) {
              // Looking for node is not the agent being silent: the silence clock stops while it runs.
              clearTimeout(silent);
              waiting++;
              try {
                node = await browserNode();
              } finally {
                waiting--;
              }
              if (turn !== mine) return;
              if (!node) o.onDenied?.({ tool: 'browser', kind: 'browser', summary: 'browser', detail: '', why: NO_BROWSER_MESSAGE, cut: true, notice: 'noBrowser' });
              heard();
            }
            if (loaded) live = start(loaded);
            turnText = text;
            live!.push(text);
          } catch (e) {
            if (turn === mine) failed(e instanceof Error ? e.message : String(e));
          }
        })();
      }),
    stop: () => {
      if (turn) finish({ ok: false, reason: 'stopped', detail: 'stopped' });
    },
    close: () => {
      closed = true;
      if (turn) finish({ ok: false, reason: 'stopped', detail: 'the session was closed' });
      drop();
    },
  };
}
