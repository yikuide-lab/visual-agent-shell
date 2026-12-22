import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyWorkflowTemplate,
  deleteUserWorkflowTemplate,
  listWorkflowTemplates,
  saveUserWorkflowTemplate,
} from "../src/main/workflow-templates";
import { allocateUserTemplateId, sanitizeTemplateId } from "../src/main/workflow-user-templates";

const ROOT = path.resolve(import.meta.dirname, "..");
const RESOURCES = path.join(ROOT, "resources");

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: my-saved-flow
  title: Saved Flow
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: Plan the work
`;

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "vas-tpl-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("user workflow templates", () => {
  it("sanitize and allocate ids", () => {
    expect(sanitizeTemplateId("My Flow!!")).toBe("my-flow");
    expect(allocateUserTemplateId("code-review", ["code-review"])).toBe("code-review-2");
  });

  it("saves, lists, applies, and deletes a user template without touching builtins", async () => {
    const userData = tmp();
    const cwd = tmp();
    const saved = await saveUserWorkflowTemplate({
      yaml: YAML,
      userData,
      appRoot: ROOT,
      isPackaged: false,
      resourcesPath: RESOURCES,
      sourceWorkflowName: "demo",
    });
    expect(saved.ok).toBe(true);
    expect(saved.template?.builtin).toBe(false);
    expect(saved.template?.id).toBe("my-saved-flow");

    const listed = listWorkflowTemplates(ROOT, false, RESOURCES, userData);
    expect(listed.some((t) => t.builtin !== false && t.id === "code-review")).toBe(true);
    expect(listed.some((t) => t.id === "my-saved-flow" && t.builtin === false)).toBe(true);

    const applied = applyWorkflowTemplate("my-saved-flow", cwd, ROOT, false, RESOURCES, userData);
    expect(applied.ok).toBe(true);
    expect(readFileSync(path.join(cwd, ".vca/workflows/my-saved-flow.yaml"), "utf8")).toContain("Saved Flow");

    const blocked = await saveUserWorkflowTemplate({
      yaml: YAML,
      userData,
      appRoot: ROOT,
      isPackaged: false,
      resourcesPath: RESOURCES,
      id: "code-review",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/内置/);

    expect(deleteUserWorkflowTemplate("code-review", userData, ROOT, false, RESOURCES).ok).toBe(false);
    expect(deleteUserWorkflowTemplate("my-saved-flow", userData, ROOT, false, RESOURCES).ok).toBe(true);
    expect(listWorkflowTemplates(ROOT, false, RESOURCES, userData).some((t) => t.id === "my-saved-flow")).toBe(false);
  });

  it("refuses empty yaml", async () => {
    const r = await saveUserWorkflowTemplate({
      yaml: "  ",
      userData: tmp(),
      appRoot: ROOT,
      isPackaged: false,
      resourcesPath: RESOURCES,
    });
    expect(r.ok).toBe(false);
  });
});
