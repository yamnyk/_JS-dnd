# Deferred: Web mode for play.sh

Everything put off from this task, grouped by the stage where it should be picked up. This file is the only place deferred items are written; `prompt.md` and `status.md` point here.

Rules for whoever writes here (plan-prompt, plan mode, or a development agent):
- Name each stage by its theme, for example "Payments go-live" or "Admin polish", never by a number. Put a new item into the stage it fits; if none fits, add a new named stage.
- One entry per item, in the format below. Do not delete entries; mark them resolved.
- Order stages by when they should run, earliest first, and say in one line under each heading why the items belong together.

## ! Codebase restructure
A global restructure and refactor of the whole project that keeps every behavior as it is today. It comes before the other deferred stages because web mode, the map, the Master's invented content and the side quests have all been added to a layout that was not designed for them.

### Global restructure and refactor with no behavior change
 - Type: task
 - Deferred by: Q&A, on 2026-12-08
 - Reason: the layout has grown piece by piece (`game/` holds about 70 flat modules, and the read-only modules that the hook, `resume`, status line and web page rely on are separated from the dice-dependent ones only by comments and one tamper test). Restructuring in the middle of web mode would mix two risky changes.
 - Blocks: nothing in the web mode plan; the editor panel and desktop wrapper stages are easier after it.
 - Status: open

## Web play polish
Features on top of the working web mode, picked up once the terminal plus panels version is live-checked.

### Code editor panel
- Type: task
- Deferred by: Q&A, on 2026-12-08
- Reason: the player keeps their own editor for now; an editor adds a file-write endpoint and more security surface
- Blocks: nothing
- Status: open

## Desktop app
A Tauri or Electron wrapper around the same local server, after web mode is stable.

### Desktop wrapper
- Type: task
- Deferred by: Q&A, on 2026-12-08
- Reason: separate stage; needs native module bundling, signing warnings and an update path; the web server must stay reusable for it
- Blocks: nothing
- Status: open
