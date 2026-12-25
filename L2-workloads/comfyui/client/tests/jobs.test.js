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
  applyHistorySnapshot,
  applyQueueSnapshot,
  createJob,
  isJobActive,
  JOB_STATUS,
  markJobLost,
} from '../js/jobs.js';
import { LastJobStore } from '../js/storage.js';

function queuedJob() {
  return createJob({
    workflowId: 'h3-image-edit',
    promptId: 'prompt-1',
    params: { seed: 42 },
    image: { name: 'input.png', type: 'input' },
    now: 100,
  });
}

test('queue snapshots move a job from pending to running and expose queue position', () => {
  let job = queuedJob();
  assert.equal(isJobActive(job), true);

  job = applyQueueSnapshot(job, {
    queue_running: [],
    queue_pending: [[1, 'other'], [2, 'prompt-1']],
  }, 200);
  assert.equal(job.status, JOB_STATUS.QUEUED);
  assert.equal(job.queueState, 'pending');
  assert.equal(job.queuePosition, 2);

  job = applyQueueSnapshot(job, {
    queue_running: [[3, 'prompt-1']],
    queue_pending: [],
  }, 300);
  assert.equal(job.status, JOB_STATUS.RUNNING);
  assert.equal(job.queueState, 'running');
  assert.equal(job.queuePosition, null);
});

test('a missing queue entry is tracked without immediately failing the job', () => {
  const job = applyQueueSnapshot(queuedJob(), {
    queue_running: [],
    queue_pending: [],
  });
  assert.equal(job.status, JOB_STATUS.QUEUED);
  assert.equal(job.queueState, 'missing');

  const lost = markJobLost(job);
  assert.equal(lost.status, JOB_STATUS.FAILED);
  assert.match(lost.error.message, /重启/);
});

test('successful history extracts output descriptors and preserves the input snapshot', () => {
  const job = applyHistorySnapshot(queuedJob(), {
    status: { completed: true, status_str: 'success', messages: [] },
    outputs: {
      37: { text: ['expanded prompt'] },
      9: {
        images: [{
          filename: 'h3_i2i_00001_.png',
          subfolder: '',
          type: 'output',
        }],
      },
    },
  }, ['9']);

  assert.equal(job.status, JOB_STATUS.SUCCEEDED);
  assert.equal(job.error, null);
  assert.equal(job.result.outputs.length, 1);
  assert.deepEqual(job.result.outputs[0], {
    nodeId: '9',
    filename: 'h3_i2i_00001_.png',
    subfolder: '',
    type: 'output',
  });
  assert.equal(job.image.name, 'input.png');
  assert.equal(isJobActive(job), false);
});

test('execution errors extract node id, exception message and traceback', () => {
  const job = applyHistorySnapshot(queuedJob(), {
    status: {
      status_str: 'error',
      completed: false,
      messages: [[
        'execution_error',
        {
          node_id: '45',
          node_type: 'LoadImage',
          exception_message: 'Invalid image file',
          exception_type: 'ValueError',
          traceback: ['Traceback line 1\n', 'Traceback line 2\n'],
        },
      ]],
    },
    outputs: {},
  }, ['9']);

  assert.equal(job.status, JOB_STATUS.FAILED);
  assert.match(job.error.message, /Invalid image file.*45 \/ LoadImage/);
  assert.match(job.error.technical, /ValueError/);
  assert.match(job.error.technical, /Traceback line 2/);
});

test('completed history without an image is a failed job, not a false success', () => {
  const job = applyHistorySnapshot(queuedJob(), {
    status: { completed: true, status_str: 'success' },
    outputs: { 37: { text: ['only text'] } },
  }, ['9']);
  assert.equal(job.status, JOB_STATUS.FAILED);
  assert.match(job.error.message, /没有找到输出图片/);
});

class MemoryStorage {
  constructor() {
    this.data = new Map();
  }

  getItem(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  setItem(key, value) {
    this.data.set(key, String(value));
  }

  removeItem(key) {
    this.data.delete(key);
  }
}

test('last-job store round-trips only valid jobs for the same workflow', () => {
  const storage = new MemoryStorage();
  const store = new LastJobStore(storage);
  const job = { ...queuedJob(), status: JOB_STATUS.RUNNING };

  assert.equal(store.save(job), true);
  assert.deepEqual(store.load(job.workflowId), job);
  assert.equal(store.load('another-workflow'), null);

  storage.setItem(store.key(job.workflowId), '{not json');
  assert.equal(store.load(job.workflowId), null);
});
