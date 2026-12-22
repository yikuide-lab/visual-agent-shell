// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  isMagpieGatewayBaseUrl,
  isMagpieHello,
  magpieEndpoints,
  MAGPIE_DEFAULT_PORT,
  MAGPIE_VAS_API_KEY,
  parseMagpieSettingsPort,
} from "../src/shared/magpie-gateway";
import {
  entryFromTemplate,
  findProviderTemplate,
  isMagpieProviderTemplateId,
} from "../src/shared/providers";
import { probeMagpieGateway, readMagpiePortFromDisk } from "../src/main/magpie-probe";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("magpie gateway helpers", () => {
  it("builds openai + anthropic endpoints", () => {
    const ep = magpieEndpoints();
    expect(ep.port).toBe(MAGPIE_DEFAULT_PORT);
    expect(ep.openaiBaseURL).toBe("http://127.0.0.1:3425/v1");
    expect(ep.anthropicBaseURL).toBe("http://127.0.0.1:3425");
  });

  it("detects hello payload and settings port", () => {
    expect(isMagpieHello({ name: "magpie", version: "0.1.0" })).toBe(true);
    expect(isMagpieHello({ name: "other" })).toBe(false);
    expect(parseMagpieSettingsPort({ port: 4000 })).toBe(4000);
    expect(parseMagpieSettingsPort({ port: "3425" })).toBe(3425);
    expect(parseMagpieSettingsPort({})).toBeUndefined();
  });

  it("recognizes default gateway URLs", () => {
    expect(isMagpieGatewayBaseUrl("http://127.0.0.1:3425")).toBe(true);
    expect(isMagpieGatewayBaseUrl("http://127.0.0.1:3425/v1")).toBe(true);
    expect(isMagpieGatewayBaseUrl("https://api.openai.com/v1")).toBe(false);
  });
});

describe("magpie provider templates", () => {
  it("ships anthropic + openai templates with default key", () => {
    const a = findProviderTemplate("magpie-anthropic");
    const o = findProviderTemplate("magpie-openai");
    expect(a?.kind).toBe("anthropic");
    expect(o?.kind).toBe("openai-compatible");
    expect(a?.defaultApiKey).toBe(MAGPIE_VAS_API_KEY);
    expect(isMagpieProviderTemplateId("magpie-openai")).toBe(true);
    const entry = entryFromTemplate(a!);
    expect(entry.options.apiKey).toBe(MAGPIE_VAS_API_KEY);
    expect(entry.options.baseURL).toBe("http://127.0.0.1:3425");
    const overridden = entryFromTemplate(o!, {
      baseURL: "http://127.0.0.1:4000/v1",
      apiKey: "magpie-custom",
    });
    expect(overridden.options.baseURL).toBe("http://127.0.0.1:4000/v1");
    expect(overridden.options.apiKey).toBe("magpie-custom");
  });
});

describe("magpie probe", () => {
  it("reads port from settings.json under home", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vas-magpie-"));
    const dir = path.join(home, ".config", "magpie");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ port: 4010 }), "utf8");
    const { port, settingsPath } = readMagpiePortFromDisk(home);
    expect(port).toBe(4010);
    expect(settingsPath).toContain("settings.json");
  });

  it("reports ok when /api/hello returns magpie", async () => {
    const result = await probeMagpieGateway({
      port: 3425,
      fetchImpl: async () =>
        new Response(JSON.stringify({ name: "magpie", version: "9.9.9" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }) as unknown as Response,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("9.9.9");
      expect(result.suggestedApiKey).toBe(MAGPIE_VAS_API_KEY);
      expect(result.endpoints.openaiBaseURL).toContain("/v1");
    }
  });

  it("fails closed when hello is wrong", async () => {
    const result = await probeMagpieGateway({
      port: 3425,
      fetchImpl: async () =>
        new Response(JSON.stringify({ name: "ollama" }), { status: 200 }) as unknown as Response,
    });
    expect(result.ok).toBe(false);
  });
});
