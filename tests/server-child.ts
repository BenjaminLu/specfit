// Starts a server, uses it (a read, a write, an open SSE stream), stops it, and
// then returns without process.exit: the process must end by itself.
// argv: <root> <name>
import { startServer } from '../src/server.ts';

const [root, name] = process.argv.slice(2) as [string, string];
const s = startServer({ root, name, port: 0 });
const events = await fetch(`${s.url}/api/events`);
const reader = events.body!.getReader();
await reader.read();
await (await fetch(`${s.url}/api/doc`)).json();
await fetch(`${s.url}/api/comments`, {
  method: 'POST',
  headers: { origin: s.url, 'content-type': 'application/json' },
  body: JSON.stringify({ target: 'prose:doc#p-goal', text: 'x' }),
});
await s.stop();
console.log('stopped');
