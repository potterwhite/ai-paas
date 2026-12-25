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
const DEFAULT_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const MAX_TECHNICAL_LENGTH = 12_000;

export class ComfyApiError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'ComfyApiError';
    this.status = options.status ?? 0;
    this.code = options.code || 'api_error';
    this.details = options.details ?? null;
    this.nodeErrors = options.nodeErrors ?? null;
  }
}

function truncate(value, maxLength) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n…（已截断）` : text;
}

function extensionForFile(file) {
  const byType = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  };
  if (byType[file.type]) return byType[file.type];
  const match = /\.(jpe?g|png|webp)$/i.exec(file.name || '');
  if (!match) return '.img';
  return match[1].toLowerCase() === 'jpeg' ? '.jpg' : `.${match[1].toLowerCase()}`;
}

export function createUploadFilename(file, now = Date.now()) {
  const random = globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 12)
    || Math.random().toString(16).slice(2, 14);
  return `h3-client-${now}-${random}${extensionForFile(file)}`;
}

export class ComfyApi {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || '').replace(/\/+$/, '');
    this.apiBase = (options.apiBase || '/client-api/v1').replace(/\/+$/, '');
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    // Calling fetch as a ComfyApi method can make browsers throw "Illegal invocation".
    this.fetchImpl = fetchImpl.bind(globalThis);
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.uploadTimeoutMs = options.uploadTimeoutMs || UPLOAD_TIMEOUT_MS;
  }

  async request(path, options = {}) {
    const {
      method = 'GET',
      headers = {},
      body,
      timeoutMs = this.timeoutMs,
    } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          body,
          signal: controller.signal,
        });
      } catch (cause) {
        if (cause?.name === 'AbortError') {
          throw new ComfyApiError(`ComfyUI 请求超时（${Math.round(timeoutMs / 1000)} 秒）。`, {
            code: 'timeout',
            cause,
          });
        }
        throw new ComfyApiError('无法连接 ComfyUI，请确认容器和 8188 端口正常。', {
          code: 'network',
          cause,
        });
      }

      const text = await response.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = text;
        }
      }

      if (!response.ok) {
        const apiError = payload && typeof payload === 'object' ? payload.error : null;
        const message = typeof apiError === 'string'
          ? apiError
          : apiError?.message || `ComfyUI 请求失败（HTTP ${response.status}）。`;
        throw new ComfyApiError(message, {
          status: response.status,
          code: apiError?.type || 'http_error',
          details: apiError?.details || payload,
          nodeErrors: payload && typeof payload === 'object' ? payload.node_errors : null,
        });
      }

      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  async apiRequest(path, options = {}) {
    return this.request(`${this.apiBase}${path}`, options);
  }

  async getHealth() {
    return this.apiRequest('/health');
  }

  async listWorkflows() {
    return this.apiRequest('/workflows');
  }

  async listBatches() {
    return this.apiRequest('/batches');
  }

  async getBatch(batchId) {
    return this.apiRequest(`/batches/${encodeURIComponent(batchId)}`);
  }

  async submitBatch(payload) {
    return this.apiRequest('/batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  async retryJob(jobId) {
    return this.apiRequest(`/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST' });
  }

  async regenerateJob(jobId, payload) {
    return this.apiRequest(`/jobs/${encodeURIComponent(jobId)}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  async promoteOutput(payload) {
    return this.apiRequest('/outputs/promote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  async getLineage(assetId) {
    return this.apiRequest(`/assets/${encodeURIComponent(assetId)}/lineage`);
  }

  async uploadImage(file) {
    const form = new FormData();
    form.append('image', file, createUploadFilename(file));
    form.append('type', 'input');
    form.append('overwrite', 'true');

    const payload = await this.request('/upload/image', {
      method: 'POST',
      body: form,
      timeoutMs: this.uploadTimeoutMs,
    });
    if (!payload?.name) {
      throw new ComfyApiError('图片上传响应缺少文件名。', {
        code: 'invalid_upload_response',
        details: payload,
      });
    }
    return {
      name: payload.name,
      subfolder: payload.subfolder || '',
      type: payload.type || 'input',
    };
  }

  async submitPrompt(prompt, options = {}) {
    const payload = { prompt };
    if (options.clientId) payload.client_id = options.clientId;
    if (options.workflow) {
      payload.extra_data = {
        extra_pnginfo: {
          workflow: options.workflow,
        },
      };
    }

    const response = await this.request('/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response?.prompt_id) {
      throw new ComfyApiError('ComfyUI 未返回 prompt_id。', {
        code: 'invalid_prompt_response',
        details: response,
      });
    }
    return response;
  }

  async getQueue() {
    return this.request('/queue');
  }

  async getHistory(promptId) {
    return this.request(`/history/${encodeURIComponent(promptId)}`);
  }

  viewUrl(image) {
    const params = new URLSearchParams({
      filename: image.filename || image.name,
      type: image.type || 'output',
    });
    if (image.subfolder) params.set('subfolder', image.subfolder);
    return `${this.baseUrl}/view?${params.toString()}`;
  }
}

export function describeError(error) {
  let message = error?.message || '发生未知错误。';
  let technical = error?.stack || '';

  if (error instanceof ComfyApiError) {
    const nodeMessages = [];
    if (error.nodeErrors && typeof error.nodeErrors === 'object') {
      for (const [nodeId, nodeError] of Object.entries(error.nodeErrors)) {
        const entries = Array.isArray(nodeError?.errors) ? nodeError.errors : [];
        const first = entries[0];
        const detail = typeof first === 'string'
          ? first
          : first?.message || first?.details || nodeError?.message;
        if (detail) nodeMessages.push(`节点 ${nodeId}：${detail}`);
      }
    }
    if (nodeMessages.length > 0) {
      message = `${message} ${nodeMessages[0]}`;
    }
    technical = truncate({
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
      nodeErrors: error.nodeErrors,
    }, MAX_TECHNICAL_LENGTH);
  }

  return {
    message: truncate(message, 1000),
    technical: truncate(technical, MAX_TECHNICAL_LENGTH),
  };
}
