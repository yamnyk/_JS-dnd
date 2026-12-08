// Web mode preflight: are the runtime dependencies installed, and can node-pty start a program? play.sh and
// setup.sh run this. It prints one line saying what is wrong and what to run, and exits 1; it exits 0 when
// web mode can start. Nothing here touches the game database or the sealed dice files.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// npm drops the exec bit of the node-pty helper, and the first spawn then fails with posix_spawnp.
export function fixSpawnHelpers(root = REPO) {
  const prebuilds = join(root, 'node_modules', 'node-pty', 'prebuilds');
  if (!existsSync(prebuilds)) return 0;
  let fixed = 0;
  for (const platform of readdirSync(prebuilds)) {
    const helper = join(prebuilds, platform, 'spawn-helper');
    if (!existsSync(helper)) continue;
    chmodSync(helper, 0o755);
    fixed += 1;
  }
  return fixed;
}

const DEPENDENCIES = ['node-pty', 'ws', '@xterm/headless', '@xterm/addon-serialize'];

// Returns null when web mode can start, or { cause, fix } with plain words for the player.
export async function checkWeb(root = REPO, { onStep = () => {} } = {}) {
  const missing = DEPENDENCIES.filter((name) => !existsSync(join(root, 'node_modules', name)));
  if (missing.length) {
    return { cause: `the web mode packages are not installed (${missing.join(', ')})`, fix: 'bash setup.sh' };
  }
  onStep('The web mode packages are installed');
  fixSpawnHelpers(root);
  try {
    const pty = require(join(root, 'node_modules', 'node-pty'));
    await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('the test program did not finish in 5 seconds')), 5000);
      const child = pty.spawn(process.execPath, ['-e', 'process.stdout.write("pty-ok")'], { cols: 80, rows: 24 });
      let seen = '';
      child.onData((data) => (seen += data));
      child.onExit(() => {
        clearTimeout(timer);
        if (seen.includes('pty-ok')) done();
        else fail(new Error('the test program printed nothing'));
      });
    });
  } catch (error) {
    return {
      cause: `a terminal could not be started (${error.message})`,
      fix: 'bash setup.sh, and on Linux install a C++ compiler and make first (for example sudo apt install build-essential python3)',
    };
  }
  onStep('A terminal can be started on this machine');
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // --log prints one line per finished check (play.sh uses it); setup.sh runs it quietly.
  const { styler } = await import('./banner.js');
  const style = styler({ tty: process.stdout.isTTY, noColor: Boolean(process.env.NO_COLOR) });
  const onStep = process.argv.includes('--log') ? (text) => console.log(style.ok(text)) : undefined;
  const problem = await checkWeb(REPO, { onStep });
  if (problem) {
    console.error(
      `Web mode cannot start: ${problem.cause}.\nFix: ${problem.fix}\nYou can play in the terminal meanwhile: bash play.sh -t`,
    );
    process.exit(1);
  }
}
