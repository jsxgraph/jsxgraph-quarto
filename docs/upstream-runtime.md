# Bundled JSXGraph runtime

The [runtime record](../_extensions/jsxgraph/upstream-runtime.json) sets
`runtimeVersion` once. The Quarto filter reads it from the installed extension
to build the default jsDelivr URLs for JavaScript and CSS. Offline boards use
the same release from npm. Rendering requires no release lookup.

## Updating the release

From the repository root, replace `X.Y.Z` with an exact release number and run

```sh
python3 scripts/fetch-upstream-runtime.py --update X.Y.Z
python3 scripts/fetch-upstream-runtime.py --check
```

The update resolves the Git commit of tag `vX.Y.Z`, reads the npm integrity
value for `jsxgraph@X.Y.Z` and verifies the archive and package identity.
It copies the original JavaScript, CSS and licence files and records their
SHA-256 hashes. Review and commit the runtime record and bundled files together.
The Quarto extension version and minimum supported JSXGraph version are separate.

The GitHub workflow runs `--check`. It compares the npm archive and installed
files against the recorded integrity and hashes without writing anything.
Running the script without arguments restores the pinned files.

## Resize behaviour

1.14.2 contains the three upstream resize fixes of 22–24 October
(afe77cfe, 3e5ea5ff, 1096eb30; on `develop` as 2c9118da, 8440645e, 64282a36).
A board created while hidden keeps a bounding box its code set meanwhile, and
a board set up with `unitX`/`unitY`/`originX`/`originY` gets those units and
that origin when shown. In Chromium, 1.14.1 loses both and 1.14.2 keeps both
without help from the extension, so the extension no longer carries its own
code for boards created while hidden. The earlier pin, a build of the
unreleased 1.15.0-dev (`a3867ae`), is no longer needed: the rest of
1.15.0-dev is accessibility, keyboard and VML-removal work.

After the initial resize measurement, the bundled runtime fits the full requested
box of a `keepaspectratio` board when its container narrows. Two cases still
need the extension's help. The navigation bar's home button (`zoom100`) can
crop a narrow board. Also, a resize before the first observer delivery can
combine the new width with the old scale. For `boundingbox: [0, 6, 14, 0]`,
a board narrowed from 600×200 to 273×200 px then shows x from −2 to 6.19.
The bridge remembers requested boxes and records pans on the board's
`boundingbox` event, so a partial view during resizing cannot overwrite them.
The browser tests exercise an immediate resize with and without a pan.

The integration of upstream `main` at `a95610d` retains its `overflow:hidden`
on the iframe's `html,body`, suppressing frame scrollbars without replacing
the board's percentage container dimensions. Its old refresh loop is not
restored: JSXGraph's own ResizeObserver follows the container on every resize.
`tests/iframe-resize.browser.test.mjs` renders the actual sandboxed data iframe
with Quarto, repeatedly narrows and widens it, hides and shows it, and checks
canvas/SVG dimensions, percentage container styles, the whole box and home.

A truly hidden percentage-width board still has zero width until shown and
has no drawable hidden image. View recovery and hidden-image capture are
separate capabilities; a blank PNG must not be described as useful context.
