import { beforeEach, describe, expect, it } from "vitest";
import { configureStudyKv, resetStudyKvForTests } from "../src/shared/study-kv";
import {
  buildStudyDiagBundle,
  createStudyDiagLog,
  isStudyDiagEvent,
  sanitizeDiagDetail,
  STUDY_DIAG_MAX_EVENTS,
  STUDY_DIAG_SCHEMA,
} from "../src/shared/study-diagnostics";

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});

describe("白名单：结构上无法携带内容 / 路径 / 密钥", () => {
  it("事件名固定；未知事件被忽略", () => {
    expect(isStudyDiagEvent("pdf.render.failed")).toBe(true);
    expect(isStudyDiagEvent("pdf.render.failed2")).toBe(false);
    expect(isStudyDiagEvent("__proto__")).toBe(false);
    const log = createStudyDiagLog({ persist: false });
    log.record("not.an.event" as never, { reason: "other" });
    expect(log.snapshot()).toEqual([]);
  });

  it("字段与取值必须在枚举内；路径 / 文本 / 密钥一律丢弃", () => {
    expect(
      sanitizeDiagDetail("pdf.render.failed", {
        layer: "canvas",
        path: "main",
        theme: "dark",
        file: "/home/me/secret.pdf",
        message: "Invalid page: 论文正文片段",
        apiKey: "sk-live-123",
      }),
    ).toEqual({ layer: "canvas", path: "main", theme: "dark" });
    expect(sanitizeDiagDetail("pdf.render.failed", { layer: "/etc/passwd", path: "C:\\x\\y.pdf" })).toBeUndefined();
    expect(sanitizeDiagDetail("pdf.open.failed", { reason: "Error: /home/me/a.pdf" })).toBeUndefined();
    expect(sanitizeDiagDetail("pdf.open.failed", null)).toBeUndefined();
    expect(sanitizeDiagDetail("pdf.open.failed", { reason: 42 })).toBeUndefined();
  });

  it("所有允许取值都只含安全字符（不可能是路径/句子）", () => {
    for (const fields of Object.values(STUDY_DIAG_SCHEMA)) {
      for (const values of Object.values(fields as Record<string, readonly string[]>)) {
        for (const v of values) expect(v).toMatch(/^[a-zA-Z_]{1,24}$/);
      }
    }
  });
});

describe("recordOnce：同一阅读实例同一事件最多一次", () => {
  it("同实例去重，不同实例各记一次", () => {
    const log = createStudyDiagLog({ persist: false });
    expect(log.recordOnce("doc-a#1", "pdf.render.failed", { layer: "canvas", path: "main" })).toBe(true);
    expect(log.recordOnce("doc-a#1", "pdf.render.failed", { layer: "textLayer" })).toBe(false);
    expect(log.recordOnce("doc-a#2", "pdf.render.failed", { layer: "canvas" })).toBe(true);
    expect(log.recordOnce("doc-a#1", "study.export.failed", { reason: "io" })).toBe(true);
    expect(log.snapshot().map((e) => e.event)).toEqual([
      "pdf.render.failed",
      "pdf.render.failed",
      "study.export.failed",
    ]);
    expect(log.snapshot()[0]!.detail).toEqual({ layer: "canvas", path: "main" });
  });
});

describe("环形缓冲与持久化", () => {
  it("超过上限丢弃最旧", () => {
    let t = 0;
    const log = createStudyDiagLog({ persist: false, now: () => ++t });
    for (let i = 0; i < STUDY_DIAG_MAX_EVENTS + 25; i += 1) log.record("study.kv.error", { op: "write" });
    const snap = log.snapshot();
    expect(snap).toHaveLength(STUDY_DIAG_MAX_EVENTS);
    expect(snap[0]!.at).toBe(26);
  });

  it("持久化后重启可读回；脏数据被清洗", () => {
    const a = createStudyDiagLog({ now: () => 1000 });
    a.record("pdf.open.failed", { reason: "invalid", path: "/secret.pdf" });
    const b = createStudyDiagLog();
    expect(b.snapshot()).toEqual([{ event: "pdf.open.failed", at: 1000, detail: { reason: "invalid" } }]);

    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-diag.v1",
      JSON.stringify([
        { event: "pdf.open.failed", at: 5, detail: { reason: "/etc/passwd" } },
        { event: "evil", at: 6 },
        { event: "study.kv.error", at: "x" },
        "junk",
      ]),
    );
    resetStudyKvForTests();
    expect(createStudyDiagLog().snapshot()).toEqual([{ event: "pdf.open.failed", at: 5 }]);
  });

  it("clear 清空并持久化", () => {
    const a = createStudyDiagLog();
    a.record("study.kv.error", { op: "read" });
    a.clear();
    expect(createStudyDiagLog().snapshot()).toEqual([]);
  });
});

