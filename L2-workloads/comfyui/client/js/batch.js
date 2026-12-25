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
export const ACTIVE_STATUSES = new Set(['submitting', 'queued', 'running']);

export function isJobActive(job) {
  return ACTIVE_STATUSES.has(job?.status);
}

export function batchCounts(batch) {
  const jobs = batch?.jobs || [];
  return jobs.reduce((counts, job) => {
    counts.total += 1;
    counts[job.status] = (counts[job.status] || 0) + 1;
    return counts;
  }, { total: 0, submitting: 0, queued: 0, running: 0, succeeded: 0, failed: 0 });
}

export function batchStatus(batch) {
  if (!batch) return 'idle';
  const counts = batchCounts(batch);
  if ([...ACTIVE_STATUSES].some((status) => counts[status] > 0)) return 'active';
  if (counts.failed > 0 && counts.succeeded > 0) return 'partial';
  if (counts.failed > 0 && counts.succeeded === 0) return 'failed';
  if (counts.succeeded > 0) return 'succeeded';
  return 'idle';
}

export function jobOutputs(job) {
  return Array.isArray(job?.outputs) ? job.outputs : [];
}

export function resultAssetFor(job, output) {
  return (job?.assets || []).find((asset) => (
    asset.role === 'result'
    && asset.prompt_id === job.prompt_id
    && String(asset.node_id) === String(output.nodeId)
    && asset.filename === output.filename
    && (asset.subfolder || '') === (output.subfolder || '')
    && (asset.type || 'output') === (output.type || 'output')
  )) || null;
}

export function inputAssets(job, role) {
  return (job?.assets || []).filter((asset) => (
    asset.role === role && asset.type === 'input'
  ));
}

export function comparisonClipPath(value, hasBefore) {
  if (!hasBefore) return 'none';
  const position = Number(value);
  return `inset(0 0 0 ${100 - position}%)`;
}

// Result actions are context-sensitive shortcuts, not the full workflow list.
// In particular, mask-repair and composite outputs are already composited, so
// offering another composite usually degrades the result instead of helping.
export function resultActionsFor(workflowId, hasOriginal) {
  const isSam = workflowId === 'sam3-text-mask';
  const alreadyComposited = ['h3-mask-repair', 'image-composite'].includes(workflowId);
  return {
    edit: !isSam,
    repair: !isSam,
    composite: !isSam && hasOriginal && !alreadyComposited,
    samMask: isSam,
  };
}

export function formatBatchSummary(batch) {
  if (!batch) return '等待提交';
  const counts = batchCounts(batch);
  const active = counts.submitting + counts.queued + counts.running;
  if (active > 0) {
    return `${counts.succeeded}/${counts.total} 完成 · ${active} 个排队或执行中`;
  }
  return `${counts.succeeded} 成功 · ${counts.failed} 失败 · 共 ${counts.total} 个任务`;
}

// HD regeneration creates a fresh native-resolution result. Offer only larger
// resolution choices for workflows that can reuse a stored seed and inputs.
export function hdTargetOptions(definition, job) {
  if (!definition || !job || job.status !== 'succeeded') return [];
  if (!['t2i', 'edit', 'mask'].includes(definition.mode)) return [];
  if (!definition.bindings?.seed) return [];
  let options = [];
  let current = null;
  if (definition.resolutionMode === 'dimensions') {
    options = definition.resolutionMegapixelOptions || [];
    const dimensions = job.params?.dimensions;
    if (!Array.isArray(dimensions) || dimensions.length !== 3) return [];
    current = Number(dimensions[1]) * Number(dimensions[2]) / 1_000_000;
  } else if (definition.resolutionMode === 'dynamic-megapixels') {
    const binding = definition.bindings?.megapixels;
    options = binding?.options || [];
    const target = binding ? `${binding.node}.${binding.input}` : '';
    current = Number(job.params?.overrides?.[target] ?? binding?.default);
  } else {
    return [];
  }
  if (!Number.isFinite(current)) return [];
  return options.filter((option) => Number(option) > current + 1e-6);
}
