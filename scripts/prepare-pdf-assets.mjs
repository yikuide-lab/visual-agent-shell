#!/usr/bin/env node
/**
 * 将 pdfjs-dist 的 cmaps / standard_fonts 静态资源复制到 Vite public 目录，
 * 以便 dev 与打包产物（dist-renderer/pdf-assets/）都能离线加载冷门 CJK/非嵌入字体。
 */
import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { patchInstalledPdfjs } from "./patch-pdfjs-dark-theme.mjs";

const require = createRequire(import.meta.url);
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const outBase = join(rootDir, "src", "renderer", "public", "pdf-assets");

export async function preparePdfAssets(targetBase = outBase) {
  const copied = [];
  for (const dir of ["cmaps", "standard_fonts"]) {
    const src = join(pdfjsRoot, dir);
    const dst = join(targetBase, dir);
    await mkdir(dst, { recursive: true });
    await cp(src, dst, { recursive: true, force: true });
    copied.push({ dir, src, dst });
  }
  return copied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await preparePdfAssets();
  patchInstalledPdfjs();
}
