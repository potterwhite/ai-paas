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
import { ComfyApi, describeError } from './api.js';
import {
  WorkflowValidationError,
  defaultValues,
  normalizeSubmission,
  randomSeed,
} from './workflow.js';
import { MaskEditor } from './mask.js';
import {
  batchCounts,
  batchStatus,
  comparisonClipPath,
  formatBatchSummary,
  hdTargetOptions,
  inputAssets,
  isJobActive,
  jobOutputs,
  resultActionsFor,
  resultAssetFor,
} from './batch.js';

const $ = (id) => document.getElementById(id);
const api = new ComfyApi();
const maskEditor = new MaskEditor($('mask-canvas'));

const state = {
  workflows: [],
  definition: null,
  slots: {},
  batch: null,
  selected: null,
  history: [],
  pollTimer: null,
  busy: false,
  parentAssetId: null,
  lineageRequest: 0,
  submitLabel: '开始生成',
  maskSource: null,
  maskEditorOpen: false,
  lastSamQuery: '',
};

const STATUS_LABELS = {
  submitting: '提交中',
  queued: '排队中',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  idle: '等待提交',
  active: '执行中',
  partial: '部分成功',
};

function queueStateLabel(job) {
  if (job.queue_state === 'running') return 'ComfyUI 正在执行。';
  if (job.queue_state?.startsWith('pending:')) {
    return `已进入队列，当前排队位置：${job.queue_state.slice('pending:'.length)}。`;
  }
  if (job.queue_state === 'missing') return '队列和历史中均未找到该任务，执行结果未知。';
  return '正在提交或等待 ComfyUI 队列状态。';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function formatTime(timestamp) {
  if (!timestamp) return '—';
  return new Date(timestamp * 1000).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function showFatal(message) {
  const element = $('fatal-error');
  element.textContent = message;
  element.hidden = !message;
}

function showFormError(message) {
  const element = $('form-error');
  element.textContent = message || '';
  element.hidden = !message;
}

function described(error) {
  if (error instanceof WorkflowValidationError) {
    return Object.values(error.issues)[0] || '请检查表单输入。';
  }
  return describeError(error).message;
}

function setBusy(busy) {
  state.busy = busy;
  $('inputs-fieldset').disabled = busy;
  $('submit-btn').textContent = busy ? '处理中…' : state.submitLabel;
}

function stopPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = null;
}

function schedulePolling() {
  stopPolling();
  if (!state.batch?.jobs?.some(isJobActive)) return;
  state.pollTimer = setTimeout(refreshActiveBatch, 2500);
}

async function refreshActiveBatch() {
  const batchId = state.batch?.id;
  if (!batchId) return;
  try {
    const batch = await api.getBatch(batchId);
    if (state.batch?.id !== batchId) return;
    renderBatch(batch);
    if (batch.jobs.some(isJobActive)) schedulePolling();
    else refreshHistory().catch(() => {});
  } catch (error) {
    if (state.batch?.id !== batchId) return;
    $('sync-warning').textContent = `状态刷新失败：${described(error)}`;
    $('sync-warning').hidden = false;
    schedulePolling();
  }
}

function renderBindingField(field, binding, value, definition) {
  const id = `binding-${field}`;
  const label = escapeHtml(binding.label || field);
  const hint = binding.hint
    ? `<p class="hint">${escapeHtml(binding.hint)}</p>`
    : '';
  if (binding.type === 'boolean') {
    return `
      <label class="checkbox-row" for="${id}">
        <input id="${id}" data-binding="${escapeHtml(field)}" type="checkbox" ${value ? 'checked' : ''}>
        <span><strong>${label}</strong>${hint}</span>
      </label>`;
  }
  if (binding.type === 'number' && Array.isArray(binding.options)) {
    return `
      <div class="field">
        <label for="${id}">${label}</label>
        <select id="${id}" data-binding="${escapeHtml(field)}">
          ${binding.options.map((option) => `
            <option value="${escapeHtml(option)}" ${option === value ? 'selected' : ''}>${escapeHtml(option)}</option>
          `).join('')}
        </select>
        ${hint}
      </div>`;
  }
  if (binding.multiline) {
    return `
      <div class="field">
        <div class="field-label-row">
          <label for="${id}">${label}</label>
          <span class="hint">${definition.promptMaxLength || 20000} 字符以内</span>
        </div>
        <textarea id="${id}" data-binding="${escapeHtml(field)}" rows="6"
          maxlength="${Number(definition.promptMaxLength || 20000)}"
          placeholder="${escapeHtml(binding.placeholder || '')}">${escapeHtml(value)}</textarea>
        ${hint}
      </div>`;
  }
  const maxLength = binding.maxLength
    || (field === 'samQuery' ? definition.promptMaxLength : undefined);
  return `
    <div class="field">
      <label for="${id}">${label}</label>
      <input id="${id}" data-binding="${escapeHtml(field)}" type="text"
        ${maxLength ? `maxlength="${Number(maxLength)}"` : ''}
        value="${escapeHtml(value)}" placeholder="${escapeHtml(binding.placeholder || '')}">
      ${hint}
    </div>`;
}

function renderBindingFields(definition) {
  const fields = Object.entries(definition.bindings || {})
    .filter(([field, binding]) => {
      if (binding.ui === 'hidden' || field === 'seed') return false;
      return !(field === 'megapixels' && definition.resolutionMode === 'dimensions');
    });
  const values = defaultValues(definition);
  const promptFields = fields.filter(([field]) => (
    field === 'prompt' || field === 'samQuery' || field === 'promptExpansion'
  ));
  const advancedFields = fields.filter(([field]) => !promptFields.some(([name]) => name === field));
  $('prompt-fields').innerHTML = promptFields
    .map(([field, binding]) => renderBindingField(field, binding, values[field], definition))
    .join('');
  $('advanced-fields').innerHTML = advancedFields
    .map(([field, binding]) => renderBindingField(field, binding, values[field], definition))
    .join('');
}

function renderParameters(definition) {
  const candidates = definition.candidates || { min: 1, max: 1, default: 1 };
  const countWrap = $('count-wrap');
  countWrap.hidden = candidates.min === candidates.max;
  $('count-hint').hidden = countWrap.hidden;
  $('count').innerHTML = Array.from(
    { length: candidates.max - candidates.min + 1 },
    (_, index) => {
      const value = candidates.min + index;
      return `<option value="${value}" ${value === candidates.default ? 'selected' : ''}>${value}</option>`;
    },
  ).join('');

  const ratioWrap = $('ratio-wrap');
  ratioWrap.hidden = !definition.ratioOptions;
  $('ratio').innerHTML = (definition.ratioOptions || []).map((ratio) => `
    <option value="${escapeHtml(ratio)}" ${ratio === definition.defaults?.ratio ? 'selected' : ''}>${escapeHtml(ratio)}</option>
  `).join('');

  const resolutionWrap = $('resolution-wrap');
  resolutionWrap.hidden = definition.resolutionMode !== 'dimensions';
  $('resolution').innerHTML = (definition.resolutionMegapixelOptions || []).map((megapixels) => `
    <option value="${megapixels}" ${megapixels === definition.defaults?.megapixels ? 'selected' : ''}>${megapixels} MP</option>
  `).join('');

  const seedBinding = definition.bindings?.seed;
  $('seed-wrap').hidden = !seedBinding;
  $('seed-mode').value = 'random';
  $('seed-value').value = '';
  $('seed-fixed-wrap').hidden = true;
  $('seed-error').hidden = true;

  const mode = definition.mode;
  const showMask = mode === 'mask' || mode === 'composite';
  const hasSource = Boolean(definition.inputs?.source);
  const hasPrompt = $('prompt-fields').childElementCount > 0;
  $('mask-workspace').hidden = !showMask;
  $('sam-quick').hidden = mode !== 'mask';
  $('source-section').hidden = !hasSource;
  $('prompt-section').hidden = !hasPrompt;

  const headings = {
    t2i: { source: '选择图片', prompt: '描述你想生成的画面', settings: '尺寸、数量与 seed' },
    edit: { source: '选择参考原图', prompt: '描述整体修改', settings: '候选与生成参数' },
    mask: { source: '原图与修改区域', prompt: '描述选中区域的目标', settings: '候选与生成参数' },
    sam: { source: '选择要识别的原图', prompt: '输入要选择的物体', settings: '确认并生成选区' },
    composite: { source: '原图、候选与 mask', prompt: '描述目标', settings: '合成参数与提交' },
  }[mode] || { source: '选择图片', prompt: '描述目标', settings: '生成设置' };
  $('source-heading').textContent = headings.source;
  $('prompt-heading').textContent = headings.prompt;
  $('settings-heading').textContent = headings.settings;
  $('prompt-step').textContent = hasSource ? '2' : '1';
  $('settings-step').textContent = String((hasSource ? 1 : 0) + (hasPrompt ? 1 : 0) + 1);

  const form = $('inputs-fieldset');
  form.classList.toggle('has-source', hasSource);
  form.classList.toggle('no-source', !hasSource);
  form.classList.toggle('has-prompt', hasPrompt);
  form.classList.toggle('no-prompt', !hasPrompt);

  const labels = {
    t2i: '生成 4–8 个候选',
    edit: '生成编辑方案',
    mask: '生成局部修复方案',
    sam: '生成文字选区',
    composite: '合成到原图',
  };
  state.submitLabel = labels[mode] || '开始生成';
  $('submit-btn').textContent = state.submitLabel;
}

function renderInputSlots() {
  const container = $('input-slots');
  const specs = Object.entries(state.definition.inputs || {})
    .filter(([name]) => name !== 'mask');
  container.innerHTML = specs.map(([name, spec]) => {
    const slot = state.slots[name];
    const preview = slot?.previewUrl || (slot?.asset ? api.viewUrl(slot.asset) : '');
    const status = slot?.file?.name || (slot?.asset ? '历史输入资产' : slot?.upload?.name || '尚未选择');
    return `
      <div class="input-slot" data-slot="${escapeHtml(name)}">
        <div class="field-label-row">
          <label>${escapeHtml(spec.label || name)}</label>
          <span class="hint" data-input-status>${escapeHtml(status)}</span>
        </div>
        <div class="input-preview-row ${preview ? 'has-preview' : ''}">
          ${preview ? `<img class="input-thumb" src="${escapeHtml(preview)}" alt="${escapeHtml(spec.label || name)}预览">` : '<span class="input-placeholder">＋</span>'}
          <div class="input-actions">
            <button class="button button-secondary" type="button" data-input-action="choose" data-input-name="${escapeHtml(name)}">选择图片</button>
            <button class="button button-quiet" type="button" data-input-action="remove" data-input-name="${escapeHtml(name)}" ${slot ? '' : 'hidden'}>移除</button>
            <input data-input-file="${escapeHtml(name)}" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" hidden>
          </div>
        </div>
        <p class="hint">JPG / PNG / WebP，最大 ${Math.round((spec.maxBytes || 31457280) / 1024 / 1024)} MB。${spec.hint ? escapeHtml(spec.hint) : ''}</p>
      </div>`;
  }).join('');
}

function maskSourceDescription() {
  let label;
  if (!state.maskSource) label = '当前画布中的选区';
  else if (state.maskSource.kind === 'sam') {
    label = `SAM3 文字选区${state.maskSource.query ? `（${state.maskSource.query}）` : ''}`;
  } else if (state.maskSource.kind === 'upload') label = '上传的黑白 mask';
  else label = '手涂 / 框选选区';
  return state.maskSource?.edited ? `${label}，已手涂修正` : label;
}

function updateMaskSummary() {
  const hasMask = maskEditor.hasMask;
  $('mask-status-title').textContent = hasMask ? '当前修复 mask 已就绪' : '尚未选择修复区域';
  $('mask-status-detail').textContent = hasMask
    ? `${maskSourceDescription()}。本次只使用这一张 mask；白色区域会修改，黑色区域保留。`
    : '可上传黑白 mask、用文字生成选区，或直接手涂。白色区域表示选中，黑色区域保留。';
  $('mask-summary-preview').hidden = !hasMask;
  $('mask-summary-placeholder').hidden = hasMask;
  $('clear-mask').hidden = !hasMask;
  if (hasMask) {
    $('mask-summary-preview').src = maskEditor.canvas.toDataURL('image/jpeg', 0.82);
  } else {
    $('mask-summary-preview').removeAttribute('src');
  }
  $('toggle-mask-editor').textContent = state.maskEditorOpen
    ? '收起选区工具'
    : hasMask ? '查看 / 微调' : '手涂 / 文字选区';
}

function setMaskEditorOpen(open) {
  state.maskEditorOpen = open;
  $('mask-editor-body').hidden = !open;
  updateMaskSummary();
}

function clearMaskSelection() {
  maskEditor.clear();
  state.slots.mask = null;
  state.maskSource = null;
  updateMaskSummary();
}

function noteMaskEdited() {
  if (!maskEditor.hasMask) return;
  if (state.maskSource) state.maskSource.edited = true;
  else state.maskSource = { kind: 'paint' };
  updateMaskSummary();
}

async function loadDefinition(workflowId) {
  const definition = state.workflows.find((item) => item.id === workflowId);
  if (!definition) throw new Error(`未知工作流：${workflowId}`);
  stopPolling();
  state.definition = definition;
  state.slots = {};
  state.batch = null;
  state.selected = null;
  state.parentAssetId = null;
  state.maskSource = null;
  state.maskEditorOpen = false;
  state.lastSamQuery = '';
  $('workflow-select').value = workflowId;
  $('workflow-description').textContent = definition.description || '';
  showFormError('');
  $('compare-card').hidden = true;
  renderBindingFields(definition);
  renderParameters(definition);
  renderInputSlots();
  renderBatch(null);
  maskEditor.reset();
  if (definition.mode === 'mask' || definition.mode === 'composite') {
    setMaskEditorOpen(true);
  } else {
    updateMaskSummary();
  }
  $('inputs-fieldset').disabled = false;
  $('submit-btn').textContent = state.submitLabel;
}

function validFile(file, spec) {
  if (!file) return '未读取到图片。';
  const extension = /\.(jpe?g|png|webp)$/i.test(file.name || '');
  const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
  if (!extension && !mime) return '只支持 JPG / PNG / WebP 图片。';
  if (file.size > (spec.maxBytes || 31457280)) return '图片超过允许的大小。';
  return null;
}

async function handleInputFile(name, file) {
  const spec = state.definition.inputs[name];
  const validation = validFile(file, spec);
  if (validation) {
    showFormError(validation);
    return;
  }
  showFormError('');
  if (name !== 'mask') state.parentAssetId = null;
  const previewUrl = URL.createObjectURL(file);
  state.slots[name] = { file, previewUrl, upload: null, asset: null };

  try {
    if (name === 'source' && ['mask', 'composite'].includes(state.definition.mode)) {
      await maskEditor.setSource(previewUrl);
      if (state.definition.inputs.mask) state.slots.mask = null;
      state.maskSource = null;
      updateMaskSummary();
    } else if (name === 'mask') {
      if (!state.slots.source) {
        showFormError('请先选择原图，再载入或绘制 mask。');
        state.slots[name] = null;
        renderInputSlots();
        return;
      }
      await maskEditor.loadMask(previewUrl);
      state.maskSource = { kind: 'upload' };
      setMaskEditorOpen(false);
    }
    renderInputSlots();
  } catch (error) {
    showFormError(described(error));
  }
}

async function setAssetSlot(name, asset, maskSource = null) {
  const normalized = {
    ...asset,
    filename: asset.filename || asset.name,
    type: asset.type || 'input',
  };
  const previewUrl = api.viewUrl(normalized);
  state.slots[name] = { asset: normalized, previewUrl, file: null, upload: null };
  if (name === 'source' && ['mask', 'composite'].includes(state.definition.mode)) {
    await maskEditor.setSource(previewUrl);
    if (state.definition.inputs.mask) state.slots.mask = null;
    state.maskSource = null;
    updateMaskSummary();
  } else if (name === 'mask') {
    await maskEditor.loadMask(previewUrl);
    state.maskSource = maskSource || { kind: 'upload' };
    setMaskEditorOpen(false);
  }
  renderInputSlots();
}

function removeInput(name) {
  state.slots[name] = null;
  if (name !== 'mask') state.parentAssetId = null;
  if (name === 'source' && state.definition.inputs.mask) {
    state.slots.mask = null;
    state.maskSource = null;
    maskEditor.reset();
    updateMaskSummary();
  }
  if (name === 'mask') clearMaskSelection();
  renderInputSlots();
}

async function uploadSlot(name) {
  const slot = state.slots[name];
  if (!slot) return null;
  if (slot.asset) return { assetId: slot.asset.id };
  if (slot.upload) return { upload: slot.upload };
  if (!slot.file) return null;
  slot.upload = await api.uploadImage(slot.file);
  return { upload: slot.upload };
}

function hasPreparedInput(name) {
  return Boolean(state.slots[name]) || (name === 'mask' && maskEditor.hasMask);
}

function readForm() {
  const definition = state.definition;
  const values = defaultValues(definition);
  for (const field of Object.keys(definition.bindings || {})) {
    if (field === 'seed') continue;
    const element = document.querySelector(`[data-binding="${field}"]`);
    if (!element) continue;
    values[field] = element.type === 'checkbox' ? element.checked : element.value;
  }
  if (definition.bindings?.seed) {
    values.seed = $('seed-mode').value === 'random'
      ? randomSeed()
      : $('seed-value').value;
  }
  return {
    values,
    count: Number($('count').value || 1),
    ratio: definition.resolutionMode === 'dimensions' ? $('ratio').value : undefined,
    megapixels: definition.resolutionMode === 'dimensions'
      ? Number($('resolution').value)
      : undefined,
    parentAssetId: state.parentAssetId || undefined,
  };
}

async function submitJob(event) {
  event.preventDefault();
  if (state.busy || !state.definition) return;
  showFormError('');
  const raw = readForm();
  const inputPresence = Object.fromEntries(
    Object.keys(state.definition.inputs || {}).map((name) => [name, hasPreparedInput(name)]),
  );

  try {
    normalizeSubmission(state.definition, { ...raw, inputs: inputPresence });
  } catch (error) {
    showFormError(described(error));
    return;
  }

  setBusy(true);
  try {
    const inputs = {};
    for (const name of Object.keys(state.definition.inputs || {})) {
      if (name === 'mask' && maskEditor.hasMask) {
        const blob = await maskEditor.exportBlob();
        const file = new File([blob], 'drawn-mask.png', { type: 'image/png' });
        state.slots.mask = { file, previewUrl: null, upload: null };
      }
      inputs[name] = await uploadSlot(name);
    }

    const payload = normalizeSubmission(state.definition, { ...raw, inputs });
    const batch = await api.submitBatch(payload);
    state.parentAssetId = null;
    state.selected = null;
    state.batch = batch;
    renderBatch(batch);
    schedulePolling();
    refreshHistory().catch(() => {});
  } catch (error) {
    showFormError(described(error));
  } finally {
    setBusy(false);
  }
}

function renderBatch(batch) {
  // Selection and promotion read state.batch, so every polled response must
  // replace the original submission snapshot as soon as it is rendered.
  state.batch = batch;
  const badge = $('status-badge');
  const status = batchStatus(batch);
  badge.dataset.state = status;
  badge.textContent = STATUS_LABELS[status] || status;
  $('batch-summary').textContent = formatBatchSummary(batch);
  $('sync-warning').textContent = batch?.syncError ? `状态刷新失败：${batch.syncError}` : '';
  $('sync-warning').hidden = !batch?.syncError;

  const container = $('batch-jobs');
  if (!batch?.jobs?.length) {
    container.innerHTML = '<div class="empty-state">提交后在这里查看排队、执行状态和全部候选。</div>';
    $('compare-card').hidden = true;
    return;
  }

  const counts = batchCounts(batch);
  container.innerHTML = batch.jobs.map((job) => {
    const outputs = jobOutputs(job);
    const error = job.error;
    const seed = job.params?.seed;
    const assets = job.assets || [];
    return `
      <article class="job-card" data-job-id="${job.id}">
        <div class="job-heading">
          <div>
            <strong>#${job.params?.candidateIndex != null ? job.params.candidateIndex + 1 : job.id}</strong>
            <span class="job-status" data-state="${escapeHtml(job.status)}">${escapeHtml(STATUS_LABELS[job.status] || job.status)}</span>
            ${job.attempt > 1 ? `<span class="hint">第 ${job.attempt} 次尝试</span>` : ''}
          </div>
          <span class="hint mono" title="${escapeHtml(job.prompt_id || '')}">seed ${escapeHtml(seed ?? '—')}</span>
        </div>
        ${isJobActive(job) ? '<progress class="job-progress" aria-label="任务基础进度"></progress>' : ''}
        ${isJobActive(job) ? `<p class="hint">${escapeHtml(queueStateLabel(job))}</p>` : ''}
        ${outputs.length ? `
          <div class="job-outputs">
            ${outputs.map((output, index) => `
              <button class="result-thumb" type="button" data-output-index="${index}"
                data-job-id="${job.id}" title="选择并对比这张结果">
                <img src="${escapeHtml(api.viewUrl(output))}" alt="任务 ${job.id} 的结果 ${index + 1}" loading="lazy">
              </button>
            `).join('')}
          </div>` : `<div class="job-placeholder">${isJobActive(job) ? '等待 ComfyUI 输出…' : '没有输出图片'}</div>`}
        ${error ? `<p class="job-error">${escapeHtml(error.message || '执行失败')}</p>` : ''}
        ${error?.technical ? `
          <details class="error-details">
            <summary>技术详情</summary>
            <pre>${escapeHtml(typeof error.technical === 'string' ? error.technical : JSON.stringify(error.technical, null, 2))}</pre>
          </details>` : ''}
        <div class="job-actions">
          ${job.status === 'failed' || (isJobActive(job) && job.queue_state === 'missing') ? `
            <button class="button button-quiet" type="button" data-retry-job="${job.id}"
              data-retry-unknown="${job.queue_state === 'missing' ? 'true' : 'false'}">
              ${job.queue_state === 'missing' ? '结果未知，仍按原参数重试' : '按原参数重试'}
            </button>` : ''}
          <span class="hint">${assets.filter((asset) => asset.role === 'source').length ? '已记录原图' : ''} ${assets.filter((asset) => asset.role === 'mask').length ? '· 已记录 mask' : ''}</span>
        </div>
      </article>`;
  }).join('');

  if (counts.total > 1) {
    badge.title = `成功 ${counts.succeeded}，失败 ${counts.failed}`;
  }

  ensureSelection();
}

function findSelection(jobId, outputIndex) {
  const job = state.batch?.jobs?.find((candidate) => candidate.id === Number(jobId));
  if (!job) return null;
  const output = jobOutputs(job)[Number(outputIndex)];
  if (!output) return null;
  return {
    job,
    output,
    outputIndex: Number(outputIndex),
    asset: resultAssetFor(job, output),
  };
}

function ensureSelection() {
  let selection = state.selected
    ? findSelection(state.selected.jobId, state.selected.outputIndex)
    : null;
  if (!selection) {
    for (const job of state.batch?.jobs || []) {
      if (jobOutputs(job).length) {
        selection = { job, output: jobOutputs(job)[0], outputIndex: 0, asset: resultAssetFor(job, jobOutputs(job)[0]) };
        break;
      }
    }
  }
  state.selected = selection ? { jobId: selection.job.id, outputIndex: selection.outputIndex } : null;
  document.querySelectorAll('.result-thumb').forEach((button) => {
    const selected = selection
      && Number(button.dataset.jobId) === selection.job.id
      && Number(button.dataset.outputIndex) === selection.outputIndex;
    button.classList.toggle('selected', Boolean(selected));
  });
  renderSelection(selection);
}

function selectOutput(jobId, outputIndex) {
  const selection = findSelection(jobId, outputIndex);
  if (!selection) return;
  state.selected = { jobId: selection.job.id, outputIndex: selection.outputIndex };
  document.querySelectorAll('.result-thumb').forEach((button) => {
    button.classList.toggle('selected', Number(button.dataset.jobId) === selection.job.id
      && Number(button.dataset.outputIndex) === selection.outputIndex);
  });
  renderSelection(selection);
}

function updateCompareSlider() {
  const value = Number($('compare-slider').value);
  const hasBefore = !$('compare-before').hidden;
  $('compare-after-wrap').style.clipPath = comparisonClipPath(value, hasBefore);
  $('compare-divider').style.left = `${value}%`;
}

async function renderSelection(selection) {
  const card = $('compare-card');
  if (!selection) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const { job, output, outputIndex, asset } = selection;
  const resultUrl = api.viewUrl(output);
  const beforeAsset = inputAssets(job, 'source')[0] || inputAssets(job, 'candidate')[0];
  const beforeUrl = beforeAsset ? api.viewUrl(beforeAsset) : '';

  $('compare-after').src = resultUrl;
  $('compare-before').hidden = !beforeUrl;
  $('compare-slider').hidden = !beforeUrl;
  $('compare-divider').hidden = !beforeUrl;
  document.querySelector('.compare-label-before').hidden = !beforeUrl;
  if (beforeUrl) $('compare-before').src = beforeUrl;
  else $('compare-before').removeAttribute('src');
  $('compare-slider').value = 50;
  updateCompareSlider();

  $('selection-meta').textContent = `任务 #${job.id} · 结果 ${outputIndex + 1} · seed ${job.params?.seed ?? '—'}`;
  $('download-btn').href = resultUrl;
  $('download-btn').download = output.filename || `comfyui-${job.id}.png`;

  const actions = resultActionsFor(
    state.batch?.workflow_id,
    inputAssets(job, 'source').length > 0,
  );
  $('use-sam-mask-btn').hidden = !actions.samMask;
  $('continue-edit-btn').hidden = !actions.edit;
  $('continue-mask-btn').hidden = !actions.repair;
  $('continue-composite-btn').hidden = !actions.composite;
  if (actions.samMask) {
    $('use-sam-mask-btn').textContent = maskEditor.hasMask
      ? '采用并替换当前 mask（4_edit）'
      : '采用此选区并修复（4_edit）';
    $('result-action-help').textContent = maskEditor.hasMask
      ? '这会用当前 SAM 结果替换局部修复页正在使用的 mask，并带入原图；不会自动提交修复。'
      : '这会把黑白选区和原图带入 4_edit_局部修复；之后可手涂修正，不会自动提交修复。';
  } else {
    $('result-action-help').textContent = '这些按钮只切换 workflow 并带入图片，不会自动提交。局部修复需要重新确认 mask；独立合成不会运行生成模型。';
  }

  const hdDefinition = state.workflows.find((item) => item.id === state.batch?.workflow_id);
  const hdOptions = hdTargetOptions(hdDefinition, job);
  $('hd-regenerate-panel').hidden = hdOptions.length === 0;
  if (hdOptions.length) {
    const previous = $('hd-megapixels').value;
    $('hd-megapixels').innerHTML = hdOptions.map((option) => (
      `<option value="${escapeHtml(option)}">${escapeHtml(option)} MP</option>`
    )).join('');
    if (hdOptions.map(String).includes(previous)) $('hd-megapixels').value = previous;
    $('hd-regenerate-btn').disabled = !asset || state.busy;
    $('hd-regenerate-btn').title = asset
      ? '按所选像素创建一个新的单张任务'
      : '结果资产尚未登记；刷新状态后再试';
  }

  $('selected-assets').innerHTML = (job.assets || []).map((item) => `
    <span class="asset-chip">${escapeHtml(item.role)} · ${escapeHtml(item.filename)}</span>
  `).join('') || '<span class="hint">资产记录尚未同步。</span>';

  const requestId = ++state.lineageRequest;
  const lineageList = $('lineage-list');
  lineageList.innerHTML = '<li>读取派生记录…</li>';
  if (!asset) {
    lineageList.innerHTML = '<li>结果资产尚未登记；刷新状态后再查看。</li>';
    return;
  }
  try {
    const lineage = await api.getLineage(asset.id);
    if (requestId !== state.lineageRequest) return;
    lineageList.innerHTML = lineage.map((item) => `
      <li>
        <span class="lineage-depth">${item.depth === 0 ? '当前结果' : `祖先 +${item.depth}`}</span>
        <strong>${escapeHtml(item.kind)}</strong>
        <span class="mono">${escapeHtml(item.filename)}</span>
        <span class="hint">${formatTime(item.created_at)}</span>
      </li>
    `).join('');
  } catch (error) {
    if (requestId === state.lineageRequest) {
      lineageList.innerHTML = `<li>${escapeHtml(described(error))}</li>`;
    }
  }
}

async function promoteSelected() {
  const selection = state.selected ? findSelection(state.selected.jobId, state.selected.outputIndex) : null;
  if (!selection?.job.prompt_id) throw new Error('请先选择一个已完成的结果。');
  const promoted = await api.promoteOutput({
    promptId: selection.job.prompt_id,
    nodeId: selection.output.nodeId,
    index: selection.outputIndex,
  });
  return {
    promoted: {
      id: promoted.asset_id,
      filename: promoted.name,
      subfolder: '',
      type: 'input',
      parent_id: selection.asset?.id || null,
    },
    selection,
  };
}

async function continueWith(mode) {
  if (state.busy) return;
  setBusy(true);
  try {
    const { promoted, selection } = await promoteSelected();
    const original = inputAssets(selection.job, 'source')[0];
    const targetWorkflow = mode === 'edit'
      ? 'h3-image-edit'
      : mode === 'mask'
        ? 'h3-mask-repair'
        : 'image-composite';
    await loadDefinition(targetWorkflow);
    state.parentAssetId = selection.asset?.id || null;
    if (mode === 'composite') {
      await setAssetSlot('candidate', promoted);
      if (original) await setAssetSlot('source', original);
    } else {
      await setAssetSlot('source', promoted);
    }
    $('input-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showFormError(described(error));
  } finally {
    setBusy(false);
  }
}

async function useSamMask() {
  if (state.busy) return;
  setBusy(true);
  try {
    const { promoted, selection } = await promoteSelected();
    const original = inputAssets(selection.job, 'source')[0];
    if (!original) {
      throw new Error('这个 SAM 任务没有关联原图；请从 3_edit 重新选择原图并生成选区。');
    }
    const query = selection.job.params?.overrides?.samQuery || state.lastSamQuery || '';
    await loadDefinition('h3-mask-repair');
    await setAssetSlot('source', original);
    await setAssetSlot('mask', promoted, { kind: 'sam', query });
    $('sam-query').value = query;
    state.parentAssetId = original.id || null;
    showFormError('');
    $('input-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showFormError(described(error));
  } finally {
    setBusy(false);
  }
}

async function regenerateHd() {
  if (state.busy) return;
  const selection = state.selected
    ? findSelection(state.selected.jobId, state.selected.outputIndex)
    : null;
  if (!selection?.asset) {
    $('hd-error').textContent = '结果资产尚未登记；请刷新批次状态后再生成高清版。';
    $('hd-error').hidden = false;
    return;
  }
  const megapixels = Number($('hd-megapixels').value);
  if (!Number.isFinite(megapixels)) return;
  $('hd-error').hidden = true;
  $('hd-error').textContent = '';
  setBusy(true);
  $('hd-regenerate-btn').disabled = true;
  $('hd-regenerate-btn').textContent = '提交中…';
  try {
    const batch = await api.regenerateJob(selection.job.id, {
      megapixels,
      resultAssetId: selection.asset.id,
    });
    state.parentAssetId = null;
    state.selected = null;
    state.batch = batch;
    renderBatch(batch);
    schedulePolling();
    refreshHistory().catch(() => {});
    $('task-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    $('hd-error').textContent = `高清重生成失败：${described(error)}`;
    $('hd-error').hidden = false;
  } finally {
    setBusy(false);
    $('hd-regenerate-btn').disabled = false;
    $('hd-regenerate-btn').textContent = '生成高清版';
  }
}

async function retryJob(jobId) {
  if (state.busy) return;
  setBusy(true);
  try {
    await api.retryJob(jobId);
    const batch = await api.getBatch(state.batch.id);
    renderBatch(batch);
    schedulePolling();
  } catch (error) {
    showFormError(described(error));
  } finally {
    setBusy(false);
  }
}

async function runSamPreview() {
  if (state.busy) return;
  if (!hasPreparedInput('source')) {
    showFormError('请先选择原图。');
    return;
  }
  const query = $('sam-query').value.trim();
  if (!query) {
    showFormError('请填写要选择的物体。');
    return;
  }
  setBusy(true);
  try {
    const source = await uploadSlot('source');
    const batch = await api.submitBatch({
      workflowId: 'sam3-text-mask',
      count: 1,
      values: { samQuery: query },
      inputs: { source },
    });
    state.selected = null;
    state.lastSamQuery = query;
    state.batch = batch;
    renderBatch(batch);
    schedulePolling();
    refreshHistory().catch(() => {});
  } catch (error) {
    showFormError(described(error));
  } finally {
    setBusy(false);
  }
}

async function loadBatch(batchId) {
  stopPolling();
  state.parentAssetId = null;
  try {
    const batch = await api.getBatch(batchId);
    state.batch = batch;
    state.selected = null;
    renderBatch(batch);
    if (batch.jobs.some(isJobActive)) schedulePolling();
    $('task-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showFatal(described(error));
  }
}

async function refreshHistory() {
  state.history = await api.listBatches();
  const container = $('history-list');
  if (!state.history.length) {
    container.innerHTML = '<div class="empty-state">还没有持久化批次。</div>';
    return;
  }
  container.innerHTML = state.history.map((batch) => {
    const succeeded = batch.succeeded || 0;
    const failed = batch.failed || 0;
    const workflowName = state.workflows.find((item) => item.id === batch.workflow_id)?.name
      || batch.workflow_id;
    return `
      <button class="history-row ${state.batch?.id === batch.id ? 'current' : ''}" type="button"
        data-batch-id="${escapeHtml(batch.id)}">
        <span>
          <strong>${escapeHtml(workflowName)}</strong>
          <span class="hint mono">${escapeHtml(batch.id)}</span>
        </span>
        <span class="history-numbers">${batch.job_count} 个任务 · ${succeeded} 成功 · ${failed} 失败</span>
        <time>${formatTime(batch.created_at)}</time>
      </button>`;
  }).join('');
}

function bindEvents() {
  $('workflow-select').addEventListener('change', (event) => {
    loadDefinition(event.target.value).catch((error) => showFatal(described(error)));
  });
  $('job-form').addEventListener('submit', submitJob);
  $('seed-mode').addEventListener('change', () => {
    $('seed-fixed-wrap').hidden = $('seed-mode').value !== 'fixed';
  });
  $('randomize-seed').addEventListener('click', () => {
    $('seed-value').value = randomSeed();
    $('seed-mode').value = 'fixed';
    $('seed-fixed-wrap').hidden = false;
  });

  $('input-slots').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-input-action]');
    if (!button) return;
    const name = button.dataset.inputName;
    if (button.dataset.inputAction === 'choose') {
      const input = [...document.querySelectorAll('input[data-input-file]')]
        .find((candidate) => candidate.dataset.inputFile === name);
      input?.click();
    } else if (button.dataset.inputAction === 'remove') {
      removeInput(name);
    }
  });
  $('input-slots').addEventListener('change', (event) => {
    const name = event.target.dataset.inputFile;
    if (!name || !event.target.files?.length) return;
    handleInputFile(name, event.target.files[0]).catch((error) => showFormError(described(error)));
    event.target.value = '';
  });

  document.querySelectorAll('[data-mask-tool]').forEach((button) => {
    button.addEventListener('click', () => {
      maskEditor.setTool(button.dataset.maskTool);
      document.querySelectorAll('[data-mask-tool]').forEach((candidate) => {
        candidate.classList.toggle('active', candidate === button);
      });
    });
  });
  document.querySelector('[data-mask-tool="brush"]').classList.add('active');
  $('brush-size').addEventListener('input', (event) => maskEditor.setBrushSize(event.target.value));
  $('undo-mask').addEventListener('click', () => {
    maskEditor.undo();
    if (!maskEditor.hasMask) state.maskSource = null;
    updateMaskSummary();
  });
  $('clear-mask').addEventListener('click', clearMaskSelection);
  $('toggle-mask-editor').addEventListener('click', () => setMaskEditorOpen(!state.maskEditorOpen));
  $('upload-mask-btn').addEventListener('click', () => $('mask-file-input').click());
  $('mask-file-input').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) handleInputFile('mask', file).catch((error) => showFormError(described(error)));
    event.target.value = '';
  });
  $('mask-canvas').addEventListener('pointerup', noteMaskEdited);
  $('mask-canvas').addEventListener('pointercancel', noteMaskEdited);
  $('sam-preview-btn').addEventListener('click', runSamPreview);

  $('batch-jobs').addEventListener('click', (event) => {
    const retry = event.target.closest('button[data-retry-job]');
    if (retry) {
      if (retry.dataset.retryUnknown === 'true' && !globalThis.confirm(
        'ComfyUI 队列和历史中都找不到该任务，无法确认它是否仍会生成结果。确定要重新提交吗？',
      )) return;
      retryJob(Number(retry.dataset.retryJob)).catch((error) => showFormError(described(error)));
      return;
    }
    const thumbnail = event.target.closest('button[data-output-index]');
    if (thumbnail) selectOutput(Number(thumbnail.dataset.jobId), Number(thumbnail.dataset.outputIndex));
  });
  $('history-list').addEventListener('click', (event) => {
    const row = event.target.closest('button[data-batch-id]');
    if (row) loadBatch(row.dataset.batchId);
  });
  $('refresh-history').addEventListener('click', () => {
    refreshHistory().catch((error) => showFatal(described(error)));
  });
  $('compare-slider').addEventListener('input', updateCompareSlider);
  $('continue-edit-btn').addEventListener('click', () => continueWith('edit'));
  $('continue-mask-btn').addEventListener('click', () => continueWith('mask'));
  $('continue-composite-btn').addEventListener('click', () => continueWith('composite'));
  $('use-sam-mask-btn').addEventListener('click', useSamMask);
  $('hd-regenerate-btn').addEventListener('click', regenerateHd);
}

async function loadVersion() {
  const target = $('app-version');
  try {
    const health = await api.getHealth();
    const raw = String(health?.version || '').trim();
    if (!raw) {
      target.textContent = '版本信息不可用';
      return;
    }
    target.textContent = `版本 ${/^v/i.test(raw) ? raw : `v${raw}`}`;
  } catch {
    target.textContent = '版本信息不可用';
  }
}

async function init() {
  bindEvents();
  loadVersion();
  try {
    state.workflows = await api.listWorkflows();
    const select = $('workflow-select');
    select.innerHTML = state.workflows.map((workflow) => `
      <option value="${escapeHtml(workflow.id)}">${escapeHtml(workflow.name || workflow.id)}</option>
    `).join('');
    select.disabled = false;
    const requested = new URLSearchParams(globalThis.location?.search || '').get('workflow');
    const initial = state.workflows.some((workflow) => workflow.id === requested)
      ? requested
      : 'h3-t2i';
    await loadDefinition(initial);
    await refreshHistory();
    showFatal('');
  } catch (error) {
    showFatal(`客户端初始化失败：${described(error)}。请确认后端扩展已随镜像安装并重启容器。`);
  }
}

init();
