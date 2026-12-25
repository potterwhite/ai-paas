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
export const JOB_STATUS = Object.freeze({
  UPLOADING: 'uploading',
  SUBMITTING: 'submitting',
  QUEUED: 'queued',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
});

export const ACTIVE_JOB_STATUSES = new Set([
  JOB_STATUS.QUEUED,
  JOB_STATUS.RUNNING,
]);

const BUSY_STATUSES = new Set([
  JOB_STATUS.UPLOADING,
  JOB_STATUS.SUBMITTING,
  ...ACTIVE_JOB_STATUSES,
]);

export function isJobActive(job) {
  return Boolean(job?.promptId && ACTIVE_JOB_STATUSES.has(job.status));
}

export function isJobBusy(job) {
  return Boolean(job && BUSY_STATUSES.has(job.status));
}

export function createJob({
  workflowId,
  promptId,
  params,
  image,
  status = JOB_STATUS.QUEUED,
  now = Date.now(),
}) {
  return {
    schemaVersion: 1,
    workflowId,
    promptId,
    status,
    queueState: 'unknown',
    queuePosition: null,
    params,
    image,
    result: null,
    error: null,
    connection: 'online',
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

function queueEntryId(entry) {
  return entry?.[1] || null;
}

export function applyQueueSnapshot(job, queue, now = Date.now()) {
  if (!isJobActive(job)) return job;
  if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending)) {
    return { ...job, queueState: 'unknown', updatedAt: now };
  }

  const runningIndex = queue.queue_running.findIndex(
    (entry) => queueEntryId(entry) === job.promptId,
  );
  if (runningIndex >= 0) {
    return {
      ...job,
      status: JOB_STATUS.RUNNING,
      queueState: 'running',
      queuePosition: null,
      updatedAt: now,
    };
  }

  const pendingIndex = queue.queue_pending.findIndex(
    (entry) => queueEntryId(entry) === job.promptId,
  );
  if (pendingIndex >= 0) {
    return {
      ...job,
      status: JOB_STATUS.QUEUED,
      queueState: 'pending',
      queuePosition: pendingIndex + 1,
      updatedAt: now,
    };
  }

  return {
    ...job,
    queueState: 'missing',
    queuePosition: null,
    updatedAt: now,
  };
}

function extractExecutionError(entry) {
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
  for (const message of messages) {
    if (message?.[0] !== 'execution_error') continue;
    const data = message[1] && typeof message[1] === 'object' ? message[1] : {};
    const node = [data.node_id, data.node_type].filter(Boolean).join(' / ');
    const headline = data.exception_message || 'ComfyUI 执行失败。';
    const traceback = Array.isArray(data.traceback)
      ? data.traceback.join('')
      : data.traceback || '';
    return {
      message: node ? `${headline}（${node}）` : headline,
      technical: [
        node ? `节点：${node}` : '',
        data.exception_type ? `异常类型：${data.exception_type}` : '',
        traceback,
      ].filter(Boolean).join('\n'),
    };
  }

  if (entry?.status?.status_str === 'error') {
    return {
      message: 'ComfyUI 执行失败，请到原界面查看该 prompt 的 History。',
      technical: JSON.stringify(entry.status, null, 2),
    };
  }
  return null;
}

function collectImages(outputs, nodeIds) {
  const images = [];
  const seen = new Set();
  const preferred = new Set(nodeIds || []);
  const orderedNodeIds = [
    ...[...preferred].filter((id) => outputs?.[id]),
    ...Object.keys(outputs || {}).filter((id) => !preferred.has(id)),
  ];

  for (const nodeId of orderedNodeIds) {
    const nodeOutput = outputs?.[nodeId];
    for (const image of nodeOutput?.images || []) {
      if (!image?.filename) continue;
      const key = [
        nodeId,
        image.filename,
        image.subfolder || '',
        image.type || 'output',
      ].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({
        nodeId,
        filename: image.filename,
        subfolder: image.subfolder || '',
        type: image.type || 'output',
      });
    }
  }
  return images;
}

export function applyHistorySnapshot(job, entry, outputNodeIds = [], now = Date.now()) {
  if (!entry) return job;

  const executionError = extractExecutionError(entry);
  if (executionError) {
    return {
      ...job,
      status: JOB_STATUS.FAILED,
      error: executionError,
      result: null,
      connection: 'online',
      updatedAt: now,
      completedAt: now,
    };
  }

  const succeeded = entry.status?.completed === true
    || entry.status?.status_str === 'success'
    || entry.outputs !== undefined;
  if (!succeeded) return job;

  const outputs = collectImages(entry.outputs, outputNodeIds);
  if (outputs.length === 0) {
    return {
      ...job,
      status: JOB_STATUS.FAILED,
      error: {
        message: '任务已结束，但 History 中没有找到输出图片。',
        technical: JSON.stringify(entry.outputs || {}, null, 2),
      },
      result: null,
      connection: 'online',
      updatedAt: now,
      completedAt: now,
    };
  }

  return {
    ...job,
    status: JOB_STATUS.SUCCEEDED,
    result: { outputs },
    error: null,
    connection: 'online',
    updatedAt: now,
    completedAt: now,
  };
}

export function markJobLost(job, now = Date.now()) {
  return {
    ...job,
    status: JOB_STATUS.FAILED,
    error: {
      message: '任务已不在 ComfyUI 队列中，且 History 没有记录；ComfyUI 可能重启过。',
      technical: 'The prompt was absent from both /queue and /history for more than 30 seconds.',
    },
    updatedAt: now,
    completedAt: now,
  };
}

export function markConnectionProblem(job, error, now = Date.now()) {
  if (!job) return job;
  return {
    ...job,
    connection: 'offline',
    connectionError: error?.message || '状态查询失败。',
    updatedAt: now,
  };
}
