# Devil's advocate log

Task: web mode for play.sh (terminal in the browser with side panels).

### PTY bridge: node-pty + ws
- Source: Q&A
- Answer: npm node-pty + ws
- Pushback: Native build risk on Node 25.8.1 and a broken zero-dependency promise for beginners. Alternative: Python pty helper, or keep web opt-in until prebuilds are proven.
- Verdict: worth considering (user first asked for a different Node version; after a probe showed node-pty works on 25.8.1 once the spawn-helper exec bit is fixed, the user chose to keep 25.8.1)
- Result: node-pty + ws; Node stays 25.8.1; setup.sh fixes the exec bit and smoke tests the PTY.

### Front end: small framework + Vite
- Source: Q&A
- Answer: Small framework + Vite
- Pushback: Plain HTML, CSS, ES modules with xterm.js vendored and checksummed. A build step adds install failures and breaks "git pull and it works".
- Verdict: adopt
- Result: No build step. Plain HTML, CSS, ES modules; xterm.js and fit addon vendored with a checksum.

### Failure behavior: stop with an error
- Source: Q&A
- Answer: Stop with an error
- Pushback: Fall back to the terminal with a printed reason so a first-time player is never blocked.
- Verdict: dismiss
- Result: play.sh stops with an error naming the cause, the exact fix, and the `-t` way to play meanwhile.

### Plan mode: default flip timing
- Source: plan mode
- Answer: web reachable with `--web` until the final commit, then flip the default
- Pushback: make web the default from the first play.sh change; an opt-in flag means the final shape is untested until the end
- Verdict: adopt
- Result: web is the default from the first play.sh change, no `--web` flag; work on branch `web-play-mode`, merged to main after live checks and Gogi's go

### Plan mode: PTY on socket close
- Source: plan mode
- Answer: closing the socket ends the PTY, one connection at a time
- Pushback: a refresh mid-turn kills the Master; keep the PTY alive with a replay buffer
- Verdict: adopt (after asking whether a 256 KB buffer loses history: chose full scrollback)
- Result: the PTY survives page close; the server keeps a headless xterm (scrollback about 10000 lines) and replays it on reattach; a new connection replaces the old one
