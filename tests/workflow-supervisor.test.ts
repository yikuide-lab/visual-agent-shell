import { describe, expect, it } from "vitest";
import { extractSharedPatch } from "../resources/workflow-engine/engine/shared-vision.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("supervisor shared vision + templates", () => {
  it("extractSharedPatch 识别监督者改图 JSON", () => {
    const patch = extractSharedPatch({
      text: '{"noop":false,"rationale":"gap","add":[{"id":"x","type":"llm","deps":[]}]}',
    });
    expect(patch?.supervisor_patch?.rationale).toBe("gap");
    expect(patch?.supervisor_patch?.add?.[0]?.id).toBe("x");
  });

  it("extractSharedPatch 识别 shared.supervisor_patch", () => {
    const patch = extractSharedPatch({
      shared: { supervisor_patch: { noop: true } },
    });
    expect(patch?.supervisor_patch?.noop).toBe(true);
  });

  it("内置 supervisor-decide / self-feedback-supervisor 模板存在且含关键字段", () => {
    const decide = readFileSync(
      join(process.cwd(), "resources/workflow-templates/supervisor-decide.yaml"),
      "utf8",
    );
    expect(decide).toContain("name: supervisor-decide");
    expect(decide).toContain("topologyJson");

    const main = readFileSync(
      join(process.cwd(), "resources/workflow-templates/self-feedback-supervisor.yaml"),
      "utf8",
    );
    expect(main).toContain("ref: supervisor-decide");
    expect(main).toContain("requireApproval: false");
  });
});

