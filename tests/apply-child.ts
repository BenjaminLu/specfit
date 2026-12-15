// Runs one apply round in its own process, so a test can kill Specfit mid-round.
// argv: <design dir> <fake agent script>
import { applyRound } from '../src/agent.ts';
import { DesignStore } from '../src/store.ts';

const [dir, fake] = process.argv.slice(2) as [string, string];
const store = new DesignStore(dir);
store.addComment(['sequence:booking#m4'], '改一下這步');
await applyRound(store, { agent: { command: [process.execPath, fake], loginHint: '' }, lang: 'en' }, { timeoutMs: 60_000 });
process.exit(0);
