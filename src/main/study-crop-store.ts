/**
 * 研读图表/公式原图裁切的落盘（userData/study-crops/<doc 指纹>/<id>.png）。
 * 仅在用户点击「解释」时由渲染进程裁出并交给主进程保存，再把本地路径给助读会话；
 * 渲染进程给的是不可信输入：校验 id 形状、data URL 前缀、PNG 魔数与体积上限。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const STUDY_CROP_MAX_BYTES = 8 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type StudyCropResult = { ok: true; path: string } | { ok: false; error: string };

export function saveStudyCrop(
  baseDir: string,
  args: { docKey?: unknown; id?: unknown; dataUrl?: unknown },
): StudyCropResult {
  if (typeof args?.docKey !== "string" || !args.docKey || args.docKey.length > 2000) {
    return { ok: false, error: "无效的文档标识" };
  }
  if (typeof args.id !== "string" || !ID_RE.test(args.id)) return { ok: false, error: "无效的区域 id" };
  const prefix = "data:image/png;base64,";
  if (typeof args.dataUrl !== "string" || !args.dataUrl.startsWith(prefix)) {
    return { ok: false, error: "无效的图片数据" };
  }
  // 先按 base64 长度粗判，避免为超大输入分配内存
  if (args.dataUrl.length - prefix.length > Math.ceil((STUDY_CROP_MAX_BYTES * 4) / 3) + 8) {
    return { ok: false, error: "图片过大" };
  }
  const buf = Buffer.from(args.dataUrl.slice(prefix.length), "base64");
  if (buf.length < 16 || buf.length > STUDY_CROP_MAX_BYTES) return { ok: false, error: "图片大小不合法" };
  if (!PNG_MAGIC.every((b, i) => buf[i] === b)) return { ok: false, error: "不是有效的 PNG" };
  const dir = path.join(baseDir, crypto.createHash("sha1").update(args.docKey).digest("hex").slice(0, 16));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${args.id}.png`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
  return { ok: true, path: file };
}
