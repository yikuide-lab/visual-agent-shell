// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { comparePngFiles } from "../scripts/shots-diff.mjs";

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vas-shots-diff-"));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("shots-diff ", () => {
  it("passes on identical PNGs and fails with diff output on altered PNGs", async () => {
    const dir = makeTmpDir();
    const base = path.join(dir, "base.png");
    const same = path.join(dir, "same.png");
    const diff = path.join(dir, "changed.png");
    const outDiff = path.join(dir, "diff.png");

    await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 20, g: 30, b: 40, alpha: 1 } } })
      .png()
      .toFile(base);
    fs.copyFileSync(base, same);

    await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 220, g: 30, b: 40, alpha: 1 } } })
      .png()
      .toFile(diff);

    const r1 = await comparePngFiles(base, same, { threshold: 0.5 });
    expect(r1.ok).toBe(true);
    expect(r1.diffPixels).toBe(0);

    const r2 = await comparePngFiles(base, diff, { threshold: 0.5, diffOutPath: outDiff });
    expect(r2.ok).toBe(false);
    expect(r2.diffPct).toBe(100);
    expect(fs.existsSync(outDiff)).toBe(true);
  });
});
