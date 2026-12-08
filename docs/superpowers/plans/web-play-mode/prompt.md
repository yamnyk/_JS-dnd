## Goal
Make `bash play.sh` open the game as a local web page: the real Claude Code terminal rendered in the browser, with a side panel showing hero stats, a mini-map (full map on click), the current location, and the fight enemy or the people here. The terminal path stays available through a flag. This lets friends and subscribers play with a friendlier screen while every player still uses their own Claude Code login.

## Context
- `play.sh` runs `claude "/play" --model sonnet ... --allowedTools ...`, handles `--tts`, and passes other arguments (for example `--continue`) to Claude Code. It is covered by `tests/play-sh.test.js` (listed, not opened).
- The bottom bar is the project status line (`.claude/settings.json`, `game/statusline.js`). It also feeds stamina: `game/stamina.js` `parsePayload` reads `rate_limits.five_hour` from Claude Code's payload and records it. Removing the status line would stop stamina updates.
- Panel data exists as read-only modules: `heroLineInfo` in `game/hero-line.js`, `openFight`/`stateOf`/`openMove` in `game/fight-state.js`, `readVitals`, `countItems`, `currentDetour`. NPCs have only name, description, voice (`world_npcs`, `improv_npcs`); nothing records who the hero last talked to.
- The map: `game/map.js` `renderMap` draws plain text only. The six fixed places, grid cells and roads are in `world/skeleton.js` (`SKELETON`); invented places are in the `detours` table (`dir`, `parent_id`, `visited_at`) and the roads walked are in `travel_log`. No function returns this as structured data.
- `package.json` has only devDependencies; the README tech stack says the game itself has zero npm dependencies. CLAUDE.md says the hook, `resume` and status line must never import `game/dice.js` or `game/rolls.js` (pinned by `tests/game/play-hook-tamper.test.js`).
- Probe on Node 25.8.1, macOS arm64: `node-pty@1.1.0` installs from a prebuilt binary (prebuilds exist only for darwin and win32, so Linux compiles from source), but the first spawn fails with `posix_spawnp failed` until `prebuilds/<platform>/spawn-helper` gets `chmod +x`.

## Decisions
- Web mode is the default of `play.sh`; `-t` and `--terminal` start today's terminal path unchanged, because web should be the first thing a player sees. `--tts` and pass-through arguments keep working in both modes.
- Runtime dependencies `node-pty` and `ws`, installed by `setup.sh`, because Node has no built-in PTY or websocket server and this is the standard stack. The accepted cost is breaking the zero-dependency claim, which the README must then state honestly.
- Node stays at 25.8.1. I first asked for a different Node for stability; after the probe I chose to keep 25.8.1 and have `setup.sh` restore the `spawn-helper` exec bit and run a PTY smoke test, because the probe showed that is the only blocker on this Node.
- The status line runs silent in web mode: `play.sh` sets an environment variable, `game/statusline.js` still records the stamina reading and prints nothing, and the web panel shows stamina from the DB. Terminal mode is unchanged. This is because stamina depends on the status line payload, so removing the line would break it.
- Panels: hero stats and stamina, current location, a mini-map with a button for the full world map, the open fight enemy (name, tier, HP, AC) during a fight and otherwise the people at the hero's place (name, description), plus open side quests, moves and items. No new "who am I talking to" record, because it avoids schema work for a first version.
- The map is drawn as an SVG, mini and full, from one new read-only function that combines `SKELETON`, `detours` and `travel_log`. `game/map.js` text stays, and a test keeps the two in agreement, because the data is split between code and DB and an image needs it structured.
- Front end is plain HTML, CSS and ES modules with a small `render(state)` per panel, and `xterm.js` plus its fit addon vendored with a checksum like `game/dice.sha256`, served by the local Node server. No build step, because a beginner's `git pull` must keep working. I adopted the devil's advocate on this; Preact via import map is allowed later only if panels get painful.
- Security: bind to `127.0.0.1` on a random free port, a random token per launch required by the websocket, and reject any other `Origin`, because a websocket into a PTY is a shell on the player's machine.
- Launch prints the tokenised URL and does not open the browser, so headless and remote machines are not surprised, because opening a browser is not always possible or wanted.
- When web mode cannot start, `play.sh` stops with an error that names the cause, the exact fix, and `bash play.sh -t` to play meanwhile. I dismissed the pushback for a silent fallback, because a hard failure is impossible to miss.
- The player keeps writing quest files in their own editor; an editor panel is deferred. The desktop wrapper (Tauri or Electron) is a separate later stage; the server must be reusable by it, because the editor adds attack surface and the wrapper adds packaging work that should not block web mode.
- Tracking: after plan approval, create a GitHub issue and a "JS D&D" board card, with my confirmation before anything is created, because CLAUDE.md requires asking before outward-facing actions.
- Verification: automated `node --test` coverage using a fake `claude` script in the PTY, plus a short live-check list for me with a real Claude Code session, because the PTY and a real Master cannot be fully tested without a live login.

