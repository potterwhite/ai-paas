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
import test from 'node:test';

import {
  batchCounts,
  batchStatus,
  comparisonClipPath,
  formatBatchSummary,
  hdTargetOptions,
  inputAssets,
  isJobActive,
  resultAssetFor,
} from '../js/batch.js';

function job(overrides = {}) {
  return {
    id: 1,
    prompt_id: 'prompt-1',
    status: 'queued',
    params: { seed: 42 },
    outputs: [],
    assets: [],
    ...overrides,
  };
}

test('batch counts and status distinguish active, partial and failed groups', () => {
  const batch = {
    jobs: [
      job({ status: 'succeeded' }),
      job({ id: 2, status: 'running' }),
      job({ id: 3, status: 'failed' }),
    ],
  };
  assert.deepEqual(batchCounts(batch), {
    total: 3, submitting: 0, queued: 0, running: 1, succeeded: 1, failed: 1,
  });
  assert.equal(batchStatus(batch), 'active');
  assert.match(formatBatchSummary(batch), /1\/3 完成/);
  assert.equal(batchStatus({ jobs: [job({ status: 'succeeded' }), job({ id: 2, status: 'failed' })] }), 'partial');
  assert.equal(batchStatus({ jobs: [job({ status: 'failed' })] }), 'failed');
  assert.equal(isJobActive(job()), true);
});

test('result descriptors match their durable asset records', () => {
  const output = {
    nodeId: '9', filename: 'candidate.png', subfolder: '', type: 'output',
  };
  const result = {
    id: 'asset-result', role: 'result', prompt_id: 'prompt-1',
    node_id: '9', filename: 'candidate.png', subfolder: '', type: 'output',
  };
  const current = job({ outputs: [output], assets: [result] });
  assert.equal(resultAssetFor(current, output).id, 'asset-result');
  assert.equal(resultAssetFor(job({ outputs: [output] }), output), null);
});

test('comparison clip is disabled when there is no before image', () => {
  assert.equal(comparisonClipPath(50, false), 'none');
  assert.equal(comparisonClipPath(50, true), 'inset(0 0 0 50%)');
  assert.equal(comparisonClipPath(25, true), 'inset(0 0 0 75%)');
});

test('input asset helpers select original and candidate lineage records', () => {
  const source = { id: 'source', role: 'source', type: 'input' };
  const candidate = { id: 'candidate', role: 'candidate', type: 'input' };
  const result = { id: 'result', role: 'result', type: 'output' };
  const current = job({ assets: [source, candidate, result] });
  assert.deepEqual(inputAssets(current, 'source'), [source]);
  assert.deepEqual(inputAssets(current, 'candidate'), [candidate]);
});

test('HD targets are limited to larger resolutions on generative workflows', () => {
  const t2i = {
    mode: 't2i',
    resolutionMode: 'dimensions',
    resolutionMegapixelOptions: [1, 2, 4, 8, 16],
    bindings: { seed: { node: '38', input: 'seed' } },
  };
  const t2iJob = job({
    status: 'succeeded',
    params: { seed: 1, dimensions: ['32', 2048, 2048] },
  });
  assert.deepEqual(hdTargetOptions(t2i, t2iJob), [8, 16]);
  assert.deepEqual(hdTargetOptions(t2i, { ...t2iJob, status: 'running' }), []);

  const mask = {
    mode: 'mask',
    resolutionMode: 'dynamic-megapixels',
    bindings: {
      seed: { node: '38', input: 'seed' },
      megapixels: { node: '56', input: 'resize_type.megapixels', options: [4, 8, 16] },
    },
  };
  const maskJob = job({
    status: 'succeeded',
    params: { seed: 1, overrides: { '56.resize_type.megapixels': 4 } },
  });
  assert.deepEqual(hdTargetOptions(mask, maskJob), [8, 16]);
  assert.deepEqual(
    hdTargetOptions(mask, {
      ...maskJob,
      params: { seed: 1, overrides: { '56.resize_type.megapixels': 8 } },
    }),
    [16],
  );
  assert.deepEqual(hdTargetOptions(mask, {
    ...maskJob,
    params: { seed: 1, overrides: { '56.resize_type.megapixels': 16 } },
  }), []);

  const sam = { mode: 'sam', resolutionMode: 'none', bindings: {} };
  assert.deepEqual(hdTargetOptions(sam, job({ status: 'succeeded' })), []);
});
