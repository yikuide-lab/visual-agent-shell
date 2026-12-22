#!/usr/bin/env node
/**
 * 补丁式魔改 pdfjs-dist CanvasGraphics：支持对象级暗黑/护眼主题（pageColors.mapColor）。
 *
 * 相比 CSS filter: invert()，对象级重映射只变换文字/矢量填色/描边与页面背景，
 * 不反转位图照片与 luminosity mask，且可幂等重复执行。
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MARKER_V1 = "/* VAS_OBJECT_DARK_THEME_PATCH */";
const MARKER_V2 = "/* VAS_OBJECT_DARK_THEME_PATCH_V2 */";

export function applyPdfjsDarkThemePatchToSource(source) {
  if (source.includes(MARKER_V2)) {
    return { changed: false, patched: source };
  }

  let out = source;
  const replaceOnce = (target, replacement, label) => {
    const idx = out.indexOf(target);
    if (idx < 0) {
      throw new Error(`pdfjs-dist patch target not found: ${label}`);
    }
    out = out.slice(0, idx) + replacement + out.slice(idx + target.length);
  };

  if (out.includes(MARKER_V1)) {
    // 幂等从 V1 升级到 V2
    replaceOnce(MARKER_V1, MARKER_V2, "upgrade marker v1->v2");
  } else {
    // 1. CanvasGraphics 注入对象级颜色映射辅助方法
    replaceOnce(
      "class CanvasGraphics {\n",
      `class CanvasGraphics {\n  ${MARKER_V2}\n` +
        `  #objectFillColor = null;\n` +
        `  #objectStrokeColor = null;\n` +
        `  #objectColor(color, stroke = false) {\n` +
        `    const mapColor = this.pageColors?.mapColor;\n` +
        `    if (!mapColor || this.smaskStack.length || typeof color !== "string") return color;\n` +
        `    const prev = stroke ? this.#objectStrokeColor : this.#objectFillColor;\n` +
        `    if (prev?.source === color) return prev.target;\n` +
        `    const entry = { source: color, target: mapColor(color) };\n` +
        `    if (stroke) this.#objectStrokeColor = entry;\n` +
        `    else this.#objectFillColor = entry;\n` +
        `    return entry.target;\n` +
        `  }\n` +
        `  #applyObjectColors(fill, stroke) {\n` +
        `    if (!this.pageColors?.mapColor) return;\n` +
        `    if (fill && !this.current.patternFill) {\n` +
        `      this.ctx.fillStyle = this.#objectColor(this.current.fillColor);\n` +
        `    }\n` +
        `    if (stroke && !this.current.patternStroke) {\n` +
        `      this.ctx.strokeStyle = this.#objectColor(this.current.strokeColor, true);\n` +
        `    }\n` +
        `  }\n`,
      "class CanvasGraphics",
    );

    // 2. 页面背景色优先使用 pageColors.background
    replaceOnce(
      'this.ctx.fillStyle = background || "#ffffff";',
      'this.ctx.fillStyle = this.pageColors?.mapColor ? this.pageColors.background : background || "#ffffff";',
      "beginDrawing background",
    );

    // 3. 启用对象级 mapColor 时跳过整页 HCM 滤镜
    replaceOnce(
      "  #drawFilter() {\n    if (this.pageColors) {",
      "  #drawFilter() {\n    if (this.pageColors && !this.pageColors.mapColor) {",
      "#drawFilter guard",
    );

    // 4. 在绘制点重新应用映射后的颜色（stroke / fill / showText / paintSolidColorImageMask）
    replaceOnce(
      "  stroke(consumePath = true) {\n",
      "  stroke(consumePath = true) {\n    this.#applyObjectColors(false, true);\n",
      "stroke",
    );
    replaceOnce(
      "  fill(consumePath = true) {\n",
      "  fill(consumePath = true) {\n    this.#applyObjectColors(true, false);\n",
      "fill",
    );
    replaceOnce(
      "  showText(glyphs) {\n",
      "  showText(glyphs) {\n    this.#applyObjectColors(true, true);\n",
      "showText",
    );
    replaceOnce(
      "  paintSolidColorImageMask() {\n",
      "  paintSolidColorImageMask() {\n    this.#applyObjectColors(true, false);\n",
      "paintSolidColorImageMask",
    );
  }

  // 5. V2：Type3 位图字形与 stencil mask（_createMaskCanvas / paintImageMaskXObject / paintImageMaskXObjectGroup）
  const maskCanvasTarget =
    "    } = img;\n    const fillColor = this.current.fillColor;\n    const isPatternFill = this.current.patternFill;";
  if (out.includes(maskCanvasTarget)) {
    replaceOnce(
      maskCanvasTarget,
      "    } = img;\n    const isPatternFill = this.current.patternFill;\n    const fillColor = isPatternFill ? this.current.fillColor : this.#objectColor(this.current.fillColor);",
      "_createMaskCanvas fillColor",
    );
  }

  const compiledGlyphTarget =
    "      if (glyph.compiled) {\n        glyph.compiled(ctx);\n        return;\n      }";
  if (out.includes(compiledGlyphTarget)) {
    replaceOnce(
      compiledGlyphTarget,
      "      if (glyph.compiled) {\n        this.#applyObjectColors(true, false);\n        glyph.compiled(ctx);\n        return;\n      }",
      "paintImageMaskXObject compiled Type3 glyph",
    );
  }

  const maskGroupTarget =
    "    const ctx = this.ctx;\n    const fillColor = this.current.fillColor;\n    const isPatternFill = this.current.patternFill;\n    for (const image of images) {";
  if (out.includes(maskGroupTarget)) {
    replaceOnce(
      maskGroupTarget,
      "    const ctx = this.ctx;\n    const isPatternFill = this.current.patternFill;\n    const fillColor = isPatternFill ? this.current.fillColor : this.#objectColor(this.current.fillColor);\n    for (const image of images) {",
      "paintImageMaskXObjectGroup fillColor",
    );
  }

  return { changed: true, patched: out };
}

export function patchInstalledPdfjs() {
  const require = createRequire(import.meta.url);
  const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const targets = [
    path.join(pdfjsRoot, "build", "pdf.mjs"),
    path.join(pdfjsRoot, "legacy", "build", "pdf.mjs"),
  ];
  const results = [];
  for (const file of targets) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, "utf8");
    const res = applyPdfjsDarkThemePatchToSource(raw);
    if (res.changed) {
      fs.writeFileSync(file, res.patched, "utf8");
    }
    results.push({ file, changed: res.changed });
  }
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const res = patchInstalledPdfjs();
  for (const r of res) {
    console.log(`[pdfjs-dark-theme] ${r.changed ? "patched" : "already patched"}: ${r.file}`);
  }
}
