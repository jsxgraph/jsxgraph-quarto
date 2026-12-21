import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanup, findQuarto, renderProject } from './support/render.mjs';

const quarto = findQuarto();
const skip = quarto ? false : 'Quarto not found';
function check(setting, expected) {
  const lines = ['---', 'title: Reload', 'filters: [jsxgraph]'];
  if (setting !== undefined) lines.push('jsxgraph:', '  reload: ' + setting);
  lines.push('---', '');
  for (const attr of ['', ' reload=false', ' reload=true']) {
    lines.push('```{.jsxgraph' + attr + '}', 'var board = JXG.JSXGraph.initBoard(BOARDID, {});', '```', '');
  }
  const r = renderProject({ quarto, doc: 'a.qmd', files: { 'a.qmd': lines.join('\n') } });
  try {
    assert.equal(r.status, 0, r.stderr);
    for (const snippet of ['showReload: true', 'window.location.reload()']) {
      assert.deepEqual(r.frames.map(f => f.html.includes(snippet)), [expected, false, true], snippet);
    }
  } finally { cleanup(r.dir); }
}

for (const setting of [undefined, false, true]) {
  test('block reload overrides the document setting ' + setting, { skip }, () => check(setting, setting === true));
}
