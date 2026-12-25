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
export const SEED_MAX = Number.MAX_SAFE_INTEGER;

export class WorkflowValidationError extends Error {
  constructor(issues) {
    super('请检查表单中的输入。');
    this.name = 'WorkflowValidationError';
    this.issues = issues;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function randomSeed() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    return Math.floor(Math.random() * SEED_MAX);
  }
  const values = cryptoApi.getRandomValues(new Uint32Array(2));
  return (values[0] & 0x1fffff) * 0x100000000 + values[1];
}

export function defaultValues(definition) {
  const values = {};
  for (const [field, binding] of Object.entries(definition.bindings || {})) {
    if (Object.hasOwn(binding, 'default')) {
      values[field] = binding.default;
    }
  }
  return values;
}

function normalizeField(field, binding, rawValue, issues, definition) {
  let value = rawValue;
  if (value === undefined && Object.hasOwn(binding, 'default')) {
    value = binding.default;
  }

  if (binding.type === 'string') {
    if (typeof value !== 'string') {
      issues[field] = '请填写有效文本。';
      return undefined;
    }
    value = field === 'prompt' || field === 'samQuery' ? value.trim() : value;
    const maxLength = binding.maxLength
      || (['prompt', 'samQuery'].includes(field) ? definition.promptMaxLength : undefined)
      || (field === 'prompt' ? 20000 : undefined);
    if (maxLength && value.length > maxLength) {
      issues[field] = `内容不能超过 ${maxLength} 个字符。`;
    }
  } else if (binding.type === 'boolean') {
    if (typeof value !== 'boolean') issues[field] = '开关值无效。';
  } else if (binding.type === 'number') {
    value = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues[field] = '请选择有效数值。';
    }
  } else if (binding.type === 'integer') {
    const blank = value === null
      || value === undefined
      || (typeof value === 'string' && value.trim() === '');
    value = blank ? NaN : Number(value);
    if (!Number.isInteger(value)) issues[field] = '请输入有效整数。';
  }

  if (binding.options && !binding.options.includes(value)) {
    issues[field] = '请选择允许的数值。';
  }
  return value;
}

export function normalizeSubmission(definition, raw = {}) {
  const issues = {};
  const values = {};
  const bindings = definition.bindings || {};
  const suppliedValues = isPlainObject(raw.values) ? raw.values : {};

  for (const [field, binding] of Object.entries(bindings)) {
    if (field === 'seed' && raw.seedMode === 'random' && suppliedValues.seed === undefined) {
      values.seed = randomSeed();
      continue;
    }
    values[field] = normalizeField(field, binding, suppliedValues[field], issues, definition);
  }

  for (const field of definition.requiredFields || []) {
    if (values[field] === undefined || values[field] === '') {
      issues[field] = field === 'samQuery' ? '请填写要选择的物体。' : '请填写修改指令。';
    }
  }

  const candidates = definition.candidates || { min: 1, max: 1, default: 1 };
  const rawCount = raw.count ?? candidates.default ?? 1;
  const count = typeof rawCount === 'string' && rawCount.trim() !== ''
    ? Number(rawCount)
    : rawCount;
  if (!Number.isInteger(count) || count < candidates.min || count > candidates.max) {
    issues.count = `候选数量必须为 ${candidates.min}–${candidates.max}。`;
  }
  if (bindings.seed && Number.isInteger(values.seed)) {
    if (values.seed < 0 || values.seed > SEED_MAX - count) {
      issues.seed = `seed 必须在 0 到 ${SEED_MAX - count} 之间，并为连续候选留出空间。`;
    }
  }

  const inputs = isPlainObject(raw.inputs) ? raw.inputs : {};
  for (const [name, spec] of Object.entries(definition.inputs || {})) {
    if (spec.required !== false && !inputs[name]) {
      issues[`input.${name}`] = `请先准备${spec.label || name}。`;
    }
  }

  const payload = {
    workflowId: definition.id,
    count,
    values,
    inputs,
  };

  if (definition.resolutionMode === 'dimensions') {
    const defaults = definition.defaults || {};
    payload.ratio = raw.ratio ?? defaults.ratio ?? '1:1';
    const rawMegapixels = raw.megapixels ?? defaults.megapixels;
    payload.megapixels = typeof rawMegapixels === 'string' && rawMegapixels.trim() !== ''
      ? Number(rawMegapixels)
      : rawMegapixels;
    if (!definition.ratioOptions?.includes(payload.ratio)) {
      issues.ratio = '请选择有效比例。';
    }
    if (!definition.resolutionMegapixelOptions?.includes(payload.megapixels)) {
      issues.megapixels = '请选择有效分辨率。';
    }
  }

  if (raw.parentAssetId) payload.parentAssetId = raw.parentAssetId;
  if (Object.keys(issues).length > 0) {
    throw new WorkflowValidationError(issues);
  }
  return payload;
}

export function assertWorkflowTemplate(prompt, definition) {
  const errors = [];
  if (!isPlainObject(prompt) || Object.keys(prompt).length === 0) {
    return ['API workflow template is empty.'];
  }

  const targets = [
    ...Object.entries(definition.bindings || {}).map(([field, binding]) => ({
      label: field,
      ...binding,
    })),
    ...Object.entries(definition.inputs || {}).map(([field, input]) => ({
      label: `input.${field}`,
      ...input,
    })),
  ];

  for (const target of targets) {
    const node = prompt[target.node];
    if (!node) {
      errors.push(`missing ${target.label} node ${target.node}`);
      continue;
    }
    if (target.classType && node.class_type !== target.classType) {
      errors.push(`${target.label} node ${target.node} has the wrong class type`);
    }
    if (!isPlainObject(node.inputs)) {
      errors.push(`${target.label} node ${target.node} has no inputs`);
    } else if (!Object.hasOwn(node.inputs, target.input)) {
      errors.push(`${target.label} binding is missing ${target.node}.inputs.${target.input}`);
    }
  }

  for (const [nodeId, node] of Object.entries(prompt)) {
    if (!isPlainObject(node.inputs)) {
      errors.push(`node ${nodeId} has no inputs`);
      continue;
    }
    for (const [inputName, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') {
        if (!prompt[value[0]]) {
          errors.push(`node ${nodeId}.${inputName} links to missing node ${value[0]}`);
        }
        if (!Number.isInteger(value[1]) || value[1] < 0) {
          errors.push(`node ${nodeId}.${inputName} has an invalid output slot`);
        }
      }
    }
  }
  return errors;
}
