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
  ComfyApi,
  ComfyApiError,
  describeError,
} from '../js/api.js';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('uploadImage sends the expected multipart fields and safe filename', async () => {
  let requestOptions;
  const api = new ComfyApi({
    fetchImpl: async (url, options) => {
      assert.equal(url, '/upload/image');
      assert.equal(options.method, 'POST');
      requestOptions = options;
      return jsonResponse({ name: 'h3-client-test.png', subfolder: '', type: 'input' });
    },
  });
  const file = new File([new Uint8Array([137, 80, 78, 71])], 'original name.png', {
    type: 'image/png',
  });

  const uploaded = await api.uploadImage(file);
  const form = requestOptions.body;
  assert.equal(form.get('type'), 'input');
  assert.equal(form.get('overwrite'), 'true');
  assert.match(form.get('image').name, /^h3-client-\d+-[a-f0-9]+\.png$/);
  assert.deepEqual(uploaded, {
    name: 'h3-client-test.png',
    subfolder: '',
    type: 'input',
  });
});

test('submitPrompt wraps prompt, client id and original UI workflow metadata', async () => {
  let body;
  const api = new ComfyApi({
    fetchImpl: async (url, options) => {
      assert.equal(url, '/prompt');
      body = JSON.parse(options.body);
      return jsonResponse({ prompt_id: 'prompt-1', number: 1, node_errors: {} });
    },
  });
  const workflow = { nodes: [{ id: 45 }] };

  const response = await api.submitPrompt({ 45: { class_type: 'LoadImage', inputs: {} } }, {
    clientId: 'client-1',
    workflow,
  });

  assert.equal(response.prompt_id, 'prompt-1');
  assert.equal(body.client_id, 'client-1');
  assert.equal(body.prompt['45'].class_type, 'LoadImage');
  assert.deepEqual(body.extra_data.extra_pnginfo.workflow, workflow);
});

test('API validation errors retain node details and format a useful message', async () => {
  const api = new ComfyApi({
    fetchImpl: async () => jsonResponse({
      error: {
        type: 'prompt_outputs_failed_validation',
        message: 'Prompt outputs failed validation',
        details: '',
      },
      node_errors: {
        45: {
          class_type: 'LoadImage',
          errors: [{ message: 'Invalid image file', details: 'missing.png' }],
        },
      },
    }, 400),
  });

  await assert.rejects(
    api.submitPrompt({}),
    (error) => {
      assert.ok(error instanceof ComfyApiError);
      assert.equal(error.status, 400);
      assert.equal(error.nodeErrors['45'].class_type, 'LoadImage');
      const described = describeError(error);
      assert.match(described.message, /节点 45.*Invalid image file/);
      assert.match(described.technical, /node_errors|LoadImage|prompt_outputs/);
      return true;
    },
  );
});

test('network failures are normalized to an actionable API error', async () => {
  const api = new ComfyApi({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(api.getQueue(), (error) => {
    assert.ok(error instanceof ComfyApiError);
    assert.equal(error.code, 'network');
    assert.match(error.message, /无法连接 ComfyUI/);
    return true;
  });
});

test('viewUrl handles both uploaded name and history filename fields', () => {
  const api = new ComfyApi();
  assert.equal(
    api.viewUrl({ name: 'input.png', type: 'input', subfolder: 'refs' }),
    '/view?filename=input.png&type=input&subfolder=refs',
  );
  assert.equal(
    api.viewUrl({ filename: 'output.png', type: 'output', subfolder: '' }),
    '/view?filename=output.png&type=output',
  );
});

test('batch API uses the same-origin BFF prefix and persists submission payloads', async () => {
  let request;
  const api = new ComfyApi({
    fetchImpl: async (url, options) => {
      request = { url, options };
      return jsonResponse({ id: 'batch-1', jobs: [] });
    },
  });
  const payload = {
    workflowId: 'h3-t2i',
    count: 4,
    values: { prompt: 'apple', seed: 1 },
    inputs: {},
  };
  const batch = await api.submitBatch(payload);
  assert.equal(batch.id, 'batch-1');
  assert.equal(request.url, '/client-api/v1/batches');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), payload);

  await api.getBatch('batch/with slash');
  assert.equal(request.url, '/client-api/v1/batches/batch%2Fwith%20slash');
  await api.retryJob(12);
  assert.equal(request.url, '/client-api/v1/jobs/12/retry');
  await api.regenerateJob(12, { megapixels: 8, resultAssetId: 'asset-result' });
  assert.equal(request.url, '/client-api/v1/jobs/12/regenerate');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    megapixels: 8, resultAssetId: 'asset-result',
  });
  await api.getLineage('asset-1');
  assert.equal(request.url, '/client-api/v1/assets/asset-1/lineage');
  await api.getHealth();
  assert.equal(request.url, '/client-api/v1/health');
});

test('BFF validation errors retain the server message', async () => {
  const api = new ComfyApi({
    fetchImpl: async () => jsonResponse({ error: { message: 'missing mask' } }, 400),
  });
  await assert.rejects(api.listWorkflows(), (error) => {
    assert.equal(error.status, 400);
    assert.match(describeError(error).message, /missing mask/);
    return true;
  });
});
