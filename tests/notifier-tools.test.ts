import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildNotifierPayload,
  notifierResourceDescriptors,
  notifierToolGrantUris,
  testNotifier,
} from "../src/main/notifier-tools";
import {
  redactSettingsForRenderer,
  restoreMaskedNotifierSecrets,
  sanitizeNotifiers,
} from "../src/main/settings";
import { normalizeSkillAllow } from "../src/main/workflow-ephemeral-task";
import { createReportInprocTools, REPORT_TOOL_URI } from "../src/main/report-tool";
import type { NotifierEntry, Settings } from "../src/shared/settings";

function settingsWith(entries: NotifierEntry[]): Settings {
  return { notifiers: { entries } } as unknown as Settings;
}

const entry = (over: Partial<NotifierEntry> = {}): NotifierEntry => ({
  id: "ops-im",
  kind: "im",
  label: "Ops",
  enabled: true,
  url: "https://hooks.example.com/ops",
  ...over,
});

describe("notifier tools", () => {
  it("exposes one resource per configured kind and grants only those", () => {
    const settings = settingsWith([
      entry(),
      entry({ id: "mail", kind: "email", to: "ops@example.com", url: "https://hooks.example.com/mail" }),
    ]);
    const uris = notifierResourceDescriptors(settings).map((d) => d.uri).sort();
    expect(uris).toEqual(["tool://local/notify.email", "tool://local/notify.im"]);
    expect(notifierToolGrantUris(settings).sort()).toEqual(uris);
    expect(notifierResourceDescriptors(settingsWith([entry({ enabled: false })]))).toEqual([]);
  });

  it("shapes payloads for generic / slack / feishu / dingtalk", () => {
    expect(buildNotifierPayload(entry(), { text: "hello" })).toEqual({ text: "hello" });
    expect(buildNotifierPayload(entry({ provider: "slack" }), { text: "hi", subject: "S" })).toEqual({
      text: "*S*\nhi",
    });
    expect(buildNotifierPayload(entry({ provider: "feishu" }), { text: "hi" })).toEqual({
      msg_type: "text",
      content: { text: "hi" },
    });
    expect(buildNotifierPayload(entry({ provider: "dingtalk" }), { text: "hi" })).toEqual({
      msgtype: "text",
      text: { content: "hi" },
    });
  });

  it("strips CRLF from email headers and requires a recipient", () => {
    const email = entry({ kind: "email", provider: "generic", to: "a@b.c" });
    expect(buildNotifierPayload(email, { subject: "x\r\nBcc: evil", text: "t" })).toMatchObject({
      to: "a@b.c",
      subject: "x Bcc: evil",
    });
    expect(() => buildNotifierPayload(entry({ kind: "email" }), { text: "t" })).toThrow(/收件人/);
  });

  it("sanitizes URLs (https or loopback http only) and header keys", () => {
    const clean = sanitizeNotifiers({
      entries: [
        {
          id: "ok",
          kind: "im",
          label: "ok",
          enabled: true,
          url: "https://hooks.example.com/x",
          headers: { Authorization: "Bearer x", Host: "evil", "bad key": "v" },
        },
        { id: "plain-http", kind: "im", url: "http://example.com/x", enabled: true },
        { id: "loopback", kind: "im", url: "http://127.0.0.1:9000/hook", enabled: true },
        { id: "creds", kind: "im", url: "https://u:p@example.com/x", enabled: true },
      ],
    });
    const ids = clean.entries.map((e) => e.id);
    expect(ids).toContain("ok");
    expect(ids).toContain("loopback");
    expect(ids).not.toContain("plain-http");
    expect(ids).not.toContain("creds");
    expect(clean.entries.find((e) => e.id === "ok")?.headers).toEqual({ Authorization: "Bearer x" });
  });

  it("redacts sensitive notifier headers for the renderer and restores on write", () => {
    const settings = settingsWith([
      entry({ headers: { Authorization: "Bearer secret", "X-Trace": "abc" } }),
    ]);
    const redacted = redactSettingsForRenderer(settings);
    const headers = redacted.notifiers?.entries[0]?.headers ?? {};
    expect(headers.Authorization).not.toBe("Bearer secret");
    expect(headers["X-Trace"]).toBe("abc");
    const restored = restoreMaskedNotifierSecrets(redacted.notifiers, settings.notifiers);
    expect(restored?.entries[0]?.headers?.Authorization).toBe("Bearer secret");
  });

  it("testNotifier reports missing/disabled entries without network", async () => {
    expect((await testNotifier(settingsWith([]), "nope")).ok).toBe(false);
    expect((await testNotifier(settingsWith([entry({ enabled: false })]), "ops-im")).ok).toBe(false);
  });
});

describe("skill allow normalization", () => {
  it("resolves relative paths and collapses SKILL.md to its directory", () => {
    expect(normalizeSkillAllow([" .agents/skills/review ", "/abs/other/SKILL.md"], "/repo")).toEqual([
      path.resolve("/repo", ".agents/skills/review"),
      "/abs/other",
    ]);
    expect(normalizeSkillAllow([], "/repo")).toBeUndefined();
    expect(normalizeSkillAllow(undefined, "/repo")).toBeUndefined();
  });
});

describe("report tool", () => {
  it("renders HTML inside the project cwd and rejects escapes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-report-"));
    try {
      const tools = createReportInprocTools({
        appRoot: process.cwd(),
        isPackaged: false,
        resourcesPath: path.join(process.cwd(), "resources"),
        cwd: () => dir,
      });
      const render = tools["report.render"]!;
      const out = (await render({
        title: "Test",
        // 60KB 正文：验证不再走环境变量（Windows 环境块约 32KB）
        markdown: `## Hello\n\n${"x".repeat(60_000)}`,
        dest: "out/report.html",
      })) as { relative: string; bytes: number };
      expect(out.relative).toBe(path.join("out", "report.html"));
      const html = fs.readFileSync(path.join(dir, "out", "report.html"), "utf8");
      expect(html.toLowerCase()).toContain("<!doctype html");
      expect(html).toContain("Hello");
      expect(out.bytes).toBeGreaterThan(60_000);
      expect(fs.existsSync(path.join(dir, ".vca", "tmp"))).toBe(true);
      // 临时目录应已清理
      expect(fs.readdirSync(path.join(dir, ".vca", "tmp"))).toEqual([]);

      await expect(render({ markdown: "x", dest: "../escape.html" })).rejects.toThrow();
      expect(REPORT_TOOL_URI).toBe("tool://local/report.render");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
