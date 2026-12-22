import { describe, expect, it } from "vitest";
import {
  resolveVasAgentSkill,
  VAS_AGENT_SKILLS,
} from "../src/shared/vas-agent-skills";

describe("vas-agent skills", () => {
  it("目录覆盖对话/绑定/巡检/微调/子代理", () => {
    expect(VAS_AGENT_SKILLS.map((s) => s.id)).toEqual([
      "chat",
      "bind",
      "scan",
      "tune",
      "agents",
    ]);
    expect(VAS_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "讨论咨询",
      "绑定协助",
      "项目巡检",
      "界面微调",
      "子代理",
    ]);
    for (const s of VAS_AGENT_SKILLS) {
      expect(s.description.length).toBeGreaterThan(8);
    }
  });

  it("resolveVasAgentSkill 回落 chat", () => {
    expect(resolveVasAgentSkill("bind").name).toBe("绑定协助");
    expect(resolveVasAgentSkill("missing").id).toBe("chat");
    expect(resolveVasAgentSkill(undefined).id).toBe("chat");
  });
});
