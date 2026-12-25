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

import {
  assertWorkflowTemplate,
  defaultValues,
  normalizeSubmission,
  randomSeed,
  WorkflowValidationError,
} from '../js/workflow.js';

const readJson = async (url) => JSON.parse(await readFile(url, 'utf8'));
const indexUrl = new URL('../workflows/index.json', import.meta.url);
const index = await readJson(indexUrl);
const entries = [];
for (const item of index.workflows) {
  const definitionUrl = new URL(item.definition, indexUrl);
  const definition = await readJson(definitionUrl);
  const template = await readJson(new URL(item.template, definitionUrl));
  entries.push({
    id: item.id,
    definition,
    template,
    ui: item.uiWorkflow ? await readJson(new URL(item.uiWorkflow, definitionUrl)) : null,
  });
}

function entry(id) {
  return entries.find((item) => item.id === id);
}

function validT2i(overrides = {}) {
  return {
    count: 4,
    ratio: '1:1',
    megapixels: 4,
    values: { prompt: 'a red apple', seed: 100 },
    inputs: {},
    ...overrides,
  };
}

test('every registered API template satisfies all exposed bindings and input targets', () => {
  assert.equal(entries.length, 5);
  for (const { id, definition, template } of entries) {
    assert.deepEqual(assertWorkflowTemplate(template, definition), [], id);
    assert.equal(definition.id, id);
    for (const nodeId of definition.outputNodes || []) {
      assert.ok(template[nodeId], `${id} output node ${nodeId} exists`);
    }
  }
});

test('every API node and linked output slot matches its canvas graph', () => {
  for (const { id, template, ui } of entries) {
    assert.ok(ui, `${id} has a UI workflow`);
    const uiNodes = new Map(ui.nodes.map((node) => [String(node.id), node]));
    for (const [nodeId, node] of Object.entries(template)) {
      const uiNode = uiNodes.get(nodeId);
      assert.ok(uiNode, `${id}: node ${nodeId} exists in UI workflow`);
      assert.equal(node.class_type, uiNode.type, `${id}: node ${nodeId} class`);
      for (const [inputName, value] of Object.entries(node.inputs)) {
        if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string') continue;
        const source = uiNodes.get(value[0]);
        assert.ok(source, `${id}: link source ${value[0]} for ${nodeId}.${inputName}`);
        assert.ok(
          value[1] < source.outputs.length,
          `${id}: output slot ${value[1]} exists on ${value[0]}`,
        );
      }
    }
  }
});

test('T2I normalization trims prompt and coerces count, seed and resolution', () => {
  const { definition } = entry('h3-t2i');
  const payload = normalizeSubmission(definition, validT2i({
    count: '4',
    megapixels: '2',
    ratio: '16:9',
    values: { prompt: '  a red apple  ', seed: '42' },
  }));
  assert.equal(payload.workflowId, 'h3-t2i');
  assert.equal(payload.values.prompt, 'a red apple');
  assert.equal(payload.values.seed, 42);
  assert.equal(payload.count, 4);
  assert.equal(payload.megapixels, 2);
  assert.equal(payload.ratio, '16:9');
  assert.equal(Object.hasOwn(payload.values, 'negativePrompt'), false);
});

test('T2I rejects missing prompt, out-of-range candidate count and blank seed', () => {
  const { definition } = entry('h3-t2i');
  assert.throws(
    () => normalizeSubmission(definition, validT2i({ values: { prompt: ' ', seed: 1 } })),
    (error) => error instanceof WorkflowValidationError && Boolean(error.issues.prompt),
  );
  assert.throws(
    () => normalizeSubmission(definition, validT2i({ count: 3 })),
    (error) => Boolean(error.issues.count),
  );
  for (const seed of ['', '   ', null, undefined]) {
    assert.throws(
      () => normalizeSubmission(definition, validT2i({ values: { prompt: 'x', seed } })),
      (error) => Boolean(error.issues.seed),
      `blank seed ${String(seed)} must not silently become 0`,
    );
  }
});

test('random mode generates a safe seed only when none was supplied', () => {
  const { definition } = entry('h3-t2i');
  const payload = normalizeSubmission(definition, validT2i({
    seedMode: 'random',
    values: { prompt: 'x' },
  }));
  assert.ok(Number.isInteger(payload.values.seed));
  assert.ok(payload.values.seed >= 0 && payload.values.seed <= Number.MAX_SAFE_INTEGER - 4);
  for (let i = 0; i < 100; i += 1) {
    const seed = randomSeed();
    assert.ok(Number.isInteger(seed));
    assert.ok(seed >= 0 && seed <= Number.MAX_SAFE_INTEGER);
  }
});

test('mask repair requires both source and mask and keeps hidden external-mask switch', () => {
  const { definition } = entry('h3-mask-repair');
  const values = {
    ...defaultValues(definition),
    prompt: 'repair the wheel',
    seed: 7,
  };
  assert.equal(values.maskModeExternal, true);
  assert.throws(
    () => normalizeSubmission(definition, { count: 2, values, inputs: { source: {} } }),
    (error) => Boolean(error.issues['input.mask']),
  );
  const payload = normalizeSubmission(definition, {
    count: 2,
    values,
    inputs: { source: { assetId: 'a' }, mask: { assetId: 'b' } },
  });
  assert.equal(payload.values.maskModeExternal, true);
  assert.equal(payload.inputs.mask.assetId, 'b');
});

test('SAM preview and standalone composite do not require a seed', () => {
  const sam = entry('sam3-text-mask').definition;
  const samPayload = normalizeSubmission(sam, {
    values: { samQuery: 'wheel' },
    inputs: { source: { assetId: 'a' } },
  });
  assert.equal(samPayload.values.seed, undefined);

  const composite = entry('image-composite').definition;
  const compositePayload = normalizeSubmission(composite, {
    values: { colorStrength: 0.5 },
    inputs: {
      source: { assetId: 'a' },
      candidate: { assetId: 'b' },
      mask: { assetId: 'c' },
    },
  });
  assert.equal(compositePayload.count, 1);
  assert.equal(compositePayload.values.seed, undefined);
});

test('SAM query limits and t2i ratio allowlist are enforced', () => {
  const sam = entry('sam3-text-mask').definition;
  assert.throws(
    () => normalizeSubmission(sam, {
      values: { samQuery: 'x'.repeat(2001) },
      inputs: { source: { assetId: 'a' } },
    }),
    (error) => Boolean(error.issues.samQuery),
  );
  assert.throws(
    () => normalizeSubmission(entry('h3-t2i').definition, validT2i({ ratio: '1000000:1' })),
    (error) => Boolean(error.issues.ratio),
  );
});
