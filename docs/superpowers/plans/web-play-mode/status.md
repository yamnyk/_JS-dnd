# Status: Web mode for play.sh

Last updated: 2026-12-08 by main session

Mirror of Claude Code's task list for this work. Update a row whenever a task changes state.

## Tasks

| # | Task | State | Owner | Notes |
|---|---|---|---|---|
| 1 | Spike: real claude in node-pty, silent status line, env var reaches it | done | main session | Notes in the plan file; blank row left, no error |
| 2 | Pinned dependencies, setup.sh install and exec bit fix, web/check.js | done | main session | commit 879e423 |
| 3 | Read-only state layer: game/map-data.js, game/web-state.js, web.* strings | done | main session | commit dd49869 |
| 4 | Server: PTY, token, Host and Origin, headless screen replay, state feed | done | main session | commit b75dac9 |
| 5 | Front end: page, panels, SVG map, vendored xterm.js with checksums | done | main session | commit cc57dfd; looked at by Gogi, fine |
| 6 | play.sh web default with -t/--terminal, silent status line, tests | done | main session | commit 69a5b69 |
| 7 | Docs and live-check list | done | main session | commit 6595e56 |
| 8 | GitHub issue | done | main session | issue #17 (no board card, Gogi's choice) |
| 9 | Live checks with a real Claude Code, then merge to main | done | Gogi | merged to main (0b808c6) on 2026-12-08; Gogi's word that the live checks pass, not a ticked list |

States: pending, in progress, done, parked.

A parked task gets its full entry in `deferred.md` (reason, what it blocks, who and when, stage); its row here only says "see deferred.md".
