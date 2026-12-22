// GitHub issues and pull requests as references: their address, read through the `gh` of this machine
// (no shell, its own login), and the Markdown snapshot of what they say that the agent reads as context.
// A check (src/upstream.ts) writes a snapshot only when its text changed.

export interface IssueAddress {
  owner: string;
  repo: string;
  number: number;
  pull: boolean;
}

export interface Issue {
  url: string;
  /** owner/repo */
  repo: string;
  number: number;
  pull: boolean;
  title: string;
  /** OPEN, CLOSED or MERGED, as gh says it. */
  state: string;
  author: string;
  labels: string[];
  body: string;
  comments: { author: string; at: string; body: string }[];
}

/** Where issues are read from; the tests give a fake. */
export interface Issues {
  read(url: string): Promise<Issue>;
}

/** A snapshot is at most this long: the description is cut, and the oldest comments go first. */
export const ISSUE_MAX_BYTES = 24 * 1024;
const BODY_MAX_BYTES = 8 * 1024;
const GH_TIMEOUT_MS = 30_000;
const GH_MAX_OUTPUT = 8 * 1024 * 1024;

/** GitHub's own rule: letters, digits and single hyphens between them, so `--` never appears in an owner. */
const OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9])*$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** The issue or pull request an address names on github.com; null for anything else. */
export function parseIssueUrl(address: string): IssueAddress | null {
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || (u.hostname !== 'github.com' && u.hostname !== 'www.github.com') || u.port || u.username || u.password) return null;
  const [owner, repo, kind, n] = u.pathname.split('/').slice(1);
  if (!owner || !repo || !n || owner.length > 39 || !OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return null;
  if (kind !== 'issues' && kind !== 'pull') return null;
  if (!/^[1-9]\d{0,9}$/.test(n)) return null;
  return { owner, repo, number: Number(n), pull: kind === 'pull' };
}

/** Where a reference's snapshot is kept in the design, as `seen.source` names it. `--` after the owner cannot be part of it, so no two repos share a name. */
export const snapshotName = (a: IssueAddress) => `source/github-${a.owner.toLowerCase()}--${a.repo.toLowerCase()}-${a.number}.md`;

const STATE: Record<string, string> = { OPEN: 'Open', CLOSED: 'Closed', MERGED: 'Merged' };
export const stateName = (s: string) => STATE[s] ?? s;
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
const bytes = (s: string) => Buffer.byteLength(s);

/** `s` cut to at most `max` bytes, on a character. */
function cut(s: string, max: number): string {
  if (bytes(s) <= max) return s;
  const b = Buffer.from(s).subarray(0, max).toString();
  return b.endsWith('\uFFFD') ? b.slice(0, -1) : b;
}

