import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "../../i18n";
import { matchesSearch } from "../../settings-search";

/** DraftInput 命令式句柄：强制提交草稿或读取当前显示值（含未失焦草稿）。 */
export type DraftInputHandle = {
  getValue: () => string;
  /** 与失焦同源；校验失败返回 null；无待提交草稿时返回当前 value。 */
  commit: () => string | null;
  /** 丢弃未提交草稿（不调用 onCommit）。 */
  discard: () => void;
  isDirty: () => boolean;
};

/** 供「模型与套餐」离开闸门汇总未失焦草稿。 */
export type DraftFlushApi = {
  isDirty: () => boolean;
  commit: () => boolean;
  discard: () => void;
};

export type DraftFlushRegistry = {
  register: (api: DraftFlushApi) => () => void;
  notify: () => void;
};

export const DraftFlushCtx = createContext<DraftFlushRegistry | null>(null);

export type ProvidersLeaveGate = {
  isDirty: () => boolean;
  /** 提交全部草稿；任一校验失败返回 false。 */
  save: () => boolean;
  discard: () => void;
};

export interface SettingsSearchCtxValue {
  query: string;
  matchedLabels: Set<string>;
}

export const SettingsSearchCtx = createContext<SettingsSearchCtxValue>({
  query: "",
  matchedLabels: new Set(),
});

export const SETTINGS_NAV_LABELS = new Set([
  "中心",
  "界面",
  "外观",
  "模块",
  "内核",
  "安全与数据",
  "工作区",
  "关于",
  "模型与套餐",
  "MCP",
  "能力形态",
  "Skills",
  "插件",
]);

export function reactNodeSearchText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(reactNodeSearchText).join(" ");
  if (typeof node === "object" && "props" in node) {
    const kids = (node as { props?: { children?: ReactNode } }).props?.children;
    return reactNodeSearchText(kids);
  }
  return "";
}

