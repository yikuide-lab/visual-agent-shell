// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readGitInfo } from "../src/main/project-info";

/** 项目卡 git 信息：纯 fs 解析（分支/detached/无仓库/gitdir 边界）。 */

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vca-gitinfo-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeRepo(dir: string, head: string): void {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), head);
}

describe("readGitInfo", () => {
  it("普通仓库：ref: refs/heads/x → 分支名 + 仓库根（子目录向上查找）", () => {
    const repo = path.join(root, "repo");
    writeRepo(repo, "ref: refs/heads/feat/topbar\n");
    fs.mkdirSync(path.join(repo, "sub"));
    expect(readGitInfo(path.join(repo, "sub"))).toEqual({
      ok: true,
      branch: "feat/topbar",
      root: repo,
    });
  });

  it("detached HEAD：40 位 sha → 短 sha", () => {
    const repo = path.join(root, "det");
    const sha = "0123456789abcdef0123456789abcdef01234567";
    writeRepo(repo, sha + "\n");
    expect(readGitInfo(repo)).toEqual({ ok: true, branch: sha.slice(0, 7), root: repo });
  });

  it("非 git 目录：ok=true、无分支", () => {
    const dir = path.join(root, "plain");
    fs.mkdirSync(dir);
    expect(readGitInfo(dir)).toEqual({ ok: true });
  });

  it(".git 文件（合法 worktree 形态，指向祖先 .git 下）→ 解析其 HEAD", () => {
    const main = path.join(root, "main");
    writeRepo(main, "ref: refs/heads/main\n");
    const wtGit = path.join(main, ".git", "worktrees", "wt");
    fs.mkdirSync(wtGit, { recursive: true });
    fs.writeFileSync(path.join(wtGit, "HEAD"), "ref: refs/heads/wt-branch\n");
    const wt = path.join(root, "main-wt"); // 与 main 同级 → 祖先为 root
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${wtGit}\n`);
    // wt 的祖先链不含 main/.git，但含 root/.git？root 无 .git → 拒绝 → 等同非仓库
    const r = readGitInfo(wt);
    // main-wt 放到 main 之下则是合法形态
    const wtInside = path.join(main, "inside-wt");
    fs.mkdirSync(wtInside);
    fs.writeFileSync(path.join(wtInside, ".git"), `gitdir: ${wtGit}\n`);
    const r2 = readGitInfo(wtInside);
    expect(r).toEqual({ ok: true }); // 边界外 gitdir 被拒
    expect(r2).toEqual({ ok: true, branch: "wt-branch", root: wtInside });
  });

  it(".git 文件指向任意越界路径 → 拒绝解析（防任意路径读取）", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "HEAD"), "ref: refs/heads/evil\n");
    const dir = path.join(root, "victim");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${outside}\n`);
    expect(readGitInfo(dir)).toEqual({ ok: true, branch: undefined });
  });

  it("非法入参：非绝对路径 / 不存在 / 非目录", () => {
    expect(readGitInfo("relative/path").ok).toBe(false);
    expect(readGitInfo(path.join(root, "nope")).ok).toBe(false);
    const f = path.join(root, "file.txt");
    fs.writeFileSync(f, "x");
    expect(readGitInfo(f).ok).toBe(false);
  });
});
