#!/usr/bin/env bun
// specfit [name]: opens design/<name>/ in the browser. With no name it opens the
// only design, or lists them. A missing design.md is created from a one-line
// template. The process ends on Ctrl-C / SIGTERM, through process.exit.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PORT, isDesignName, startServer } from '../src/server.ts';

const USAGE = `usage: specfit [name] [--port N] [--no-open]

  specfit <name>   open design/<name>/design.md, creating it if missing
  specfit          open the only design, or list them`;

function args(argv: string[]) {
  let name: string | undefined;
  let port = DEFAULT_PORT;
  let open = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (a === '--no-open') open = false;
    else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) die('--port needs a port number');
    } else if (a.startsWith('-')) die(`unknown option ${a}\n\n${USAGE}`);
    else if (name === undefined) name = a;
    else die(`one design at a time\n\n${USAGE}`);
  }
  return { name, port, open };
}

function die(msg: string): never {
  console.error(`specfit: ${msg}`);
  process.exit(1);
}

function designs(designRoot: string): string[] {
  if (!existsSync(designRoot)) return [];
  return readdirSync(designRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && isDesignName(d.name) && existsSync(join(designRoot, d.name, 'design.md')))
    .map(d => d.name)
    .sort();
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

const opts = args(process.argv.slice(2));
const root = process.cwd();
const designRoot = join(root, 'design');
let name = opts.name;
if (name === undefined) {
  const all = designs(designRoot);
  if (!all.length) die('no design here yet. Start one with: specfit <name>');
  if (all.length > 1) {
    console.log(`Designs in ${designRoot}:\n${all.map(n => `  ${n}`).join('\n')}\n\nOpen one with: specfit <name>`);
    process.exit(0);
  }
  name = all[0]!;
}
if (!isDesignName(name)) die(`"${name}" is not a design name: use letters, digits, "-", "_" and ".", not starting with "."`);

const mdPath = join(designRoot, name, 'design.md');
if (!existsSync(mdPath)) {
  mkdirSync(join(designRoot, name), { recursive: true });
  writeFileSync(mdPath, `# ${name}\n`);
  console.log(`Created design/${name}/design.md`);
}

const server = startServer({ root, name, port: opts.port });
console.log(`Specfit: ${name} at ${server.url}  (Ctrl-C to stop)`);
if (opts.open) openBrowser(server.url);

const shutdown = async () => {
  await server.stop();
  process.exit(0);
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
