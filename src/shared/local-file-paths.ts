/**
 * 从 `<input type="file">` 的 FileList 取本机绝对路径。
 * Electron ≥32 渲染进程不再有 File.path，须经 preload 的 webUtils.getPathForFile。
 *
 * 注意：本文件在 tsconfig.node（无 DOM lib）与渲染端共用，故不用 File/FileList 全局名。
 */

/** 渲染端 File / 测试 mock 的最小结构（含 Electron 遗留 path）。 */
export type LocalFileLike = {
  name?: string;
  path?: string;
};

export type GetPathForFile = (file: LocalFileLike) => string;

/** 优先用注入的 getPathForFile；回退遗留 File.path（旧 Electron / 测试 mock）。 */
export function pathsFromFileList(
  files: ArrayLike<LocalFileLike> | LocalFileLike[] | null | undefined,
  getPathForFile?: GetPathForFile | null,
): string[] {
  if (!files || files.length === 0) return [];
  const list = Array.isArray(files) ? files : Array.from(files);
  const out: string[] = [];
  for (const file of list) {
    let p = "";
    if (typeof getPathForFile === "function") {
      try {
        p = String(getPathForFile(file) ?? "").trim();
      } catch {
        p = "";
      }
    }
    if (!p && typeof file.path === "string") {
      p = file.path.trim();
    }
    if (p) out.push(p);
  }
  return out;
}
