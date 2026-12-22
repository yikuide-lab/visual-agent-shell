/**
 * 扫描件 PDF OCR 流水线：低文本页检测 + pdftoppm/tesseract CLI（或可注入引擎）识别。
 * 无系统 OCR 工具时安全降级并返回可操作提示，不引入 Electron 原生 ABI 依赖。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type OcrPageResult = {
  page: number;
  text: string;
  engine: "tesseract-cli" | "custom";
};

export type OcrPdfResult =
  | { ok: true; pages: OcrPageResult[]; engine: "tesseract-cli" | "custom" }
  | { ok: false; reason: string };

export type OcrPdfOptions = {
  /** 要执行 OCR 的 1-based 页码列表；为空时默认 1..totalPages */
  pages: number[];
  /** tesseract 语言包，默认自动探测 chi_sim+eng 或 eng */
  lang?: string;
  /** 栅格化 DPI，默认 200 */
  dpi?: number;
  /** 进度回调 */
  onProgress?: (p: { page: number; pages: number }) => void;
  /** 可注入自定义单页 OCR（便于单测或接入多模态模型） */
  ocrPage?: (filePath: string, page: number) => Promise<string>;
};

/**
 * 识别低文本页（可能是扫描页）：统计每页去除空白后的字符数，低于 minChars 则列入待 OCR。
 */
export function detectLowTextPages(
  totalPages: number,
  pageTextMap: ReadonlyMap<number, string>,
  minCharsPerPage = 30,
): number[] {
  const low: number[] = [];
  for (let p = 1; p <= totalPages; p += 1) {
    const raw = pageTextMap.get(p) ?? "";
    const nonWs = raw.replace(/\s+/g, "").length;
    if (nonWs < minCharsPerPage) low.push(p);
  }
  return low;
}

/** 检测 tesseract 是否可用并挑选最优语言包。 */
export function probeTesseractCli(preferredLang?: string): { available: boolean; lang: string } {
  try {
    const out = execFileSync("tesseract", ["--list-langs"], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5_000,
      encoding: "utf8",
    });
    const langs = new Set(
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("List of")),
    );
    if (preferredLang) return { available: true, lang: preferredLang };
    if (langs.has("chi_sim") && langs.has("eng")) return { available: true, lang: "chi_sim+eng" };
    if (langs.has("chi_sim")) return { available: true, lang: "chi_sim" };
    if (langs.has("eng")) return { available: true, lang: "eng" };
    const first = [...langs][0] ?? "eng";
    return { available: true, lang: first };
  } catch {
    return { available: false, lang: preferredLang || "eng" };
  }
}

function hasPdftoppm(): boolean {
  try {
    execFileSync("pdftoppm", ["-v"], { stdio: "pipe", timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

/** 对指定 PDF 页执行 OCR，返回按页排序的识别文本。 */
export async function ocrScannedPdfPages(
  filePath: string,
  opts: OcrPdfOptions,
): Promise<OcrPdfResult> {
  const targetPages = [...new Set(opts.pages.filter((p) => Number.isInteger(p) && p >= 1))].sort(
    (a, b) => a - b,
  );
  if (targetPages.length === 0) {
    return { ok: true, pages: [], engine: opts.ocrPage ? "custom" : "tesseract-cli" };
  }

  if (opts.ocrPage) {
    const results: OcrPageResult[] = [];
    for (let i = 0; i < targetPages.length; i += 1) {
      const p = targetPages[i]!;
      opts.onProgress?.({ page: i + 1, pages: targetPages.length });
      const text = (await opts.ocrPage(filePath, p)).trim();
      if (text) results.push({ page: p, text, engine: "custom" });
    }
    return { ok: true, pages: results, engine: "custom" };
  }

  const probe = probeTesseractCli(opts.lang);
  if (!probe.available || !hasPdftoppm()) {
    return {
      ok: false,
      reason: "未检测到 OCR 引擎（请安装 tesseract 与 pdftoppm 以识别扫描件 PDF）",
    };
  }

  const dpi = Math.max(100, Math.min(300, opts.dpi ?? 200));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-ocr-"));
  try {
    const results: OcrPageResult[] = [];
    for (let i = 0; i < targetPages.length; i += 1) {
      const p = targetPages[i]!;
      opts.onProgress?.({ page: i + 1, pages: targetPages.length });
      const prefix = path.join(tmpDir, `p${p}`);
      await execFileAsync(
        "pdftoppm",
        ["-png", "-r", String(dpi), "-f", String(p), "-l", String(p), filePath, prefix],
        { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 },
      );
      const pngName = fs
        .readdirSync(tmpDir)
        .find((f) => (f.startsWith(`p${p}-`) || f === `p${p}.png`) && f.endsWith(".png"));
      if (!pngName) continue;
      const pngPath = path.join(tmpDir, pngName);
      try {
        const { stdout } = await execFileAsync("tesseract", [pngPath, "stdout", "-l", probe.lang], {
          timeout: 30_000,
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
        const text = String(stdout ?? "").trim();
        if (text) results.push({ page: p, text, engine: "tesseract-cli" });
      } finally {
        try {
          fs.rmSync(pngPath, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
    return { ok: true, pages: results, engine: "tesseract-cli" };
  } catch (err) {
    return {
      ok: false,
      reason: `扫描件 OCR 执行失败: ${String((err as Error)?.message ?? err)}`,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 将 OCR 结果按页合并进已有块列表，返回合并后的 Markdown 文本。 */
export function mergeOcrIntoPageTexts(
  totalPages: number,
  existingByPage: ReadonlyMap<number, string>,
  ocrPages: readonly OcrPageResult[],
): string {
  const ocrMap = new Map<number, string>();
  for (const r of ocrPages) {
    if (r.text.trim()) ocrMap.set(r.page, r.text.trim());
  }
  const parts: string[] = [];
  for (let p = 1; p <= totalPages; p += 1) {
    const base = existingByPage.get(p)?.trim() ?? "";
    const ocr = ocrMap.get(p) ?? "";
    const baseNonWs = base.replace(/\s+/g, "").length;
    const ocrNonWs = ocr.replace(/\s+/g, "").length;
    if (ocr && ocrNonWs > baseNonWs) {
      parts.push(`<!-- page ${p} (OCR) -->\n\n${ocr}`);
    } else if (base) {
      parts.push(`<!-- page ${p} -->\n\n${base}`);
    } else if (ocr) {
      parts.push(`<!-- page ${p} (OCR) -->\n\n${ocr}`);
    }
  }
  return parts.join("\n\n").trim();
}
