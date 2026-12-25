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
const KEY_PREFIX = 'comfyui-client:v1:last-job:';

export class LastJobStore {
  constructor(storage) {
    if (storage === undefined) {
      try {
        this.storage = globalThis.localStorage;
      } catch {
        this.storage = null;
      }
    } else {
      this.storage = storage;
    }
  }

  key(workflowId) {
    return `${KEY_PREFIX}${workflowId}`;
  }

  load(workflowId) {
    if (!this.storage) return null;
    let raw;
    try {
      raw = this.storage.getItem(this.key(workflowId));
    } catch {
      return null;
    }
    if (!raw) return null;

    try {
      const job = JSON.parse(raw);
      if (job?.schemaVersion !== 1) return null;
      if (job.workflowId !== workflowId) return null;
      if (typeof job.promptId !== 'string' || !job.promptId) return null;
      if (!['queued', 'running', 'succeeded', 'failed'].includes(job.status)) return null;
      if (!job.params || typeof job.params !== 'object') return null;
      return job;
    } catch {
      return null;
    }
  }

  save(job) {
    if (!this.storage || !job?.promptId) return false;
    try {
      this.storage.setItem(this.key(job.workflowId), JSON.stringify(job));
      return true;
    } catch {
      return false;
    }
  }

  remove(workflowId) {
    if (!this.storage) return;
    try {
      this.storage.removeItem(this.key(workflowId));
    } catch {
      // Storage is a convenience; losing it must not break submission.
    }
  }
}
