import { describe, expect, it, vi } from "vitest";
import {
  appendPersonalityToSystem,
  BUILTIN_VAS_AGENT_PERSONALITIES,
  cloneAwfVasAgentPersonality,
  DEFAULT_PERSONALITY_ID,
  listAwfVasAgentPersonalities,
  personalityDisplayIcon,
  resolveActivePersonality,
  resolveVasAgentPersonalities,
  sanitizeVasAgentPersonality,
  sanitizeVasAgentPersonalityIcon,
  sanitizeVasAgentPersonalities,
  shareVasAgentPersonalityToAwf,
} from "../src/shared/vas-agent-personality";
import { sanitizeVasAgent } from "../src/main/settings";

describe("vas-agent personalities", () => {
  it("内置预设为人设角色（非功能顾问）且各有 icon", () => {
    const ids = BUILTIN_VAS_AGENT_PERSONALITIES.map((p) => p.id);
    expect(ids).toContain("builtin-default");
    expect(ids).toContain("builtin-tsundere");
    expect(ids).toContain("builtin-flatter");
    expect(ids).toContain("builtin-bootlicker");
    expect(ids).toContain("builtin-haughty");
    expect(ids).toContain("builtin-absurd");
    expect(ids).toContain("builtin-humor");
    expect(ids).toContain("builtin-paranoid");
    expect(ids).not.toContain("builtin-bind");
    expect(ids).not.toContain("builtin-scan");
    expect(ids).not.toContain("builtin-tune");
    const names = BUILTIN_VAS_AGENT_PERSONALITIES.map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining(["温和", "傲娇", "谄媚", "狗腿", "高高在上", "抽象", "幽默", "偏执"]),
    );
    const icons = BUILTIN_VAS_AGENT_PERSONALITIES.map((p) => p.icon);
    expect(icons.every((i) => typeof i === "string" && i.length > 0)).toBe(true);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("resolve 合并内置与本地；同 id 本地覆盖", () => {
    const list = resolveVasAgentPersonalities([
      {
        id: "local-1",
        name: "严师",
        systemPrompt: "语气严厉",
        source: "local",
      },
      {
        id: "builtin-default",
        name: "被覆盖",
        systemPrompt: "不应出现在 resolve 的 builtin 槽（sanitize 会丢）",
        source: "local",
      },
    ]);
    expect(list.some((p) => p.id === "local-1")).toBe(true);
    // resolve 允许 map 覆盖；sanitize 会拒绝伪造 builtin id
    expect(list.find((p) => p.id === "builtin-default")?.name).toBe("被覆盖");
  });

  it("sanitize 拒绝伪造 builtin；保留 local/awf", () => {
    expect(
      sanitizeVasAgentPersonality({
        id: "builtin-default",
        name: "x",
        systemPrompt: "y",
        source: "builtin",
      }),
    ).toBeNull();
    const local = sanitizeVasAgentPersonality({
      id: "local-a",
      name: " 严师 ",
      systemPrompt: " 简洁 ",
      source: "local",
      icon: " 🦉 ",
    });
    expect(local).toEqual({
      id: "local-a",
      name: "严师",
      systemPrompt: "简洁",
      source: "local",
      icon: "🦉",
    });
    expect(sanitizeVasAgentPersonalityIcon("  ✨  ")).toBe("✨");
    expect(sanitizeVasAgentPersonalityIcon("")).toBeUndefined();
    expect(sanitizeVasAgentPersonalityIcon(1)).toBeUndefined();
    expect(personalityDisplayIcon({ icon: "🔗" })).toBe("🔗");
    expect(personalityDisplayIcon({})).toBeUndefined();
    expect(
      sanitizeVasAgentPersonalities([
        { id: "builtin-default", name: "a", systemPrompt: "b", source: "builtin" },
        { id: "local-a", name: "严师", systemPrompt: "简洁", source: "local" },
        { id: "local-a", name: "dup", systemPrompt: "x", source: "local" },
      ]),
    ).toHaveLength(1);
  });

  it("sanitizeVasAgent 保留 personalities 与 activePersonalityId", () => {
    const s = sanitizeVasAgent({
      defaultModel: "openai/gpt-4.1",
      activePersonalityId: " local-a ",
      personalities: [
        { id: "local-a", name: "严师", systemPrompt: "简洁", source: "local" },
      ],
    });
    expect(s.defaultModel).toBe("openai/gpt-4.1");
    expect(s.activePersonalityId).toBe("local-a");
    expect(s.personalities).toHaveLength(1);
  });

  it("resolveActivePersonality 回落默认；旧功能型 id 迁到温和", () => {
    expect(resolveActivePersonality([], undefined).id).toBe(DEFAULT_PERSONALITY_ID);
    expect(resolveActivePersonality([], "missing").id).toBe(DEFAULT_PERSONALITY_ID);
    expect(resolveActivePersonality([], "builtin-bind").id).toBe(DEFAULT_PERSONALITY_ID);
    expect(resolveActivePersonality([], "builtin-scan").name).toBe("温和");
    const p = resolveActivePersonality(
      [{ id: "local-a", name: "严师", systemPrompt: "简洁", source: "local" }],
      "local-a",
    );
    expect(p.name).toBe("严师");
  });

  it("appendPersonalityToSystem 附加个性块", () => {
    const base = "你是基座助手。";
    const out = appendPersonalityToSystem(base, {
      id: "local-a",
      name: "严师",
      systemPrompt: "语气严厉",
      source: "local",
    });
    expect(out).toContain(base);
    expect(out).toContain("【个性：严师】");
    expect(out).toContain("语气严厉");
    expect(appendPersonalityToSystem(base, null)).toBe(base);
  });
});

describe("AWF personality library client", () => {
  it("list 解析 items；404 标 unavailable", async () => {
    const ok = await listAwfVasAgentPersonalities(async () => ({
      ok: true,
      status: 200,
      json: {
        items: [
          { id: "p1", name: "冷静", system_prompt: "冷静作答", description: "d" },
        ],
      },
    }));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.items).toEqual([
        { id: "p1", name: "冷静", systemPrompt: "冷静作答", description: "d" },
      ]);
    }

    const miss = await listAwfVasAgentPersonalities(async () => ({
      ok: false,
      status: 404,
      error: "not found",
    }));
    expect(miss.ok).toBe(false);
    if (!miss.ok) expect(miss.unavailable).toBe(true);
  });

  it("clone 生成本地 awf 源条目", async () => {
    const r = await cloneAwfVasAgentPersonality(async () => ({ ok: true }), {
      id: "p1",
      name: "冷静",
      systemPrompt: "冷静作答",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.personality.source).toBe("awf");
      expect(r.personality.awfId).toBe("p1");
      expect(r.personality.systemPrompt).toBe("冷静作答");
    }
  });

  it("share 需登录时 needsLogin；成功回写 awfId", async () => {
    const auth = await shareVasAgentPersonalityToAwf(
      async () => ({ ok: false, status: 401, error: "unauthorized" }),
      { name: "a", systemPrompt: "b" },
    );
    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.needsLogin).toBe(true);

    const proxy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: { id: "remote-9" },
    }));
    const ok = await shareVasAgentPersonalityToAwf(proxy, {
      name: "严师",
      systemPrompt: "简洁",
    });
    expect(ok).toEqual({ ok: true, awfId: "remote-9" });
    expect(proxy).toHaveBeenCalledWith({
      path: "/api/vas-agent/personalities",
      method: "POST",
      body: { name: "严师", system_prompt: "简洁", description: "" },
    });
  });
});
