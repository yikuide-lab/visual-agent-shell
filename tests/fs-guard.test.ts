import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertInsideCwd, readWithinCwd, writeWithinCwd } from "../src/main/kernels/acp/fs-guard";

let root = "";
let existing = "";
let linkOutside = "";

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vca-guard-"));
  existing = path.join(root, "a.txt");
  fs.writeFileSync(existing, "line1\nline2\nline3");
  // 会话目录之外的敏感文件
  linkOutside = fs.mkdtempSync(path.join(os.tmpdir(), "vca-out-"));
  fs.writeFileSync(path.join(linkOutside, "secret.txt"), "secret");
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(linkOutside, { recursive: true, force: true });
});

describe("assertInsideCwd（安全边界）", () => {
  it("cwd 内相对路径正常归一化", () => {
    expect(assertInsideCwd(root, "a.txt")).toBe(path.join(root, "a.txt"));
    expect(assertInsideCwd(root, "sub/dir/new.txt")).toBe(path.join(root, "sub", "dir", "new.txt"));
  });

  it("拒绝 .. 逃逸", () => {
    expect(() => assertInsideCwd(root, "../x")).toThrow(/会话目录之外/);
    expect(() => assertInsideCwd(root, "sub/../../x")).toThrow(/会话目录之外/);
  });

  it("拒绝绝对路径指向目录之外", () => {
    expect(() => assertInsideCwd(root, path.join(linkOutside, "secret.txt"))).toThrow(/会话目录之外/);
  });

  it("拒绝空路径", () => {
    expect(() => assertInsideCwd(root, "")).toThrow();
    expect(() => assertInsideCwd(root, "   ")).toThrow();
  });

  it("拒绝 symlink 指向目录之外", () => {
    const link = path.join(root, "evil-link");
    fs.symlinkSync(path.join(linkOutside, "secret.txt"), link);
    try {
      expect(() => assertInsideCwd(root, "evil-link")).toThrow(/符号链接/);
    } finally {
      fs.unlinkSync(link);
    }
  });

  it("新建文件时按最近已存在祖先校验", () => {
    // sub 目录已存在 → new.txt 未存在，应放行
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    expect(assertInsideCwd(root, "sub/new.txt")).toBe(path.join(root, "sub", "new.txt"));
  });

  it("根目录不可用时显式拒绝", () => {
    const gone = path.join(root, "gone-dir");
    fs.mkdirSync(gone);
    try {
      // gone-dir 存在于磁盘但作为 root 传入时已被删除 → realpath 失败
      fs.rmSync(gone, { recursive: true });
      expect(() => assertInsideCwd(gone, "a.txt")).toThrow(/会话目录不可用/);
    } finally {
      // 清理由 afterAll 处理
    }
  });
});

describe("readWithinCwd / writeWithinCwd", () => {
  it("读取与行切片", () => {
    expect(readWithinCwd("a.txt", root)).toBe("line1\nline2\nline3");
    expect(readWithinCwd("a.txt", root, 2)).toBe("line2\nline3");
    expect(readWithinCwd("a.txt", root, 1, 2)).toBe("line1\nline2");
  });

  it("拒绝非法的 line/limit（内核参数不可信，fail-closed）", () => {
    expect(() => readWithinCwd("a.txt", root, Number.NaN)).toThrow(/无效的起始行/);
    expect(() => readWithinCwd("a.txt", root, 0)).toThrow(/无效的起始行/);
    expect(() => readWithinCwd("a.txt", root, 1.5)).toThrow(/无效的起始行/);
    expect(() => readWithinCwd("a.txt", root, 1, Number.NaN)).toThrow(/无效的行数限制/);
    expect(() => readWithinCwd("a.txt", root, 1, -1)).toThrow(/无效的行数限制/);
    // 非数值（运行时可能是内核发来的字符串）同样拒绝
    expect(() => readWithinCwd("a.txt", root, "2" as unknown as number)).toThrow(/无效的起始行/);
  });

  it("拒绝读取目录（非常规文件）", () => {
    expect(() => readWithinCwd("sub", root)).toThrow(/非常规文件/);
  });

  it("拒绝读取不存在的文件", () => {
    expect(() => readWithinCwd("nope.txt", root)).toThrow(/不存在/);
  });

  it("越界读写一律拒绝", () => {
    expect(() => readWithinCwd("../secret.txt", root)).toThrow(/会话目录之外/);
    expect(() => writeWithinCwd("../evil.txt", root, "x")).toThrow(/会话目录之外/);
  });

  it("写入创建父目录并落盘", () => {
    writeWithinCwd("deep/dir/ok.txt", root, "hello");
    expect(fs.readFileSync(path.join(root, "deep", "dir", "ok.txt"), "utf8")).toBe("hello");
  });
});
