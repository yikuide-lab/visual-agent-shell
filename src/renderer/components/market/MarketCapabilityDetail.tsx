import { capabilityRewardLabel, capabilityStatusLabel } from "../../../shared/awf-capability-market";
import { useTranslation } from "../../i18n";
import type { ListEntry } from "./types";

export function MarketCapabilityDetail({
  selected,
  signedIn,
  authUserId,
  busy,
  cancellingReq,
  selectingSubId,
  probingEndpoint,
  probeStatus,
  canProbeEndpoint,
  capSubTitle,
  capEndpointUrl,
  capMethod,
  capSubDesc,
  capAuthToken,
  setCapSubTitle,
  setCapEndpointUrl,
  setCapMethod,
  setCapSubDesc,
  setCapAuthToken,
  onProbeEndpoint,
  onCancelRequest,
  onSelectSubmission,
  onSubmitCapability,
}: {
  selected: ListEntry;
  signedIn: boolean;
  authUserId: number | undefined;
  busy: boolean;
  cancellingReq: boolean;
  selectingSubId: number | null;
  probingEndpoint: boolean;
  probeStatus: { ok: boolean; tone?: "ok" | "warn" | "err"; text: string } | null;
  canProbeEndpoint: boolean;
  capSubTitle: string;
  capEndpointUrl: string;
  capMethod: "POST" | "GET" | "PUT" | "PATCH";
  capSubDesc: string;
  capAuthToken: string;
  setCapSubTitle: (v: string) => void;
  setCapEndpointUrl: (v: string) => void;
  setCapMethod: (v: "POST" | "GET" | "PUT" | "PATCH") => void;
  setCapSubDesc: (v: string) => void;
  setCapAuthToken: (v: string) => void;
  onProbeEndpoint: () => Promise<unknown>;
  onCancelRequest: () => Promise<void>;
  onSelectSubmission: (id: number) => Promise<void>;
  onSubmitCapability: () => Promise<void>;
}) {
  const t = useTranslation();
  const canManageRequest =
    signedIn &&
    (selected.status ?? "open") === "open" &&
    // 仅确认是发起人才显示管理操作；userId 未知时不乐观放行（服务端对非发起人返回 404）
    authUserId !== undefined &&
    selected.requester_id === authUserId;
  const hasSelectableSubmission =
    canManageRequest &&
    Array.isArray(selected.submissions) &&
    selected.submissions.some((s) => s.verification_status === "passed" && s.status !== "selected");
  const rewardCredits = selected.reward_millicredits ?? 0;

  return (
    <div className="market-community-setup">
      <div className="market-cap-meta-row">
        <p className="muted">
          {selected.capability_key ?? ""} · {capabilityStatusLabel(selected.status ?? "open", t)} ·{" "}
          {capabilityRewardLabel(selected.reward_millicredits, t)}
        </p>
        {canManageRequest && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || cancellingReq}
            onClick={() => void onCancelRequest()}
          >
            {t("取消需求")}
          </button>
        )}
      </div>
      {Array.isArray(selected.submissions) && selected.submissions.length > 0 && (
        <div className="market-submissions-list">
          {selected.submissions.map((sub) => (
            <div key={sub.id} className="market-cap-meta-row">
              <span>{sub.title}</span>
              <div className="toolbar-actions">
                <span className="badge badge-soft">
                  {capabilityStatusLabel(
                    sub.status === "selected"
                      ? "selected"
                      : (sub.verification_status ?? sub.status ?? "submitted"),
                    t,
                  )}
                  {typeof sub.verification_score === "number" ? ` · ${sub.verification_score}` : ""}
                </span>
                {canManageRequest &&
                  sub.verification_status === "passed" &&
                  sub.status !== "selected" && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy || selectingSubId !== null}
                      onClick={() => void onSelectSubmission(sub.id)}
                    >
                      {t("选定该实现")}
                    </button>
                  )}
              </div>
            </div>
          ))}
          {hasSelectableSubmission && (
            <p className="muted" data-testid="market-select-reward-hint">
              {rewardCredits > 0
                ? t("选定后将从托管积分结算 {0} 给实现方。").replace(
                    "{0}",
                    capabilityRewardLabel(rewardCredits, t),
                  )
                : t("选定后将绑定该实现（当前需求无积分扣费）。")}
            </p>
          )}
        </div>
      )}
      {signedIn ? (
        (selected.status ?? "open") === "open" ? (
          authUserId !== undefined && selected.requester_id === authUserId ? (
            <p className="muted">{t("不能为自己发起的需求提交实现。")}</p>
          ) : (
            <>
              <div className="market-cap-submit-row">
                <input
                  className="input input-sm market-cap-title-input"
                  value={capSubTitle}
                  onChange={(ev) => setCapSubTitle(ev.target.value)}
                  placeholder={t("提交标题")}
                />
                <input
                  className="input input-sm market-cap-url-input"
                  value={capEndpointUrl}
                  onChange={(ev) => setCapEndpointUrl(ev.target.value)}
                  placeholder="https://..."
                />
                {canProbeEndpoint && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="market-probe-endpoint"
                    disabled={busy || probingEndpoint || !capEndpointUrl.trim()}
                    onClick={() => void onProbeEndpoint()}
                  >
                    {probingEndpoint ? t("测试中…") : t("测试连通性")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || probingEndpoint || !capEndpointUrl.trim()}
                  onClick={() => void onSubmitCapability()}
                >
                  {t("提交能力实现")}
                </button>
              </div>
              {probeStatus && (
                <div
                  className={`market-msg ${probeStatus.tone ?? (probeStatus.ok ? "ok" : "err")}`}
                  data-testid="market-probe-status"
                >
                  {probeStatus.text}
                </div>
              )}
              <p className="muted" data-testid="market-submit-reward-hint">
                {rewardCredits > 0
                  ? t("提交后将运行沙箱验证；被需求方选定后可获得悬赏收益（{0}）。").replace(
                      "{0}",
                      capabilityRewardLabel(rewardCredits, t),
                    )
                  : t("提交后将运行沙箱验证；当前需求为免费悬赏（无积分收益）。")}
              </p>
              <details className="market-token-details">
                <summary>{t("高级选项（Method / 说明 / Token）")}</summary>
                <div className="market-cap-adv-row">
                  <select
                    className="input input-sm"
                    aria-label="HTTP Method"
                    value={capMethod}
                    onChange={(ev) => setCapMethod(ev.target.value as "POST" | "GET" | "PUT" | "PATCH")}
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                    <option value="PUT">PUT</option>
                    <option value="PATCH">PATCH</option>
                  </select>
                  <input
                    className="input input-sm"
                    value={capSubDesc}
                    onChange={(ev) => setCapSubDesc(ev.target.value)}
                    placeholder={t("实现说明（可选）")}
                  />
                  <input
                    className="input input-sm"
                    type="password"
                    autoComplete="new-password"
                    value={capAuthToken}
                    onChange={(ev) => setCapAuthToken(ev.target.value)}
                    placeholder={t("鉴权 Token（可选）")}
                  />
                </div>
              </details>
            </>
          )
        ) : null
      ) : (
        <p className="muted">{t("提交能力实现需要登录 AWF。")}</p>
      )}
    </div>
  );
}
