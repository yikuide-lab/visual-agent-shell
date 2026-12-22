import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectCapabilityToolCatalog, staticCapabilityTools } from "../src/main/capability-tool-catalog";
import type { Settings } from "../src/shared/settings";

function settings(): Settings {
  return {
    providers: {
      p1: {
        id: "p1",
        name: "P1",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://api.example.com", apiKey: "k" },
        models: { coder: { capabilities: ["coding"] }, off: { enabled: false } },
      },
    },
    mcpServers: {
      postgres: { type: "stdio", enabled: true, command: "node", args: ["x.mjs"] },
      off: { type: "stdio", enabled: false, command: "node" },
    },
    skills: { disabled: [], extraRoots: [] },
    plugins: { enabled: {}, sources: [] },
    vasAgent: {
      subAgents: [
        {
          id: "sub-writer",
          name: "Writer",
          rolePrompt: "You are a writer.",
          preferredModel: "p1/coder",
          tags: ["writing"],
        },
      ],
    },
  } as unknown as Settings;
}

describe("main capability tool catalog", () => {
  it("collects providers, user MCP and skills from a temp home", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cat-"));
    try {
      const skillDir = path.join(home, ".agents", "skills", "review");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: review\ndescription: Review diffs\n---\n");
      const snap = collectCapabilityToolCatalog({
        settings: settings(),
        plugins: [],
        home,
        appRoot: process.cwd(),
        isPackaged: false,
        resourcesPath: path.join(process.cwd(), "resources"),
        domains: [{ id: "general", title: "通用" }],
        workflows: [{ name: "summarize", scope: "project" }],
      });
      const ids = snap.entries.map((e) => e.id);
      expect(ids).toContain("p1/coder");
      expect(ids).toContain("p1/off");
      expect(ids).toContain("mcp://local/postgres");
      expect(ids).toContain(skillDir);
      expect(ids).toContain("tool://local/report.render");
      const wf = snap.entries.find((e) => e.id === "workflow://local/summarize");
      expect(wf?.kind).toBe("workflow");
      expect(wf?.category).toBe("工作流");
      const agent = snap.entries.find((e) => e.id === "agent://local/sub-writer");
      expect(agent?.kind).toBe("agent");
      expect(agent?.meta?.rolePrompt).toBe("You are a writer.");
      const off = snap.entries.find((e) => e.id === "mcp://local/off");
      expect(off?.availability).toBe("disabled");
      const modelOff = snap.entries.find((e) => e.id === "p1/off");
      expect(modelOff?.availability).toBe("disabled");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("marks info tools / notifiers as needs-config until configured", () => {
    const tools = staticCapabilityTools(settings());
    const byId = new Map(tools.map((t) => [t.id, t]));
    expect(byId.get("tool://local/web.search")?.availability).toBe("needs-config");
    expect(byId.get("tool://local/notify.email")?.availability).toBe("needs-config");
    expect(byId.get("tool://local/report.render")?.availability).toBe("ready");
  });
});
