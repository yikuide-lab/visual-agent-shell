import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * GUI 启动的 Electron 不经过登录 shell，PATH 只有系统默认目录，
 * 探测不到 nvm / ~/.local/bin / ~/.kimi-code 等用户目录里的内核 CLI。
 *
 * 方案：启动后向用户登录环境查询一次 PATH（缓存），与继承的
 * process.env.PATH 合并。安全边界不变：spawn 仍是固定程序名，
 * PATH 只决定查找位置——与用户在终端里运行同一命令等价。
 *
 * - POSIX：向 $SHELL / bash 交互查询（保留 .bashrc 里的 nvm 等）
 * - Windows：读注册表 User + Machine PATH（GUI 进程常拿不到完整用户 PATH）
 */

/** 多段 PATH 合并去重，先出现的目录优先。 */
export function mergePathLists(...lists: (string | undefined | null)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const dir of list.split(path.delimiter)) {
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      out.push(dir);
    }
  }
  return out.join(path.delimiter);
}

/** Windows 可执行后缀（PATHEXT 子集），.exe 优先于 .cmd/.bat。 */
export function windowsPathExts(pathExtEnv?: string): string[] {
  const raw = (pathExtEnv ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";");
  const exts = raw.map((e) => e.trim()).filter(Boolean).map((e) => (e.startsWith(".") ? e : `.${e}`));
  const rank = (e: string): number => {
    const u = e.toUpperCase();
    if (u === ".EXE") return 0;
    if (u === ".CMD" || u === ".BAT") return 2;
    return 1;
  };
  const uniq = [...new Set(exts.map((e) => e.toLowerCase()))];
  return uniq.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * 在 pathEnv 中查找固定程序名（可带或不带后缀）。
 * win32 时按 PATHEXT 尝试 `pi.exe` / `pi.cmd` 等；POSIX 只查原名。
 * 输入 program 必须来自内注册表字面量，不得含路径分隔符。
 */
export function resolveProgramInPath(
  program: string,
  pathEnv: string,
  opts: { platform?: NodeJS.Platform; pathExt?: string } = {},
): string | undefined {
  if (program.includes("/") || program.includes("\\")) return undefined;
  const platform = opts.platform ?? process.platform;
  const exts = platform === "win32" ? windowsPathExts(opts.pathExt) : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      // Windows 文件系统大小写不敏感；这里统一用原 program + 小写/大写后缀各试一次
      const candidates = ext
        ? [path.join(dir, program + ext), path.join(dir, program + ext.toUpperCase())]
        : [path.join(dir, program)];
      for (const candidate of candidates) {
        try {
          const st = fs.statSync(candidate);
          if (st.isFile()) {
            try {
              fs.accessSync(candidate, fs.constants.X_OK);
            } catch {
              // Windows 上 X_OK 常对 .cmd 误报；能 stat 即视为可解析
              if (platform !== "win32") continue;
            }
            return candidate;
          }
        } catch {
          // 下一个候选
        }
      }
    }
  }
  return undefined;
}

/** 向登录/交互 shell 查询 PATH。返回 undefined 表示查询失败。 */
function queryPosixShellPath(): string | undefined {
  const candidates = [
    path.join(process.env.HOME ?? "", ".bashrc"),
    path.join(process.env.HOME ?? "", ".zshrc"),
    path.join(process.env.HOME ?? "", ".profile"),
  ];
  for (const rc of candidates) {
    try {
      if (!fs.existsSync(rc)) continue;
      const content = fs.readFileSync(rc, "utf8");
      // 匹配 export PATH=... 或 PATH=...:$PATH 行中的硬编码路径段
      const paths: string[] = [];
      for (const line of content.split("\n")) {
        const m = line.match(/^\s*(?:export\s+)?PATH\s*=\s*"?([^"\n]+)"?/);
        if (m) {
          for (const seg of m[1].split(":")) {
            if (seg.startsWith("$HOME")) paths.push(seg.replace("$HOME", process.env.HOME ?? ""));
            else if (seg.startsWith("/")) paths.push(seg);
          }
        }
      }
      if (paths.length > 0) {
        const merged = [process.env.PATH ?? "", ...paths.reverse()].join(path.delimiter);
        return merged;
      }
    } catch {
      // 读取失败尝试下一个候选
    }
  }
  return undefined;
}

/** 从 `reg query` 输出提取某值的数据部分。 */
export function parseRegQueryPathOutput(stdout: string, valueName = "Path"): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    // 形如：    Path    REG_EXPAND_SZ    C:\a;C:\b
    const m = line.match(new RegExp(`\\s${valueName}\\s+REG_[A-Z_]+\\s+(.+)$`, "i"));
    if (m?.[1]) return m[1].trim();
  }
  return undefined;
}

/** 展开 PATH 中的 %VAR%（REG_EXPAND_SZ）。未知变量保留原样。 */
export function expandWinPathVars(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const v = env[name] ?? env[name.toUpperCase()] ?? env[name.toLowerCase()];
    return v !== undefined && v !== "" ? v : whole;
  });
}

function queryWindowsRegistryPath(): string | undefined {
  const targets: [string, string][] = [
    ["HKCU\\Environment", "HKCU"],
    [
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
      "HKLM",
    ],
  ];
  const parts: string[] = [];
  for (const [key] of targets) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", "Path"], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const raw = parseRegQueryPathOutput(out);
      if (raw) parts.push(expandWinPathVars(raw));
    } catch {
      // 单个 hive 失败可忽略
    }
  }
  if (parts.length === 0) return undefined;
  return mergePathLists(...parts);
}

/** 向登录环境查询 PATH。返回 undefined 表示查询失败。 */
function queryShellPath(): string | undefined {
  if (process.platform === "win32") return queryWindowsRegistryPath();
  return queryPosixShellPath();
}

let cached: string | undefined;

/** 生效 PATH：shell/注册表查询结果在前，继承 PATH 补后；首次调用后缓存。 */
export function effectivePath(): string {
  if (cached !== undefined) return cached;
  cached = mergePathLists(queryShellPath(), process.env.PATH);
  return cached;
}

/** 测试用：清除缓存。 */
export function resetEffectivePathCache(): void {
  cached = undefined;
}