/** The snapshot: the heading, a line of what it is, the description, then the comments, newest kept when it is long. */
export function issueMarkdown(i: Issue): string {
  const kind = i.pull ? 'pull request' : 'issue';
  const labels = i.labels.length ? ` · labels: ${i.labels.map(line).join(', ')}` : '';
  let body = i.body.trim() || '_No description._';
  if (bytes(body) > BODY_MAX_BYTES) body = `${cut(body, BODY_MAX_BYTES).trimEnd()}\n\n_The description is cut here; open the ${kind} for the rest._`;
  const head = [`# ${line(i.title) || `#${i.number}`}`, '', `${i.repo}#${i.number} · ${stateName(i.state)} · ${kind} opened by ${line(i.author) || 'someone'}${labels}`, i.url, '', body, '', `## Comments (${i.comments.length})`, ''].join('\n');
  const one = (c: Issue['comments'][number]) => `\n### ${line(c.author) || 'someone'} · ${c.at.slice(0, 10)}\n\n${c.body.trim()}\n`;
  const note = (n: number) => `\n_${n} earlier comments are not shown here; open the ${kind} for them._\n`;
  // Newest first, while they fit with the note that may have to go before them.
  let room = ISSUE_MAX_BYTES - bytes(head) - bytes(note(i.comments.length));
  const kept: string[] = [];
  for (let k = i.comments.length - 1; k >= 0; k--) {
    const c = one(i.comments[k]!);
    if (bytes(c) > room) {
      if (!kept.length && room > 200) kept.push(`${cut(c, room - 80).trimEnd()}\n\n_This comment is cut here._\n`);
      break;
    }
    kept.push(c);
    room -= bytes(c);
  }
  const left = i.comments.length - kept.length;
  return head + (left ? note(left) : '') + kept.reverse().join('');
}

const FIELDS = 'title,state,author,labels,body,comments';
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const login = (v: unknown) => (v && typeof v === 'object' ? str((v as { login?: unknown }).login) : '');

/** Issues read with the gh at `bin`, which waits at most `timeoutMs`. */
export function ghIssues(bin = 'gh', timeoutMs = GH_TIMEOUT_MS): Issues {
  return {
    async read(url) {
      const a = parseIssueUrl(url);
      if (!a) throw new Error(`${url} is not a GitHub issue or pull request`);
      let p: ReturnType<typeof Bun.spawn>;
      try {
        // The host is named, and GH_HOST left out: the address is on github.com, whatever gh is set up for.
        const { GH_HOST: _host, GH_REPO: _repo, ...env } = process.env;
        p = Bun.spawn([bin, a.pull ? 'pr' : 'issue', 'view', String(a.number), '--repo', `github.com/${a.owner}/${a.repo}`, '--json', FIELDS], {
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: 'cat' },
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT' || /ENOENT|No such file/.test(String(e))) throw new Error('gh is not installed: install the GitHub CLI, then run gh auth login');
        throw e;
      }
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        p.kill('SIGKILL');
      }, timeoutMs);
      try {
        const [out, err] = await Promise.all([capped(p.stdout as ReadableStream<Uint8Array>, () => p.kill('SIGKILL')), capped(p.stderr as ReadableStream<Uint8Array>, () => p.kill('SIGKILL'))]);
        const code = await p.exited;
        if (late) throw new Error(`gh did not answer within ${timeoutMs / 1000} s`);
        if (code !== 0) {
          const why = err.split('\n').map(s => s.trim()).find(Boolean) ?? `exit ${code}`;
          if (/gh auth login|not logged in|authentication/i.test(err)) throw new Error('gh is not logged in: run gh auth login in a terminal');
          throw new Error(`gh: ${why.slice(0, 300)}`);
        }
        let j: Record<string, unknown>;
        try {
          j = JSON.parse(out) as Record<string, unknown>;
        } catch {
          throw new Error('gh answered something that is not an issue');
        }
        if (!j || typeof j !== 'object' || typeof j.title !== 'string') throw new Error('gh answered something that is not an issue');
        const comments = Array.isArray(j.comments) ? j.comments : [];
        return {
          url,
          repo: `${a.owner}/${a.repo}`,
          number: a.number,
          pull: a.pull,
          title: j.title,
          state: str(j.state),
          author: login(j.author),
          labels: (Array.isArray(j.labels) ? j.labels : []).map(l => (l && typeof l === 'object' ? str((l as { name?: unknown }).name) : '')).filter(Boolean),
          body: str(j.body),
          comments: comments.filter(c => c && typeof c === 'object').map(c => ({ author: login((c as { author?: unknown }).author), at: str((c as { createdAt?: unknown }).createdAt), body: str((c as { body?: unknown }).body) })),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** A stream read as text, at most GH_MAX_OUTPUT bytes; past it, `over` is called and what came is kept. */
async function capped(s: ReadableStream<Uint8Array>, over: () => void): Promise<string> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const r = s.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    n += value.byteLength;
    if (n > GH_MAX_OUTPUT) {
      over();
      void r.cancel().catch(() => {});
      break;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export const liveIssues: Issues = ghIssues();
