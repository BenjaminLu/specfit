// Runs one apply round in its own process, so a test can kill Specfit mid-round.
// argv: <design dir> <fake agent script> [throw]: with `throw`, an uncaught error
// is thrown once the agent has started, as a bug elsewhere in the server would.
import { applyRound } from '../src/agent.ts';
import { DesignStore } from '../src/store.ts';

const [dir, fake] = process.argv.slice(2) as [string, string, string?];
const store = new DesignStore(dir);
store.addComment(['sequence:booking#m4'], '改一下這步');
const round = applyRound(store, { agent: { command: [process.execPath, fake], loginHint: '' }, lang: 'en' }, { timeoutMs: 60_000 });
if (process.argv[4] === 'throw') {
  setTimeout(() => {
    throw new Error('a bug in some request');
  }, 1000);
}
await round;
process.exit(0);