## Scope
In: web mode of `play.sh`, the `-t`/`--terminal` flag, the local PTY and websocket server, the panels, the SVG map data function, silent status line mode, `setup.sh` changes, README.md and README.uk.md updates, tests.
Out: code editor panel and desktop wrapper (see `deferred.md`); any change to game rules, quests, dice, or the Master's brief; hosting for other people, because that would share one subscription.

## Constraints
- No em-dash or en-dash anywhere, and no Claude attribution in commits (CLAUDE.md rules).
- Player-facing strings in the web page and server messages live in `game/locales/{en,uk}.js` or the project's equivalent, and any new Ukrainian text goes into `docs/i18n/uk-review-checklist.md`, because Ukrainian stays a draft until I review it.
- The server and panel code must not import `game/dice.js` or `game/rolls.js`, and panels only read the DB, so the sealed dice and tamper rules stay intact.
- The game DB stays the only game state; deterministic work stays in scripts.
- Run `npm run lint`, `npm run format:check` and `node --test` before each push; commits go to origin/main after each finished piece and never force-push.

## Success criteria
- `node --test` passes, including new tests for flag parsing, the token and Origin rejection, bytes both ways through a fake `claude` in the PTY, the silent status line still recording stamina, panel data reads, and a check that the web code never imports the sealed dice files.
- `bash play.sh` prints a URL that shows the terminal and the panels; `bash play.sh -t` behaves exactly as before.
- Breaking `node-pty` makes `bash play.sh` stop with the cause, the fix and the `-t` hint.
- A live-check list for me is written and covers a real `/play` session, stamina updating, the map after `go` and `detour enter`, a fight card, and Ukrainian text.

## Investigate first
Read `play.sh` with `tests/play-sh.test.js`, `game/statusline.js`, `game/hero-line.js`, `game/fight-state.js`, `game/map.js`, `world/skeleton.js`, `game/play-hook.js`, `setup.sh` and `tests/setup.test.js`, the README tech stack and its readme tests, and the design spec. Verify with `claude --help` that `-t` does not clash with a Claude Code flag. Confirm how Claude Code behaves when its status line prints nothing.

## Execution
- Choose single-agent or multi-agent execution by task size, and say why in the plan. Multi-agent work is allowed; the Workflow tool runs only if I reply "use a workflow".
- Keep every task in Claude Code's task list (pending, in progress, done, parked) and mirror it to `status.md` next to this prompt as work moves.
- Deferred tasks and questions live only in `deferred.md` next to this prompt, grouped by the stage where they get picked up. Read it before planning and do not plan its open items into this stage.
- When a task is blocked by something nobody decided, add it to `deferred.md` in the matching named stage (or a new one) with reason, what it blocks, who and when, mark it parked in the task list, and keep going on the other tasks.
- Read `da-log.md` next to this prompt before planning; points I dismissed there are settled.

## How to work with me
- Do not assume anything. The Decisions section is settled; do not reopen it, and list anything you could not verify.
- Ask only about blockers the Q&A did not cover, with AskUserQuestion, before drafting the plan; every question offers "Defer to next stage". After that, park new gaps in `deferred.md` and keep going.
- Do not write or change files until I approve the plan, except appending your devil's advocate pass to `da-log.md`.

## Plan requirements
- Ordered, independently verifiable steps; each names the files it touches and how it is verified.
- Riskiest step first; call out risks, edge cases, test strategy and rollback where relevant.
- Before presenting, run a devil's advocate pass on your draft as described in `~/.claude/skills/plan-prompt/devils-advocate.md`, append it to `da-log.md`, get my verdict on each point, and fix what you adopt.
- Flag every decision that is mine. Be concise and do not restate this prompt.
