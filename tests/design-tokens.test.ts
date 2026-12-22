import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { checkTokensSync, emitRustTokens } from "../scripts/sync-design-tokens.mjs";

describe("design-tokens.json single source of truth ", () => {
  it("matches src/renderer/styles/tokens.css with zero drift", () => {
    const errors = checkTokensSync();
    expect(errors).toEqual([]);
  });

  it("emits valid Rust GPUI constants covering all token categories", () => {
    const raw = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../design-tokens.json"), "utf8"));
    const rust = emitRustTokens(raw);
    expect(rust).toContain("pub mod dark {");
    expect(rust).toContain("pub const BG_0: u32 = 0x06080b;");
    expect(rust).toContain("pub const ACCENT: u32 = 0x3ecfc4;");
    expect(rust).toContain("pub mod font_size {");
    expect(rust).toContain("pub const FS_MD: f32 = 13.0;");
    expect(rust).toContain("pub mod spacing {");
    expect(rust).toContain("pub const SP_4: f32 = 16.0;");
    expect(rust).toContain("pub mod radius {");
    expect(rust).toContain("pub const RADIUS: f32 = 8.0;");
    expect(rust).toContain("pub mod duration_ms {");
    expect(rust).toContain("pub const DUR_1: u64 = 120;");
    expect(rust).toContain("pub mod z_index {");
    expect(rust).toContain("pub const Z_MODAL: i32 = 100;");
  });
});
