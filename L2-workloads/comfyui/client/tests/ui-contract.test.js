// Copyright (c) 2026 PotterWhite
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { resultActionsFor } from '../js/batch.js';

const root = new URL('../', import.meta.url);
const readText = (path) => readFile(new URL(path, root), 'utf8');

test('every element referenced by getElementById exists in the client HTML', async () => {
  const [html, app] = await Promise.all([
    readText('index.html'),
    readText('js/app.js'),
  ]);
  const ids = new Set([...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));
  assert.ok(ids.size > 30);
  for (const id of ids) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
  assert.equal(html.includes('id="binding-fields"'), false);
});

test('batch results are below the composer and use a four-column grid contract', async () => {
  const [html, css] = await Promise.all([
    readText('index.html'),
    readText('styles.css'),
  ]);
  const composerEnd = html.indexOf('</main>');
  const batchStart = html.indexOf('id="task-heading"');
  const compareStart = html.indexOf('id="compare-card"');
  assert.ok(composerEnd > 0 && batchStart > composerEnd && compareStart > batchStart);
  assert.match(css, /\.job-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,/s);
  assert.match(css, /@media \(max-width: 1100px\)[^@]*\.job-grid\s*\{[^}]*repeat\(2,/s);
});

test('mask UI exposes one integrated region editor and explicit replacement wording', async () => {
  const html = await readText('index.html');
  assert.match(html, /id="mask-summary-preview"/);
  assert.match(html, /id="mask-file-input"/);
  assert.match(html, /id="toggle-mask-editor"/);
  assert.match(html, /采用并替换当前 mask/);
  assert.equal(html.includes('id="binding-fields"'), false);
});

test('result shortcuts are contextual and avoid a second composite after compositing', () => {
  assert.deepEqual(resultActionsFor('sam3-text-mask', true), {
    edit: false,
    repair: false,
    composite: false,
    samMask: true,
  });
  assert.deepEqual(resultActionsFor('h3-mask-repair', true), {
    edit: true,
    repair: true,
    composite: false,
    samMask: false,
  });
  assert.equal(resultActionsFor('image-composite', true).composite, false);
  assert.equal(resultActionsFor('h3-image-edit', true).composite, true);
  assert.equal(resultActionsFor('h3-image-edit', false).composite, false);
  assert.equal(resultActionsFor('h3-t2i', false).composite, false);
});

test('prompt expansion and resolution fields include decision guidance', async () => {
  for (const id of ['h3-image-edit', 'h3-mask-repair']) {
    const definition = JSON.parse(await readText(`workflows/${id}.definition.json`));
    assert.match(definition.bindings.promptExpansion.hint, /不会改变.*mask/);
    assert.match(definition.bindings.promptExpansion.hint, /耗时和显存/);
    assert.match(definition.bindings.megapixels.hint, /不是单纯放大|不是只改变/);
  }
  const mask = JSON.parse(await readText('workflows/h3-mask-repair.definition.json'));
  assert.match(mask.bindings.colorStrength.hint, /透视/);
  const sam = JSON.parse(await readText('workflows/sam3-text-mask.definition.json'));
  assert.match(sam.bindings.samQuery.hint, /不是图像修改指令/);
});

test('client uses the model-neutral AIGC name and runtime footer version', async () => {
  const [html, app] = await Promise.all([
    readText('index.html'),
    readText('js/app.js'),
  ]);
  assert.match(html, /<title>AIGC创作台 · ComfyUI<\/title>/);
  assert.match(html, /<h1>AIGC创作台<\/h1>/);
  assert.ok(html.includes('id="app-version"'));
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  assert.match(footer, /id="app-version"/);
  assert.equal(/\d+\.\d+\.\d+/.test(html), false, 'version must not be hardcoded in HTML');
  assert.match(app, /api\.getHealth\(\)/);
});

test('HD regeneration UI states that it is a new generation, not an upscale', async () => {
  const html = await readText('index.html');
  assert.match(html, /id="hd-regenerate-panel"/);
  assert.match(html, /id="hd-megapixels"/);
  assert.match(html, /id="hd-regenerate-btn"/);
  assert.match(html, /不是把当前图片直接放大/);
  assert.match(html, /不保证一模一样/);
  for (const id of ['h3-image-edit', 'h3-mask-repair']) {
    const definition = JSON.parse(await readText(`workflows/${id}.definition.json`));
    assert.equal(definition.bindings.megapixels.default, 4);
  }
});