describe("脱敏诊断包", () => {
  it("计数 + 事件 + 环境；版本/平台被清洗", () => {
    const log = createStudyDiagLog({ persist: false, now: () => Date.UTC(2026, 11, 7) });
    log.record("pdf.render.failed", { layer: "canvas", path: "main", theme: "light" });
    log.record("pdf.render.failed", { layer: "textLayer" });
    log.record("study.export.failed", { reason: "encrypted" });
    const text = buildStudyDiagBundle(log.snapshot(), { appVersion: "0.1.0", platform: "linux" }, Date.UTC(2026, 11, 8));
    const b = JSON.parse(text);
    expect(b).toMatchObject({
      schema: 1,
      kind: "vas-study-diagnostics",
      appVersion: "0.1.0",
      platform: "linux",
      counts: { "pdf.render.failed": 2, "study.export.failed": 1 },
    });
    expect(b.events).toHaveLength(3);
    expect(b.events[0].at).toBe("2026-12-07T00:00:00.000Z");

    const dirty = JSON.parse(buildStudyDiagBundle([], { appVersion: "/home/me/app 1.0", platform: "C:\\Win" }));
    expect(dirty.appVersion).toBe("unknown");
    expect(dirty.platform).toBe("other");
  });

  it("整个诊断包不含路径分隔符之外的敏感形态（无 / \\ sk- 之类）", () => {
    const log = createStudyDiagLog({ persist: false });
    log.record("pdf.render.failed", { layer: "canvas", file: "/Users/me/论文.pdf", token: "sk-abc" });
    log.record("pdf.open.failed", { reason: "password_required" });
    const text = buildStudyDiagBundle(log.snapshot(), { appVersion: "1.2.3", platform: "darwin" });
    const events = JSON.stringify(JSON.parse(text).events);
    expect(events).not.toMatch(/[\\/]|sk-|论文|Users/);
  });
});

import { classifyPdfOpenError, classifyStudyExportError } from "../src/shared/study-diagnostics";

describe("错误分类只产出枚举", () => {
  it("classifyPdfOpenError", () => {
    expect(classifyPdfOpenError({ name: "PasswordException", code: 1, message: "No password given" })).toBe(
      "password_required",
    );
    expect(classifyPdfOpenError({ name: "PasswordException", code: 2 })).toBe("password_wrong");
    expect(classifyPdfOpenError({ name: "InvalidPDFException", message: "Invalid PDF structure: /home/x.pdf" })).toBe("invalid");
    expect(classifyPdfOpenError(new Error("PDF 过大"))).toBe("too_large");
    expect(classifyPdfOpenError(new Error("boom /secret/path.pdf"))).toBe("other");
    expect(classifyPdfOpenError(null)).toBe("other");
  });
  it("classifyStudyExportError", () => {
    expect(classifyStudyExportError("该 PDF 已加密，暂不支持导出批注")).toBe("encrypted");
    expect(classifyStudyExportError("PDF 过大，无法导出批注")).toBe("too_large");
    expect(classifyStudyExportError("所有批注均无法定位，未导出")).toBe("no_annotations");
    expect(classifyStudyExportError("无法解析 PDF")).toBe("invalid");
    expect(classifyStudyExportError("EACCES: permission denied, open '/x'")).toBe("io");
    expect(classifyStudyExportError(undefined)).toBe("other");
  });
  it("分类结果一定在 schema 枚举内", () => {
    const openOk = STUDY_DIAG_SCHEMA["pdf.open.failed"].reason as readonly string[];
    const exportOk = STUDY_DIAG_SCHEMA["study.export.failed"].reason as readonly string[];
    for (const e of [null, new Error("x"), { name: "PasswordException", code: 2 }, { name: "FormatError" }]) {
      expect(openOk).toContain(classifyPdfOpenError(e));
    }
    for (const m of ["", "加密", "过大", "没有可导出的批注", "无法解析", "EPERM", "random"]) {
      expect(exportOk).toContain(classifyStudyExportError(m));
    }
  });
  it("重入防护：诊断日志写入失败 → kv onError → 再记诊断，不会无限递归", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => undefined,
    };
    resetStudyKvForTests();
    const log = createStudyDiagLog();
    configureStudyKv({ onError: () => log.record("study.kv.error", { op: "write" }), onConflict: null });
    expect(() => log.record("pdf.open.failed", { reason: "invalid" })).not.toThrow();
    // 原事件 + 重入被丢弃（最多再多一条也不能无限增长）
    expect(log.snapshot().length).toBeLessThanOrEqual(2);
    configureStudyKv({ onError: null, onConflict: null });
  });
});
