import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Languages, Pause, Play, RotateCcw } from "lucide-react";
import { useTranslation } from "../../i18n";
import { useStore } from "../../store";
import { mergeStreamedTranslations } from "../../study-translate-merge";
import {
  TRANSLATE_THRESHOLD_MAX,
  TRANSLATE_THRESHOLD_STEP,
  needsTranslation,
  readTranslateThreshold,
  shouldAutoTranslate,
  translateProgressText,
  writeTranslateThreshold,
  type TranslateBlock,
  type TranslateJobState,
} from "../../../shared/study-translate";

type Props = {
  docKey: string;
  blocks: TranslateBlock[];
  /** PDF 总页数（0 = 未就绪）。 */
  pages: number;
  kernel: string;
  cwd: string | undefined;
};

const THRESHOLD_OPTIONS = Array.from(
  { length: TRANSLATE_THRESHOLD_MAX / TRANSLATE_THRESHOLD_STEP + 1 },
  (_, i) => i * TRANSLATE_THRESHOLD_STEP,
);

/** 单行翻译进度 + 开始/暂停/恢复/重试 + 自动翻译页数阈值。任务在主进程后台持久化。 */
export function StudyTranslateBar({ docKey, blocks, pages, kernel, cwd }: Props): React.JSX.Element | null {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [job, setJob] = useState<TranslateJobState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [threshold, setThreshold] = useState(() => readTranslateThreshold());
  const autoTriedRef = useRef<string | null>(null);

  const pending = useMemo(() => blocks.filter((b) => needsTranslation(b.source)).length, [blocks]);

  // 载入既有任务（并把已译内容合并进本地缓存）
  useEffect(() => {
    setJob(null);
    setLoaded(false);
    if (!bridge?.studyTranslate || !docKey) {
      setLoaded(true);
      return;
    }
    let alive = true;
    void bridge.studyTranslate({ op: "get", docKey }).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setJob(r.state);
        if (r.translations) mergeStreamedTranslations(docKey, r.translations);
      }
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [bridge, docKey]);

  // 按块流式：每批完成即合并译文并更新进度
  useEffect(() => {
    if (!bridge?.onStudyTranslateEvent) return;
    return bridge.onStudyTranslateEvent((ev) => {
      if (ev.docKey !== docKey) return;
      setJob(ev.state);
      mergeStreamedTranslations(docKey, ev.updates);
    });
  }, [bridge, docKey]);

  const start = useCallback(async (): Promise<void> => {
    if (!bridge?.studyTranslate || !cwd || blocks.length === 0) return;
    const r = await bridge.studyTranslate({ op: "start", docKey, blocks, kernel, cwd });
    if (r.ok) setJob(r.state);
  }, [bridge, blocks, cwd, docKey, kernel]);

  const control = useCallback(
    async (op: "pause" | "resume"): Promise<void> => {
      if (!bridge?.studyTranslate) return;
      const r = await bridge.studyTranslate({ op, docKey });
      if (r.ok) setJob(r.state);
    },
    [bridge, docKey],
  );

  // 阈值内自动翻译：仅在「该文档还没有任何任务」时触发一次
  useEffect(() => {
    if (!loaded || autoTriedRef.current === docKey) return;
    if (!shouldAutoTranslate({ pages, threshold, hasJob: job !== null, blockCount: pending })) return;
    autoTriedRef.current = docKey;
    void start();
  }, [loaded, docKey, pages, threshold, job, pending, start]);

  if (!bridge?.studyTranslate) return null;

  const needsMore = job?.status === "done" && job.total < pending;
  return (
    <div className="study-translate-bar" data-testid="study-translate-bar">
      <Languages size={13} aria-hidden />
      {!job ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="study-translate-start"
          disabled={pending === 0 || !cwd}
          onClick={() => void start()}
          title={t("后台翻译全文（本地解析不耗额度，翻译会调用模型）")}
        >
          {t("翻译全文")}
        </button>
      ) : (
        <>
          <span className="muted small" data-testid="study-translate-progress">
            {job.status === "done" && !needsMore
              ? t("翻译完成")
              : `${t("翻译")} ${translateProgressText(job)}`}
          </span>
          {job.status === "running" ? (
            <button type="button" className="btn btn-ghost btn-icon btn-sm" data-testid="study-translate-pause" onClick={() => void control("pause")} aria-label={t("暂停翻译")} title={t("暂停翻译")}>
              <Pause size={12} aria-hidden />
            </button>
          ) : null}
          {job.status === "paused" ? (
            <button type="button" className="btn btn-ghost btn-icon btn-sm" data-testid="study-translate-resume" onClick={() => void control("resume")} aria-label={t("继续翻译")} title={t("继续翻译")}>
              <Play size={12} aria-hidden />
            </button>
          ) : null}
          {job.status === "failed" ? (
            <>
              <span className="study-translate-error small" title={job.error} data-testid="study-translate-error">
                {t("翻译失败")}
              </span>
              <button type="button" className="btn btn-ghost btn-icon btn-sm" data-testid="study-translate-retry" onClick={() => void control("resume")} aria-label={t("重试翻译")} title={t("重试翻译")}>
                <RotateCcw size={12} aria-hidden />
              </button>
            </>
          ) : null}
          {needsMore ? (
            <button type="button" className="btn btn-ghost btn-sm" data-testid="study-translate-topup" onClick={() => void start()}>
              {t("补译新增内容")}
            </button>
          ) : null}
        </>
      )}
      <select
        className="input study-translate-threshold"
        data-testid="study-translate-threshold"
        value={threshold}
        title={t("页数不超过该值的文档导入后自动翻译；0 = 全部手动")}
        aria-label={t("自动翻译页数阈值")}
        onChange={(e) => {
          const v = Number(e.target.value);
          setThreshold(v);
          writeTranslateThreshold(v);
        }}
      >
        {THRESHOLD_OPTIONS.map((n) => (
          <option key={n} value={n}>
            {n === 0 ? t("自动翻译：关") : `${t("自动翻译 ≤")} ${n} ${t("页")}`}
          </option>
        ))}
      </select>
    </div>
  );
}