export function maskApiKey(key: string): string {
  const s = key.trim();
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 3)}…${s.slice(-4)}`;
}

/** 套餐日期字段：ms 时间戳 ↔ <input type="date"> 值（本地时区，0 点语义）。 */
export function msToDateInput(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dateInputToMs(v: string): number | undefined {
  if (!v) return undefined;
  const ms = new Date(`${v}T00:00:00`).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

/** 逗号/空白分隔标签 → 去重保序列表。 */
export function parseTagList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[,，\s]+/)) {
    const t = part.trim();
    if (!t || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}
export const DraftInput = forwardRef<
  DraftInputHandle,
  {
    value: string;
    onCommit: (next: string) => void;
    validate?: (next: string) => boolean;
    errorText?: string;
    className?: string;
    type?: string;
    placeholder?: string;
    title?: string;
  }
>(function DraftInput(
  { value, onCommit, validate, errorText, className, type, placeholder, title },
  ref,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const draftRef = useRef<string | null>(draft);
  const valueRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  const validateRef = useRef(validate);

  // React Compiler 规则：ref 只能在 effect / 事件里写，不能在 render 期赋值。
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);
  useEffect(() => {
    validateRef.current = validate;
  }, [validate]);

  const flush = useContext(DraftFlushCtx);

  const isDirty = useCallback((): boolean => {
    const d = draftRef.current;
    return d !== null && d !== valueRef.current;
  }, []);

  const commitDraft = useCallback((): string | null => {
    const currentDraft = draftRef.current;
    const currentValue = valueRef.current;
    if (currentDraft === null) return currentValue;
    if (currentDraft === currentValue) {
      setDraft(null);
      setInvalid(false);
      flush?.notify();
      return currentValue;
    }
    const v = validateRef.current;
    if (v && !v(currentDraft)) {
      setInvalid(true);
      return null;
    }
    onCommitRef.current(currentDraft);
    setDraft(null);
    setInvalid(false);
    flush?.notify();
    return currentDraft;
  }, [flush]);

  const discardDraft = useCallback((): void => {
    setDraft(null);
    setInvalid(false);
    flush?.notify();
  }, [flush]);

  const commitFromBlur = (): void => {
    if (draft === null) return;
    if (draft === value) {
      setDraft(null);
      flush?.notify();
      return;
    }
    if (validate && !validate(draft)) {
      setInvalid(true);
      return;
    }
    onCommit(draft);
    setDraft(null);
    setInvalid(false);
    flush?.notify();
  };

  useImperativeHandle(ref, () => ({
    getValue: () => draftRef.current ?? valueRef.current,
    commit: commitDraft,
    discard: discardDraft,
    isDirty,
  }));

  useEffect(() => {
    if (!flush) return;
    return flush.register({
      isDirty,
      commit: () => commitDraft() !== null,
      discard: discardDraft,
    });
  }, [flush, isDirty, commitDraft, discardDraft]);

  useEffect(() => {
    flush?.notify();
  }, [draft, flush]);

  return (
    <>
      <input
        className={className}
        type={type}
        placeholder={placeholder}
        title={title}
        value={draft ?? value}
        onChange={(ev) => {
          setDraft(ev.target.value);
          setInvalid(false);
        }}
        onBlur={commitFromBlur}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") commitFromBlur();
          else if (ev.key === "Escape") {
            discardDraft();
          }
        }}
      />
      {invalid && errorText ? <div className="setting-desc error">{errorText}</div> : null}
    </>
  );
});

export function DraftArea({
  value,
  onCommit,
  className,
  rows,
  placeholder,
}: {
  value: string;
  onCommit: (next: string) => void;
  className?: string;
  rows?: number;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(draft);
  const valueRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  const flush = useContext(DraftFlushCtx);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  const isDirty = useCallback((): boolean => {
    const d = draftRef.current;
    return d !== null && d !== valueRef.current;
  }, []);

  const commit = useCallback((): boolean => {
    const currentDraft = draftRef.current;
    const currentValue = valueRef.current;
    if (currentDraft === null) return true;
    if (currentDraft !== currentValue) onCommitRef.current(currentDraft);
    setDraft(null);
    flush?.notify();
    return true;
  }, [flush]);

  const discard = useCallback((): void => {
    setDraft(null);
    flush?.notify();
  }, [flush]);

  useEffect(() => {
    if (!flush) return;
    return flush.register({ isDirty, commit, discard });
  }, [flush, isDirty, commit, discard]);

  useEffect(() => {
    flush?.notify();
  }, [draft, flush]);

  return (
    <textarea
      className={className}
      rows={rows}
      placeholder={placeholder}
      value={draft ?? value}
      onChange={(ev) => setDraft(ev.target.value)}
      onBlur={() => {
        void commit();
      }}
      onKeyDown={(ev) => {
        if (ev.key === "Escape") discard();
      }}
    />
  );
}

export function SettingRow({
  name,
  desc,
  control,
  wide,
  descError,
  icon: RowIcon,
  searchKey,
  keywords,
}: {
  name: ReactNode;
  desc?: ReactNode;
  /** 信息型行可缺省（如安全说明卡） */
  control?: ReactNode;
  wide?: boolean;
  descError?: boolean;
  /** 行首图标（lucide），以 accent 徽章呈现 */
  icon?: LucideIcon;
  /** 与 SETTINGS_SEARCH_INDEX.label 对齐的中文源键；有搜索时用于行过滤/高亮 */
  searchKey?: string;
  keywords?: string[];
}) {
  const t = useTranslation();
  const { query, matchedLabels } = useContext(SettingsSearchCtx);
  const nameText = reactNodeSearchText(name);
  const descText = reactNodeSearchText(desc);
  const searching = query.trim().length > 0;
  const textHit = searching && matchesSearch(query, nameText, descText, ...(keywords ?? []));
  const indexHit =
    searching &&
    [...matchedLabels].some((l) => searchKey === l || nameText === t(l) || nameText === l);
  // 有查询时：文案/索引均未命中则隐藏；复杂无文案行保留。仅导航级命中时不过滤行。
  if (searching) {
    const hasText = Boolean(nameText.trim() || descText.trim() || searchKey || (keywords && keywords.length));
    const onlySectionChrome =
      matchedLabels.size > 0 && [...matchedLabels].every((l) => SETTINGS_NAV_LABELS.has(l));
    if (hasText && !textHit && !indexHit && !onlySectionChrome) return null;
  }
  const highlighted = Boolean(textHit || indexHit);
  return (
    <div
      className={`setting-row ${wide ? "wide" : ""}${highlighted ? " is-search-hit" : ""}`}
      data-search-hit={highlighted ? "1" : undefined}
    >
      <div className="setting-label">
        <div className="setting-name">
          {RowIcon && (
            <span className="setting-icon">
              <RowIcon size={14} strokeWidth={2} />
            </span>
          )}
          {name}
        </div>
        {desc && <div className={`setting-desc ${descError ? "error" : ""} ${RowIcon ? "has-icon" : ""}`}>{desc}</div>}
      </div>
      <div className="setting-control">{control}</div>
    </div>
  );
}

