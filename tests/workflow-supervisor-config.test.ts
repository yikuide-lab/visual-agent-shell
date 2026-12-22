import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUPERVISOR_CONFIG,
  applyDynamicMode,
  dynamicModeFromConfig,
  dynamicModeFromSeedless,
  dynamicModeLabelKey,
  ensureSeedlessLaunchYaml,
  formatPatchDiffSummary,
  inferPatchDiff,
  patchDiffFromPayload,
  readSupervisorConfig,
  writeSupervisorConfig,
} from "../src/shared/workflow-supervisor-config";

const BASE = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: a
      type: llm
      prompt: x
`;

describe("workflow-supervisor-config", () => {
  it("write → read round-trip：免审全自动", () => {
    const yaml = writeSupervisorConfig(BASE, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: true,
      capability: "analysis",
      ref: "supervisor-decide",
      requireApproval: false,
    });
    const cfg = readSupervisorConfig(yaml);
    expect(cfg.enabled).toBe(true);
    expect(cfg.capability).toBe("analysis");
    expect(cfg.ref).toBe("supervisor-decide");
    expect(cfg.requireApproval).toBe(false);
    expect(yaml).toMatch(/vas-supervisor:\s*["']?on["']?/);
    expect(yaml).toMatch(/requireApproval:\s*false/);
  });

  it("requireApproval true 写回可读", () => {
    const yaml = writeSupervisorConfig(BASE, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: true,
      capability: "coding",
      ref: "",
      requireApproval: true,
    });
    expect(readSupervisorConfig(yaml).requireApproval).toBe(true);
    expect(yaml).not.toMatch(/ref:/);
  });

  it("关闭监督者", () => {
    const on = writeSupervisorConfig(BASE, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: true,
      capability: "analysis",
      ref: "",
      requireApproval: false,
    });
    const off = writeSupervisorConfig(on, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: false,
      capability: "analysis",
      ref: "",
      requireApproval: false,
    });
    expect(readSupervisorConfig(off).enabled).toBe(false);
  });

  it("seedless + 护栏写回可读", () => {
    const yaml = writeSupervisorConfig(BASE, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: true,
      seedless: true,
      maxSteps: 20,
      maxPatchesPerRun: 5,
      maxAddsPerPatch: 3,
    });
    const cfg = readSupervisorConfig(yaml);
    expect(cfg.seedless).toBe(true);
    expect(cfg.maxSteps).toBe(20);
    expect(cfg.maxPatchesPerRun).toBe(5);
    expect(cfg.maxAddsPerPatch).toBe(3);
    expect(yaml).toMatch(/vas-dynamic:\s*seedless/);
    expect(yaml).toMatch(/mode:\s*seedless/);
  });

  it("dynamicMode helpers：常规 ↔ 无种子", () => {
    expect(dynamicModeFromSeedless(false)).toBe("conventional");
    expect(dynamicModeFromSeedless(true)).toBe("seedless");
    expect(dynamicModeFromConfig({ seedless: false })).toBe("conventional");
    expect(dynamicModeFromConfig({ seedless: true })).toBe("seedless");
    expect(dynamicModeLabelKey("conventional")).toBe("常规模式");
    expect(dynamicModeLabelKey("seedless")).toBe("无种子动态图");

    const seeded = applyDynamicMode(
      { ...DEFAULT_SUPERVISOR_CONFIG, enabled: false, seedless: false },
      "seedless",
    );
    expect(seeded.seedless).toBe(true);
    expect(seeded.enabled).toBe(true);

    const conventional = applyDynamicMode(
      { ...DEFAULT_SUPERVISOR_CONFIG, enabled: true, seedless: true },
      "conventional",
    );
    expect(conventional.seedless).toBe(false);
    expect(conventional.enabled).toBe(true);
  });

  it("applyDynamicMode → YAML：vas-dynamic / spec.dynamic / supervisor.seedless", () => {
    const seedlessYaml = writeSupervisorConfig(
      BASE,
      applyDynamicMode({ ...DEFAULT_SUPERVISOR_CONFIG }, "seedless"),
    );
    const seedlessCfg = readSupervisorConfig(seedlessYaml);
    expect(dynamicModeFromConfig(seedlessCfg)).toBe("seedless");
    expect(seedlessCfg.seedless).toBe(true);
    expect(seedlessCfg.enabled).toBe(true);
    expect(seedlessYaml).toMatch(/vas-dynamic:\s*seedless/);
    expect(seedlessYaml).toMatch(/seedless:\s*true/);

    const conventionalYaml = writeSupervisorConfig(
      seedlessYaml,
      applyDynamicMode(seedlessCfg, "conventional"),
    );
    const conventionalCfg = readSupervisorConfig(conventionalYaml);
    expect(dynamicModeFromConfig(conventionalCfg)).toBe("conventional");
    expect(conventionalCfg.seedless).toBe(false);
    expect(conventionalYaml).not.toMatch(/vas-dynamic:\s*seedless/);
  });

  it("ensureSeedlessLaunchYaml：已标 seedless 时强制启用监督者并写齐 knobs", () => {
    const bare = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  labels:
    vas-dynamic: seedless
spec:
  supervisor:
    enabled: false
    seedless: true
  steps: []
`;
    const healed = ensureSeedlessLaunchYaml(bare);
    const cfg = readSupervisorConfig(healed);
    expect(cfg.seedless).toBe(true);
    expect(cfg.enabled).toBe(true);
    expect(healed).toMatch(/vas-dynamic:\s*seedless/);
    expect(healed).toMatch(/mode:\s*seedless/);

    const conventional = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: a
      type: llm
      prompt: hi
