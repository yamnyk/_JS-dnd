# Vendored browser code

Copied unchanged from the npm packages below (the `sourceMappingURL` comment lines are removed, because the map
files are not shipped). Nothing in this folder is edited by hand: `web/vendor.sha256` holds the checksum of each
file and `tests/web/vendor.test.js` checks them.

| File | Package | Version | License |
| --- | --- | --- | --- |
| `xterm.mjs`, `xterm.css` | `@xterm/xterm` (`lib/xterm.mjs`, `css/xterm.css`) | 6.0.0 | MIT, see `LICENSE-xterm` |
| `addon-fit.mjs` | `@xterm/addon-fit` (`lib/addon-fit.mjs`) | 0.11.0 | MIT |

To update: `npm pack @xterm/xterm@<version>` in an empty folder, copy the files the same way, change the versions
above, and run `node web/seal-vendor.js`.
