/**
 * 研读本地状态文件存储（userData/study-state.json）。
 * 取代 renderer localStorage：无配额限制、原子写（临时文件 + rename）、per-key 修订号防并发覆盖。
 */
import fs from "node:fs";
import path from "node:path";
import { isStudyKvKey, type StudyKvSetResult } from "../shared/study-kv";

export const STUDY_STATE_MAX_VALUE_BYTES = 32 * 1024 * 1024;
export const STUDY_STATE_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const STUDY_STATE_MAX_KEYS = 5000;

type Entry = { value: string; rev: number };
type FileShape = { version: 1; entries: Record<string, Entry> };

export class StudyStateStore {
  private entries = new Map<string, Entry>();
  private totalBytes = 0;
  /** 删除后的修订号需保留，避免「删除→重建」被误判为 rev 回退 */
  private tombstones = new Map<string, number>();

  constructor(private readonly file: string) {
    this.load();
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const parsed = JSON.parse(raw) as Partial<FileShape>;
      for (const [k, e] of Object.entries(parsed.entries ?? {})) {
        if (!isStudyKvKey(k) || typeof e?.value !== "string") continue;
        const rev = Number.isInteger(e.rev) && e.rev >= 0 ? e.rev : 1;
        this.entries.set(k, { value: e.value, rev });
        this.totalBytes += Buffer.byteLength(e.value);
      }
    } catch {
      /* 首次启动或文件损坏：从空开始（损坏文件在下次写入时被覆盖） */
    }
  }

  getAll(): Record<string, Entry> {
    return Object.fromEntries(this.entries);
  }

  private flush(): void {
    const data: FileShape = { version: 1, entries: Object.fromEntries(this.entries) };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
    fs.renameSync(tmp, this.file);
  }

  set(key: unknown, value: unknown, baseRev: unknown): StudyKvSetResult {
    if (typeof key !== "string" || !isStudyKvKey(key)) return { ok: false, error: "无效的键" };
    if (value !== null && typeof value !== "string") return { ok: false, error: "无效的值" };
    const cur = this.entries.get(key);
    const curRev = cur?.rev ?? this.tombstones.get(key) ?? 0;
    // 仅当客户端携带过修订号（>0）且与当前不一致才判冲突；首次写入（0）直接通过
    if (typeof baseRev === "number" && baseRev > 0 && baseRev !== curRev) {
      return { ok: false, conflict: true, value: cur?.value ?? null, rev: curRev };
    }
    const nextRev = curRev + 1;
    if (value === null) {
      if (cur) {
        this.totalBytes -= Buffer.byteLength(cur.value);
        this.entries.delete(key);
      }
      this.tombstones.set(key, nextRev);
    } else {
      const size = Buffer.byteLength(value);
      if (size > STUDY_STATE_MAX_VALUE_BYTES) return { ok: false, error: "数据过大" };
      const nextTotal = this.totalBytes - (cur ? Buffer.byteLength(cur.value) : 0) + size;
      if (nextTotal > STUDY_STATE_MAX_TOTAL_BYTES) return { ok: false, error: "研读数据总量超限" };
      if (!cur && this.entries.size >= STUDY_STATE_MAX_KEYS) return { ok: false, error: "研读数据条目超限" };
      this.entries.set(key, { value, rev: nextRev });
      this.totalBytes = nextTotal;
      this.tombstones.delete(key);
    }
    try {
      this.flush();
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
    return { ok: true, rev: nextRev };
  }
}