`;
    expect(ensureSeedlessLaunchYaml(conventional)).toBe(conventional);
  });

  it("legacy 形态可读：仅 label / 仅 spec.dynamic / 仅 supervisor.seedless", () => {
    const labelOnly = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  labels:
    vas-dynamic: seedless
spec:
  steps: []
`;
    expect(readSupervisorConfig(labelOnly).seedless).toBe(true);
    expect(dynamicModeFromConfig(readSupervisorConfig(labelOnly))).toBe("seedless");

    const dynOnly = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  dynamic:
    mode: seedless
  steps: []
`;
    expect(readSupervisorConfig(dynOnly).seedless).toBe(true);

    const supOnly = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  supervisor:
    seedless: true
  steps: []
`;
    expect(readSupervisorConfig(supOnly).seedless).toBe(true);
  });

  it("mode / provider / tiers 往返", () => {
    const yaml = writeSupervisorConfig(BASE, {
      ...DEFAULT_SUPERVISOR_CONFIG,
      enabled: true,
      mode: "workflow",
      provider: "openai",
      model: "gpt-4.1-mini",
      tierEasy: { capability: "draft" },
      tierHard: { capability: "reasoning" },
      ref: "supervisor-decide",
    });
    const cfg = readSupervisorConfig(yaml);
    expect(cfg.mode).toBe("workflow");
    expect(cfg.provider).toBe("openai");
    expect(cfg.model).toBe("gpt-4.1-mini");
    expect(cfg.tierEasy.capability).toBe("draft");
    expect(cfg.tierHard.capability).toBe("reasoning");
    expect(cfg.ref).toBe("supervisor-decide");
    expect(yaml).toMatch(/mode:\s*workflow/);
    expect(yaml).toMatch(/provider:\s*openai/);
  });

  it("旧 YAML 仅 capability/ref 仍可读（mode 默认 auto）", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  labels:
    vas-supervisor: on
spec:
  supervisor:
    enabled: true
    capability: analysis
    ref: supervisor-decide
  steps:
    - id: a
      type: llm
      prompt: x
`;
    const cfg = readSupervisorConfig(yaml);
    expect(cfg.enabled).toBe(true);
    expect(cfg.mode).toBe("auto");
    expect(cfg.capability).toBe("analysis");
    expect(cfg.ref).toBe("supervisor-decide");
    expect(cfg.provider).toBe("");
  });

  it("inferPatchDiff / formatPatchDiffSummary", () => {
    const diff = inferPatchDiff(["a", "b"], ["a", "c"]);
    expect(diff.add).toEqual(["c"]);
    expect(diff.remove).toEqual(["b"]);
    expect(formatPatchDiffSummary(diff)).toContain("+c");
    expect(formatPatchDiffSummary(diff)).toContain("−b");
  });

  it("patchDiffFromPayload 含 supersede", () => {
    const d = patchDiffFromPayload({
      add: [{ id: "x" }],
      rewrite: ["y"],
      remove: ["z"],
      supersede: ["old"],
    });
    expect(d).toEqual({ add: ["x"], rewrite: ["y"], remove: ["z"], supersede: ["old"] });
    expect(formatPatchDiffSummary(d)).toContain("†old");
  });
});
