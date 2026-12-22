/**
 * 运行中步骤 heal：用 LLM 只修补失败步骤，再 applyStepHeal 写回 live 快照。
 */
import { parseWorkflow, serializeWorkflow, validateWorkflow } from "./workflow-engine/engine/models.js";
import { applyStepHeal } from "./workflow-engine/engine/engine.js";

export function stripYamlFence(text) {
  const t = String(text ?? "").trim();
  const fenced = t.match(/^```(?:ya?ml)?\s*\n([\s\S]*?)\n```$/i);
  return (fenced ? fenced[1] : t).trim();
}

export function buildHealPrompt(input) {
  const stepId = String(input?.stepId ?? "");
  const error = String(input?.error ?? "");
  return [
    `Diagnose and repair ONLY step "${stepId}" so it can succeed on retry.`,
    `Failure: ${error}`,
    "",
    "Constraints:",
    "- Keep metadata.uid and metadata.name unchanged.",
    "- Keep every other step id unless a dependency of the failed step must change.",
    `- You may rewrite step "${stepId}" (run, prompt, inputs, deps, retries, capability, role).`,
    "- Prefer step.capability for model routing; keep step.role as persona only; omit step.model unless pinning is required.",
    "- Return a complete Workflow YAML document and nothing else.",
  ].join("\n");
}

export async function healLiveWorkflow(input) {
  const workflow = input?.workflow;
  const stepId = typeof input?.stepId === "string" ? input.stepId : "";
  const error = String(input?.error ?? "step failed");
  const designYaml = input?.designYaml;
  if (!workflow || !stepId) return { error: "heal 缺少 workflow 或 stepId" };
  if (typeof designYaml !== "function") return { error: "heal handler unavailable" };

  let yaml;
  try {
    yaml = await serializeWorkflow(workflow);
  } catch (err) {
    return { error: String(err?.message ?? err) };
  }

  let designedRaw;
  try {
    designedRaw = await designYaml(buildHealPrompt({ stepId, error }), yaml);
  } catch (err) {
    return { error: String(err?.message ?? err) };
  }

  const designed = stripYamlFence(designedRaw);
  if (!designed) return { error: "heal LLM 返回空 YAML" };

  try {
    const parsed = await parseWorkflow(designed);
    const validation = validateWorkflow(parsed);
    if (!validation.ok) {
      const detail = validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
      return { error: detail || "healed YAML failed validation" };
    }
    return { workflow: applyStepHeal(workflow, stepId, parsed) };
  } catch (err) {
    return { error: String(err?.message ?? err) };
  }
}
