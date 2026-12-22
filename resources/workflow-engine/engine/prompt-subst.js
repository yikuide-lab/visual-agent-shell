/**
 * 工作流文本占位符替换。
 * 支持 {{param}} 与 $NAME / $step.field（含连字符 step id，如 $data-plan、
 * $review-structure.output）。prompt/problem/QUESTION 别名互通；常见可选材料键缺省为空串。
 * `.output` 约定：若对象无 output 字段则回退到 `.text`，再否则用对象本身。
 */

const PROBLEM_KEYS = ['PROBLEM', 'problem', 'QUESTION', 'question', 'PROMPT', 'prompt'];
const OPTIONAL_EMPTY_KEYS = [
  'CONTEXT',
  'context',
  'ARTIFACTS',
  'artifacts',
  'DOCUMENTS',
  'documents',
  'DATASET',
  'dataset',
  'DOCUMENT',
  'document',
  'AUDIENCE',
  'audience',
  'STANDARDS',
  'standards',
  'BRANCH',
  'branch',
];

export function formatSubstValue(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function pickFirstString(params, keys) {
  if (!params) return undefined;
  for (const key of keys) {
    const value = params[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * 原始值树（未 stringify），供路径访问。
 * @param {Record<string, unknown>|undefined|null} params
 * @param {Record<string, unknown>|undefined|null} stepOutputs
 */
export function buildPromptSubstRoots(params, stepOutputs) {
  /** @type {Record<string, unknown>} */
  const roots = { ...(params ?? {}) };

  const problem = pickFirstString(params, PROBLEM_KEYS);
  if (problem !== undefined) {
    for (const key of PROBLEM_KEYS) {
      if (roots[key] === undefined) roots[key] = problem;
    }
  }

  for (const key of OPTIONAL_EMPTY_KEYS) {
    if (roots[key] === undefined) roots[key] = '';
  }

  for (const [key, value] of Object.entries(stepOutputs ?? {})) {
    roots[key] = value;
  }

  return roots;
}

/**
 * @param {Record<string, unknown>} roots
 * @param {string} keyPath
 */
export function resolveSubstValue(roots, keyPath) {
  if (Object.prototype.hasOwnProperty.call(roots, keyPath)) {
    return roots[keyPath];
  }

  const parts = keyPath.split('.');
  if (parts.length < 2) return undefined;

  // 最长前缀匹配（兼容极少数字段名含点的 param）
  for (let len = parts.length - 1; len >= 1; len--) {
    const rootKey = parts.slice(0, len).join('.');
    if (!Object.prototype.hasOwnProperty.call(roots, rootKey)) continue;
    let cur = roots[rootKey];
    for (let i = len; i < parts.length; i++) {
      const seg = parts[i];
      if (seg === 'output') {
        if (cur && typeof cur === 'object' && !Array.isArray(cur) && Object.prototype.hasOwnProperty.call(cur, 'output')) {
          cur = cur.output;
        } else if (cur && typeof cur === 'object' && !Array.isArray(cur) && typeof cur.text === 'string') {
          cur = cur.text;
        }
        // 否则 .output 视为恒等（整个步骤结果即输出）
        continue;
      }
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[seg];
    }
    return cur;
  }
  return undefined;
}

/** @deprecated 测试兼容：扁平 string map（无路径展开） */
export function buildPromptSubstMap(params, stepOutputs) {
  const roots = buildPromptSubstRoots(params, stepOutputs);
  /** @type {Record<string, string>} */
  const map = {};
  for (const [key, value] of Object.entries(roots)) {
    const formatted = formatSubstValue(value);
    if (formatted !== undefined) map[key] = formatted;
  }
  return map;
}

/**
 * @param {string|undefined|null} text
 * @param {Record<string, unknown>} roots
 */
export function substPromptText(text, roots) {
  let out = String(text ?? '');
  const replaceKey = (key) => {
    const value = resolveSubstValue(roots, key);
    if (value === undefined) return undefined;
    return formatSubstValue(value) ?? '';
  };

  out = out.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key) => {
    const next = replaceKey(key);
    return next === undefined ? match : next;
  });
  // $NAME / $step.field：字母/下划线开头，允许词字符、连字符与点路径
  out = out.replace(/\$([A-Za-z_][\w.-]*)/g, (match, key) => {
    const next = replaceKey(key);
    return next === undefined ? match : next;
  });
  return out;
}

/**
 * @param {string|undefined|null} text
 * @param {Record<string, unknown>|undefined|null} params
 * @param {Record<string, unknown>|undefined|null} stepOutputs
 */
export function substWorkflowText(text, params, stepOutputs) {
  return substPromptText(text, buildPromptSubstRoots(params, stepOutputs));
}

/**
 * @param {{ prompt?: string, inputs?: Record<string, unknown> }} step
 * @param {{ params?: Record<string, unknown>, shared?: Record<string, unknown>, stepOutputs?: Record<string, unknown> }} context
 */
export function composePrompt(step, context) {
  const roots = buildPromptSubstRoots(context.params, context.stepOutputs);
  const parts = [];
  if (step.prompt) parts.push(substPromptText(step.prompt, roots));

  const inputs = step.inputs;
  if (inputs && typeof inputs === 'object' && !Array.isArray(inputs) && Object.keys(inputs).length > 0) {
    /** @type {Record<string, unknown>} */
    const substInputs = {};
    for (const [key, value] of Object.entries(inputs)) {
      substInputs[key] = typeof value === 'string' ? substPromptText(value, roots) : value;
    }
    parts.push(`## Inputs\n${JSON.stringify(substInputs, null, 2)}`);
  }

  const shared = context.shared ?? {};
  if (Object.keys(shared).length > 0) {
    parts.push(`## Shared vision\n${JSON.stringify(shared, null, 2)}`);
  }
  const outs = context.stepOutputs ?? {};
  if (Object.keys(outs).length > 0) {
    parts.push(`## Upstream step outputs\n${JSON.stringify(outs, null, 2)}`);
  }
  return parts.join('\n\n');
}

/** 从 run.tasks 收集已成功步骤的结果，供 approval / script 替换。 */
export function collectSucceededStepOutputs(run) {
  /** @type {Record<string, unknown>} */
  const outs = {};
  if (!run?.tasks) return outs;
  for (const [stepId, task] of Object.entries(run.tasks)) {
    if (task?.result !== undefined) {
      outs[stepId] = task.result;
      continue;
    }
    const succeeded = task?.dispatches
      ?.slice()
      .reverse()
      .find((d) => d.status === 'succeeded' && d.result !== undefined);
    if (succeeded?.result !== undefined) outs[stepId] = succeeded.result;
  }
  return outs;
}
