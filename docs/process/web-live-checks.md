# Web mode live checks

What the automated tests cannot see: a real Claude Code, a real browser, and a real Master. Do these once with `bash play.sh` on the branch `web-play-mode` before it is merged. Tick a line when it works, and write what you saw when it does not.

## Start and stop

- [ ] `bash setup.sh` finishes, and prints nothing about web mode when `node-pty` works.
- [ ] `bash play.sh` prints a check mark line for each finished step (Claude Code, Node.js, packages, terminal, server), then a link "Open the game in your browser" with the plain address under it, and does not open a browser itself.
- [ ] The link is clickable in your terminal (iTerm2, Kitty, WezTerm, VS Code and others); in a terminal without hyperlinks the plain address under it can be clicked or copied.
- [ ] Opening that address shows the terminal on the left and the panels on the right. The address bar becomes `http://127.0.0.1:<port>/` with no token in it.
- [ ] Opening the same address without the token (type the port only) says "Open the address that play.sh printed." and shows no game.
- [ ] Ctrl+C in the shell that ran `bash play.sh` ends the game, and no `claude` process is left (`pgrep -fl claude`).
- [ ] `bash play.sh -t` plays in the terminal exactly as before, with the status line at the bottom.

## The terminal in the page

- [ ] `/play` starts, and the Master's text, colors, and the choice prompts look right.
- [ ] Ukrainian text and the Cyrillic input in the terminal are not garbled or misaligned.
- [ ] Resizing the browser window redraws the terminal to the new size (the Master's text reflows, nothing is cut).
- [ ] Reloading the page brings back the whole conversation on screen, including what scrolled away, and the game keeps going.
- [ ] Opening a second tab takes the game over, and the first tab says another page took over.
- [ ] Pasting a long block of text works, and the arrow keys and Esc work in Claude Code's own prompts.
- [ ] Voice mode (`bash play.sh --tts`) still reads the NPCs aloud, as it does in the terminal.

## The panels

- [ ] Before a hero exists the side shows the empty-state text, and after the hero is made the hero card appears without a reload.
- [ ] Health, gold, honor, and items change on the page when the game changes them (win a fight, clear a quest, rest).
- [ ] Stamina moves, shows "estimated" only when there is no fresh reading, and the page and `bash play.sh -t` agree after a short while.
- [ ] After `go`, the place card and the mini-map follow the hero within about a second.
- [ ] After a detour (an invented place), the map shows it in its direction, the hero's box is marked, and "Zoom out" and "Back" move between levels.
- [ ] A place the Master only revealed is drawn dashed, and becomes solid after the hero visits.
- [ ] "Whole land" opens the six places with their roads; Escape and a click on the dark area close it.
- [ ] During a fight the enemy card shows name, tier, health, armor, and round, and goes back to the people list when the fight ends.
- [ ] Open errands and an open move show their title, attempts left, and the `player/...` file.
- [ ] A name with odd characters (angle brackets, quotes, emoji) shows as plain text.

## Language

- [ ] With a Ukrainian save every word on the page is Ukrainian, and the labels fit their boxes.
- [ ] With an English save every word is English.

## Failure messages

- [ ] Break `node-pty` (for example, rename `node_modules/node-pty`), run `bash play.sh`: it stops with the cause, the fix, and `bash play.sh -t`, and `bash play.sh -t` still works.
- [ ] Restore it, and run `bash setup.sh`: it installs again and web mode starts.
- [ ] On a copy set up before web mode (style tools installed, no `node-pty`), `bash setup.sh` installs the web packages.

## Ukrainian review

The new Ukrainian lines (`web.*` keys, `web_failed`, `web_hint`, the README paragraphs) are in `docs/i18n/uk-review-checklist.md`.
