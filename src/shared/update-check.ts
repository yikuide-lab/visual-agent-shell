/**
 * VAS ↔ AWF 桌面版本发布契约（GET /api/desktop/releases/latest）。
 * 与 AWF docs/API.md「Desktop releases」对齐；无密钥，匿名可读。
 */

export const VAS_UPDATE_PRODUCT = "visual-agent-shell";

export interface DesktopReleaseManifest {
  product: string;
  version: string;
  releasedAt?: string;
  changelog?: string;
  downloadUrl: string;
  forceUpdate: boolean;
  minSupportedVersion?: string;
  notesUrl?: string;
}

export type UpdateCheckStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "forced"
  | "unavailable"
  | "error";

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  latest?: DesktopReleaseManifest;
  error?: string;
}

/** 规范化 semver 段（忽略前导 v；非数字段记 0）。 */
export function parseVersionParts(raw: string): number[] {
  const s = String(raw ?? "")
    .trim()
    .replace(/^v/i, "")
    .split(/[+_-]/)[0]!;
  const core = s.split(".")[0] === s ? s : s.replace(/[^0-9.].*$/, "");
  return core.split(".").map((p) => {
    const n = Number.parseInt(p.replace(/[^0-9].*$/, "") || "0", 10);
    return Number.isFinite(n) ? n : 0;
  });
}

/** 比较两个版本号：a>b → 1，a<b → -1，相等 → 0。 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

export function isUpdateAvailable(current: string, latest: string): boolean {
  return compareVersions(latest, current) > 0;
}

/** 从 AWF JSON 解析清单；非法返回 null。 */
export function parseDesktopRelease(raw: unknown): DesktopReleaseManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const version = typeof o.version === "string" ? o.version.trim() : "";
  const downloadUrl = typeof o.downloadUrl === "string" ? o.downloadUrl.trim() : "";
  if (!version || !downloadUrl) return null;
  if (!/^https?:\/\//i.test(downloadUrl)) return null;
  const product = typeof o.product === "string" && o.product.trim() ? o.product.trim() : VAS_UPDATE_PRODUCT;
  const notesUrl = typeof o.notesUrl === "string" ? o.notesUrl.trim() : "";
  if (notesUrl && !/^https?:\/\//i.test(notesUrl)) return null;
  return {
    product,
    version,
    downloadUrl,
    forceUpdate: o.forceUpdate === true,
    changelog: typeof o.changelog === "string" ? o.changelog : undefined,
    releasedAt: typeof o.releasedAt === "string" ? o.releasedAt : undefined,
    minSupportedVersion:
      typeof o.minSupportedVersion === "string" ? o.minSupportedVersion.trim() || undefined : undefined,
    notesUrl: notesUrl || undefined,
  };
}

export function evaluateUpdate(currentVersion: string, latest: DesktopReleaseManifest): UpdateCheckStatus {
  if (!isUpdateAvailable(currentVersion, latest.version)) return "up-to-date";
  if (latest.forceUpdate) return "forced";
  if (latest.minSupportedVersion && compareVersions(currentVersion, latest.minSupportedVersion) < 0) {
    return "forced";
  }
  return "available";
}

export function desktopReleasePath(product: string = VAS_UPDATE_PRODUCT): string {
  const q = encodeURIComponent(product);
  return `/api/desktop/releases/latest?product=${q}`;
}
