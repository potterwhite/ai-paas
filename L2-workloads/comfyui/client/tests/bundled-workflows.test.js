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
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const readJson = async (url) => JSON.parse(await readFile(url, 'utf8'));
const uiWorkflow = await readJson(new URL(
  '../../assets/workflows/1_t2i_文生图.json',
  import.meta.url,
));
const apiPrompt = await readJson(new URL(
  '../../assets/workflows/api/minimax_h3_text_to_image.prompt.json',
  import.meta.url,
));

test('every bundled workflow manifest row matches file bytes and sha256', async () => {
  const manifest = await readFile(
    new URL('../../manifests/assets.tsv', import.meta.url),
    'utf8',
  );
  const rows = manifest.split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('\t'));

  for (const columns of rows) {
    assert.equal(columns.length, 6, `six TSV columns: ${columns.join(' | ')}`);
    const [type, source, , filename, bytes, sha256] = columns;
    if (type !== 'workflow' || source !== 'bundled') continue;

    const data = await readFile(new URL(
      `../../assets/workflows/${filename}`,
      import.meta.url,
    ));
    assert.equal(data.length, Number(bytes), `${filename} byte size`);
    assert.equal(
      createHash('sha256').update(data).digest('hex'),
      sha256,
      `${filename} sha256`,
    );
  }
});

test('H3 T2I canvas links and slot references are internally consistent', () => {
  const nodes = new Map(uiWorkflow.nodes.map((node) => [node.id, node]));
  const links = new Map(uiWorkflow.links.map((link) => [link[0], link]));

  for (const link of uiWorkflow.links) {
    assert.equal(link.length, 6);
    const [linkId, originId, originSlot, targetId, targetSlot, type] = link;
    const origin = nodes.get(originId);
    const target = nodes.get(targetId);
    assert.ok(origin, `link ${linkId} origin exists`);
    assert.ok(target, `link ${linkId} target exists`);
    assert.ok(origin.outputs[originSlot], `link ${linkId} origin slot exists`);
    const input = target.inputs[targetSlot];
    assert.ok(input, `link ${linkId} target slot exists`);
    assert.equal(input.link, linkId, `link ${linkId} is referenced by target input`);
    assert.equal(input.type, type, `link ${linkId} target type`);
    assert.ok(
      origin.outputs[originSlot].links.includes(linkId),
      `link ${linkId} is listed by origin output`,
    );
  }

  for (const node of uiWorkflow.nodes) {
    for (const input of node.inputs || []) {
      if (input.link === null || input.link === undefined) continue;
      assert.ok(links.has(input.link), `${node.id}.${input.name} link exists`);
      assert.equal(links.get(input.link)[3], node.id);
    }
  }
});

test('H3 T2I API prompt matches the canvas graph and has no reference-image inputs', () => {
  const uiNodes = new Map(uiWorkflow.nodes.map((node) => [String(node.id), node]));
  assert.deepEqual(Object.keys(apiPrompt).sort(), [
    '29', '30', '31', '32', '33', '38', '42', '43', '9',
  ]);

  for (const [nodeId, node] of Object.entries(apiPrompt)) {
    const uiNode = uiNodes.get(nodeId);
    assert.ok(uiNode, `API node ${nodeId} exists in canvas`);
    assert.equal(node.class_type, uiNode.type);

    for (const [inputName, value] of Object.entries(node.inputs)) {
      if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string') {
        continue;
      }
      const uiInput = uiNode.inputs.find((input) => input.name === inputName);
      assert.ok(uiInput, `${nodeId}.${inputName} exists in canvas`);
      const link = uiWorkflow.links.find((candidate) => candidate[0] === uiInput.link);
      assert.ok(link, `${nodeId}.${inputName} has a canvas link`);
      assert.equal(String(link[1]), value[0], `${nodeId}.${inputName} source node`);
      assert.equal(link[2], value[1], `${nodeId}.${inputName} source slot`);
    }
  }

  assert.equal(apiPrompt['32'].inputs.prompt[0], '43');
  assert.equal(apiPrompt['32'].inputs.width, 2048);
  assert.equal(apiPrompt['32'].inputs.height, 2048);
  assert.equal(Object.keys(apiPrompt['32'].inputs).some((key) => key.startsWith('images.')), false);
  assert.equal(apiPrompt['9'].class_type, 'SaveImage');
});
