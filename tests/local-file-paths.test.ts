import { describe, expect, it, vi } from "vitest";
import { pathsFromFileList } from "../src/shared/local-file-paths";

function fakeFile(name: string, legacyPath?: string): File {
  const f = new File(["x"], name, { type: "application/pdf" });
  if (legacyPath !== undefined) {
    Object.defineProperty(f, "path", { value: legacyPath, configurable: true });
  }
  return f;
}

describe("pathsFromFileList", () => {
  it("uses getPathForFile when provided (Electron ≥32)", () => {
    const getPath = vi.fn((file: File) => `/tmp/${file.name}`);
    const files = [fakeFile("a.pdf"), fakeFile("b.md")];
    expect(pathsFromFileList(files, getPath)).toEqual(["/tmp/a.pdf", "/tmp/b.md"]);
    expect(getPath).toHaveBeenCalledTimes(2);
  });

  it("falls back to legacy File.path when getPath missing or empty", () => {
    expect(pathsFromFileList([fakeFile("a.pdf", "/legacy/a.pdf")])).toEqual(["/legacy/a.pdf"]);
    const getPath = vi.fn(() => "");
    expect(pathsFromFileList([fakeFile("a.pdf", "/legacy/a.pdf")], getPath)).toEqual([
      "/legacy/a.pdf",
    ]);
  });

  it("returns empty when neither path source works", () => {
    expect(pathsFromFileList([fakeFile("a.pdf")])).toEqual([]);
    expect(pathsFromFileList(null)).toEqual([]);
  });
});
