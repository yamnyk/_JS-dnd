// What the terminal that ran play.sh shows in web mode: one line for every step that finished, then the address
// as a link. On a terminal the link is a real hyperlink (OSC 8: iTerm2, Kitty, WezTerm, VS Code, GNOME Terminal and
// others make it clickable), with the plain address under it for terminals that only know how to click a plain
// address, such as macOS Terminal. When the output is a pipe or a file there are no escape codes at all.
const ESC = String.fromCharCode(27);
const hyperlink = (url, text) => `${ESC}]8;;${url}${ESC}\\${text}${ESC}]8;;${ESC}\\`;

export function styler({ tty = false, noColor = false } = {}) {
  const paint = (code, text) => (tty && !noColor ? `${ESC}[${code}m${text}${ESC}[0m` : text);
  return {
    ok: (text) => `  ${paint('32', '✓')} ${text}`,
    dim: (text) => paint('2', text),
    heading: (text) => paint('1', text),
    link: (url, label) => (tty ? paint('1;4;36', hyperlink(url, label)) : url),
  };
}

// The block printed once the server is listening. `label` is the clickable words (from the caller, so this file
// holds no prose of its own).
export function linkBlock(url, { tty = false, noColor = false, label, stop } = {}) {
  const style = styler({ tty, noColor });
  if (!tty) return [url, stop].filter(Boolean).join('\n');
  return ['', `  ${style.link(url, label)}`, `  ${style.dim(url)}`, '', stop ? `  ${style.dim(stop)}` : null]
    .filter((line) => line !== null)
    .join('\n');
}
