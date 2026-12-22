#!/usr/bin/env node
/**
 * 视觉回归像素比对脚本。
 * 用法：
 *   npm run shots:diff -- [--baseline=shots/baseline] [--current=shots/current] [--diff-dir=shots/diff] [--threshold=0.5] [--tolerance=12]
 *
 * 依赖 devDependencies 已安装的 sharp，无额外第三方包。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

export async function comparePngFiles(baselinePath, currentPath, opts = {}) {
  const tolerance = opts.tolerance ?? 12;
  const diffOutPath = opts.diffOutPath ?? null;

  const [baseImg, curImg] = await Promise.all([
    sharp(baselinePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(currentPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);

  if (baseImg.info.width !== curImg.info.width || baseImg.info.height !== curImg.info.height) {
    return {
      ok: false,
      reason: `size mismatch: ${baseImg.info.width}x${baseImg.info.height} vs ${curImg.info.width}x${curImg.info.height}`,
      diffPixels: -1,
      totalPixels: baseImg.info.width * baseImg.info.height,
      diffPct: 100,
    };
  }

  const { width, height } = baseImg.info;
  const totalPixels = width * height;
  const a = baseImg.data;
  const b = curImg.data;
  const diffBuf = diffOutPath ? Buffer.alloc(a.length) : null;
  let diffPixels = 0;

  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const da = Math.abs(a[i + 3] - b[i + 3]);
    const changed = dr > tolerance || dg > tolerance || db > tolerance || da > tolerance;
    if (changed) {
      diffPixels++;
      if (diffBuf) {
        diffBuf[i] = 255;
        diffBuf[i + 1] = 48;
        diffBuf[i + 2] = 96;
        diffBuf[i + 3] = 255;
      }
    } else if (diffBuf) {
      diffBuf[i] = Math.round(b[i] * 0.25);
      diffBuf[i + 1] = Math.round(b[i + 1] * 0.25);
      diffBuf[i + 2] = Math.round(b[i + 2] * 0.25);
      diffBuf[i + 3] = 255;
    }
  }

  const diffPct = totalPixels > 0 ? (diffPixels / totalPixels) * 100 : 0;
  const threshold = opts.threshold ?? 0.5;
  const ok = diffPct <= threshold;

  if (!ok && diffBuf && diffOutPath) {
    fs.mkdirSync(path.dirname(diffOutPath), { recursive: true });
    await sharp(diffBuf, { raw: { width, height, channels: 4 } }).png().toFile(diffOutPath);
  }

  return { ok, diffPixels, totalPixels, diffPct };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const argv = process.argv.slice(2);
  const arg = (k, def) => argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? def;
  const baselineDir = path.resolve(root, arg("baseline", "shots/baseline"));
  const currentDir = path.resolve(root, arg("current", "shots/current"));
  const diffDir = path.resolve(root, arg("diff-dir", "shots/diff"));
  const threshold = Number(arg("threshold", "0.5"));
  const tolerance = Number(arg("tolerance", "12"));

  if (!fs.existsSync(baselineDir)) {
    console.error(`shots:diff: baseline dir not found: ${baselineDir} (run npm run shots:baseline first)`);
    process.exit(2);
  }
  if (!fs.existsSync(currentDir)) {
    console.error(`shots:diff: current dir not found: ${currentDir}`);
    process.exit(2);
  }

  const baseFiles = fs.readdirSync(baselineDir).filter((f) => f.endsWith(".png")).sort();
  if (baseFiles.length === 0) {
    console.error(`shots:diff: no .png files in ${baselineDir}`);
    process.exit(2);
  }

  let failed = 0;
  for (const name of baseFiles) {
    const bp = path.join(baselineDir, name);
    const cp = path.join(currentDir, name);
    if (!fs.existsSync(cp)) {
      console.error(`FAIL  ${name}: missing in ${currentDir}`);
      failed++;
      continue;
    }
    const res = await comparePngFiles(bp, cp, {
      threshold,
      tolerance,
      diffOutPath: path.join(diffDir, name),
    });
    const tag = res.ok ? "PASS" : "FAIL";
    const extra = res.reason ? ` (${res.reason})` : ` (${res.diffPct.toFixed(3)}%, ${res.diffPixels}/${res.totalPixels} px)`;
    console.log(`${tag}  ${name}${extra}`);
    if (!res.ok) failed++;
  }

  if (failed > 0) {
    console.error(`shots:diff: ${failed}/${baseFiles.length} scenarios exceeded threshold ${threshold}% (diffs in ${diffDir})`);
    process.exit(1);
  }
  console.log(`shots:diff: OK (${baseFiles.length} scenarios <= ${threshold}%)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
