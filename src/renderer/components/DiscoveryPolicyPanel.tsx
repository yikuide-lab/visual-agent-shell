import { useCallback, useEffect, useMemo, useState } from "react";
import { Radar } from "lucide-react";
import { useStore } from "../store";
import { CollapsibleCard } from "./CollapsibleCard";
import { useTranslation } from "../i18n";
import {
  DISCOVERY_ACL_MODES,
  DISCOVERY_SCOPES,
  defaultDiscoveryPolicy,
  sanitizePeerId,
  type DiscoveryAclMode,
  type DiscoveryPeerRef,
  type DiscoveryPolicy,
  type DiscoveryScope,
} from "../../shared/discovery-policy";
import {
  applyDiscoveryAclProposal,
  type DiscoveryAclProposal,
} from "../../shared/discovery-acl-suggest";
import { DiscoveryAspWizardModal } from "./DiscoveryAspWizardModal";

const SCOPE_LABELS: Record<DiscoveryScope, string> = {
  off: "发现：关闭",
  loopback: "仅本机回环",
  lan: "局域网（预留）",
  awf: "经 AWF（节点注册广播）",
};

const ACL_LABELS: Record<DiscoveryAclMode, string> = {
  open: "开放（任意已鉴权对端）",
  allowlist: "发现白名单",
  denylist: "发现黑名单",
};

function peersToText(peers: DiscoveryPeerRef[]): string {
  return peers.map((p) => (p.note ? `${p.id} # ${p.note}` : p.id)).join("\n");
}

/** 解析名单；返回合法条目与被丢弃行数（非法 id）。 */
function textToPeers(text: string): { peers: DiscoveryPeerRef[]; dropped: number } {
  const out: DiscoveryPeerRef[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const hash = trimmed.indexOf("#");
    const idPart = (hash >= 0 ? trimmed.slice(0, hash) : trimmed).trim();
    const noteRaw = hash >= 0 ? trimmed.slice(hash + 1).trim() : undefined;
    if (!idPart) continue;
    const id = sanitizePeerId(idPart);
    if (!id) {
      dropped += 1;
      continue;
    }
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const note = noteRaw?.slice(0, 120);
    out.push(note ? { id, note } : { id });
  }
  return { peers: out, dropped };
}

/**
 * 工作流「节点接入」：VAS 资源发现可发现性与 ACL。
 * 落盘 userData/vas-discovery.json；门控挂在 ControlPlane 的 vas-resource/v1 端点。
 */
export function DiscoveryPolicyPanel() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [policy, setPolicy] = useState<DiscoveryPolicy>(defaultDiscoveryPolicy);
  const [localPeerId, setLocalPeerId] = useState("");
  const [listText, setListText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [cpListening, setCpListening] = useState<boolean | null>(null);
  const [cpApiEnabled, setCpApiEnabled] = useState<boolean | null>(null);
  const [proposal, setProposal] = useState<DiscoveryAclProposal | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [aspWizardOpen, setAspWizardOpen] = useState(false);

  const apply = useCallback((next: DiscoveryPolicy, peerId: string) => {
    setPolicy(next);
    setLocalPeerId(peerId);
    const list = next.aclMode === "denylist" ? next.denylist : next.allowlist;
    setListText(peersToText(list));
  }, []);

  const refreshCp = useCallback(async () => {
    if (!bridge?.controlPlane) {
      setCpListening(null);
      setCpApiEnabled(null);
      return;
    }
    try {
      const r = (await bridge.controlPlane({ action: "status" })) as {
        config?: { api?: { enabled?: boolean } };
        http?: { listening?: boolean } | null;
      };
      setCpApiEnabled(r.config?.api?.enabled === true);
      setCpListening(r.http?.listening === true);
    } catch {
      setCpListening(false);
      setCpApiEnabled(false);
    }
  }, [bridge]);

  const refresh = useCallback(async () => {
    if (!bridge?.vasDiscovery) return;
    const s = await bridge.vasDiscovery({ action: "get" });
    apply(s.policy, s.localPeerId);
    await refreshCp();
  }, [bridge, apply, refreshCp]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const serving = policy.advertise && policy.scope !== "off";
  const effectivelyOn = serving && cpListening === true;

  const summary = useMemo(() => {
    if (!serving) return t("未对外发现");
    const acl =
      policy.aclMode === "open"
        ? t("发现：开放")
        : policy.aclMode === "allowlist"
          ? t("发现白名单 {0}").replace("{0}", String(policy.allowlist.length))
          : t("发现黑名单 {0}").replace("{0}", String(policy.denylist.length));
    const cp =
      cpListening === true
        ? t("CP 已监听")
        : cpApiEnabled === true
          ? t("CP 未监听")
          : t("CP 未启用");
    return `${t(SCOPE_LABELS[policy.scope])} · ${acl} · ${cp}`;
  }, [policy, serving, cpListening, cpApiEnabled, t]);

  const save = async () => {
    if (!bridge?.vasDiscovery) return;
    setBusy(true);
    setMsg(null);
    try {
      const { peers, dropped } = textToPeers(listText);
      const next: DiscoveryPolicy = {
        ...policy,
        allowlist: policy.aclMode === "allowlist" ? peers : policy.allowlist,
        denylist: policy.aclMode === "denylist" ? peers : policy.denylist,
      };
      const s = await bridge.vasDiscovery({ action: "set", policy: next });
      apply(s.policy, s.localPeerId);
      await refreshCp();
      setProposal(null);
      if (dropped > 0) {
        setMsg(
          t("已保存发现策略（丢弃 {0} 行非法 peer id）").replace("{0}", String(dropped)),
        );
      } else {
        setMsg(t("已保存发现策略"));
      }
    } finally {
      setBusy(false);
    }
  };

  const runSuggest = async () => {
    if (!bridge?.vasDiscovery) return;
    setBusy(true);
    setMsg(null);
    try {
      const s = await bridge.vasDiscovery({ action: "suggest" });
      apply(s.policy, s.localPeerId);
      const p = s.proposal ?? null;
      setProposal(p);
      const sel: Record<string, boolean> = {};
      for (const peer of p?.peers ?? []) sel[peer.id] = true;
      setSelected(sel);
      if (p?.notice) setMsg(t(p.notice));
      else if (p && p.skipped > 0) {
        setMsg(t("跳过 {0} 条").replace("{0}", String(p.skipped)));
      }
    } finally {
      setBusy(false);
    }
  };

  const mergeProposal = () => {
    if (!proposal) return;
    const picked = proposal.peers.filter((p) => selected[p.id] !== false);
    const current = textToPeers(listText).peers;
    const merged = applyDiscoveryAclProposal(current, picked, "fillEmpty");
    setListText(peersToText(merged));
    setMsg(t("已合并 {0} 个 peer 到草稿（尚未保存）").replace("{0}", String(picked.length)));
    setProposal(null);
  };

  const seedFromWizard = (peers: DiscoveryPeerRef[]) => {
    const current = textToPeers(listText).peers;
    const merged = applyDiscoveryAclProposal(current, peers, "fillEmpty");
    setListText(peersToText(merged));
    setMsg(t("已合并 {0} 个 peer 到草稿（尚未保存）").replace("{0}", String(peers.length)));
  };

  if (!bridge?.vasDiscovery) return null;

  const showList = policy.aclMode === "allowlist" || policy.aclMode === "denylist";
  const scopeLanReserved = policy.scope === "lan";
  const scopeAwfHint = policy.scope === "awf";
  const emptyAllowlistTrap =
    serving && policy.aclMode === "allowlist" && policy.allowlist.length === 0 && !listText.trim();
  const draftEmptyAllowlist =
    serving &&
    policy.aclMode === "allowlist" &&
    textToPeers(listText).peers.length === 0;
  const showEmptyAllowWarn = emptyAllowlistTrap || draftEmptyAllowlist;
  const showCpWarn = serving && cpListening !== true;

  const pillClass = effectivelyOn ? "on" : serving ? "idle" : "off";
  const pillLabel = effectivelyOn
    ? t("可发现")
    : serving
      ? t("策略已开·待 CP")
      : t("不可发现");

  return (
    <>
      <CollapsibleCard
        icon={Radar}
        title={t("资源发现（vas-resource）")}
        desc={t("控制本机是否通过 Control Plane 暴露资源清单；默认关闭。白/黑名单按对端 node id（X-VAS-Peer-Id）。")}
        summary={summary}
        aside={<span className={`awf-node-pill ${pillClass}`}>{pillLabel}</span>}
        defaultOpen={false}
      >
        <div className="awf-node-form" data-testid="discovery-policy-form">
          <label className="awf-node-check">
            <input
              type="checkbox"
              checked={policy.advertise}
              disabled={busy}
              onChange={(e) => setPolicy((p) => ({ ...p, advertise: e.target.checked }))}
            />
            <span>{t("允许被发现（advertise）")}</span>
          </label>

          <div className="awf-node-row">
            <label className="awf-node-label" htmlFor="disc-scope">
              {t("作用域")}
            </label>
            <select
              id="disc-scope"
              className="input"
              disabled={busy}
              value={policy.scope}
              onChange={(e) =>
                setPolicy((p) => ({ ...p, scope: e.target.value as DiscoveryScope }))
              }
            >
              {DISCOVERY_SCOPES.map((s) => (
                <option key={s} value={s}>
                  {t(SCOPE_LABELS[s])}
                </option>
              ))}
            </select>
          </div>

          {scopeLanReserved ? (
            <p className="awf-node-msg">
              {t("局域网 / AWF 广播将在后续阶段启用；当前仍仅本机回环绑定生效。")}
            </p>
          ) : null}
          {scopeAwfHint ? (
            <p className="awf-node-msg" data-testid="discovery-awf-hint">
              {t(
                "局域网仍为预留；选「经 AWF」且允许被发现时，重新注册桌面节点会把本机 peer id 写入 executor labels（平台忽略未知 label）。Control Plane 仍仅 loopback 绑定。",
              )}
            </p>
          ) : null}

          {showCpWarn ? (
            <p className="awf-node-msg err" data-testid="discovery-cp-warn">
              {t("发现端点挂在 Control Plane HTTP 上：请先在设置 → Control Plane 启用 API 并确认已监听，否则对端无法探测。")}
            </p>
          ) : null}

          <div className="awf-node-row">
            <label className="awf-node-label" htmlFor="disc-acl">
              {t("访问控制")}
            </label>
            <select
              id="disc-acl"
              className="input"
              disabled={busy}
              value={policy.aclMode}
              onChange={(e) => {
                const aclMode = e.target.value as DiscoveryAclMode;
                setPolicy((p) => ({ ...p, aclMode }));
                const list = aclMode === "denylist" ? policy.denylist : policy.allowlist;
                setListText(peersToText(list));
                setProposal(null);
              }}
            >
              {DISCOVERY_ACL_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(ACL_LABELS[m])}
                </option>
              ))}
            </select>
          </div>

          {showEmptyAllowWarn ? (
            <p className="awf-node-msg err" data-testid="discovery-allowlist-warn">
              {t("白名单为空时，所有对端都会被拒绝。请添加 peer id，或改用「开放」（本机回环下常用）。")}
            </p>
          ) : null}

          {showList ? (
            <div className="awf-node-row awf-node-row-stack">
              <label className="awf-node-label" htmlFor="disc-peers">
                {policy.aclMode === "allowlist" ? t("白名单（每行一个 peer id）") : t("黑名单（每行一个 peer id）")}
              </label>
              <textarea
                id="disc-peers"
                className="input"
                rows={5}
                disabled={busy}
                value={listText}
                placeholder={"peer-abc123\nother-peer # note"}
                onChange={(e) => setListText(e.target.value)}
                spellCheck={false}
              />
            </div>
          ) : null}

          {showList ? (
            <div className="awf-node-actions" data-testid="discovery-acl-assist">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                data-testid="discovery-suggest"
                onClick={() => void runSuggest()}
              >
                {busy ? t("建议中…") : t("从近期 peer 建议")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                data-testid="discovery-asp-open"
                onClick={() => setAspWizardOpen(true)}
              >
                {t("打开 ASP 发现向导")}
              </button>
            </div>
          ) : null}

          {proposal && showList ? (
            <div className="awf-node-row awf-node-row-stack" data-testid="discovery-suggest-panel">
              <p className="awf-node-meta">
                {t("建议来源：远程发现缓存与协作 Loop 名册（L0，不调用云端）")}
                {proposal.skipped > 0
                  ? ` · ${t("跳过 {0} 条").replace("{0}", String(proposal.skipped))}`
                  : ""}
              </p>
              {proposal.peers.length === 0 ? (
                <p className="awf-node-msg">{t(proposal.notice ?? "没有可建议的新 peer（缓存与协作名册为空，或均已在名单中）")}</p>
              ) : (
                <>
                  <div className="awf-node-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const sel: Record<string, boolean> = {};
                        for (const p of proposal.peers) sel[p.id] = true;
                        setSelected(sel);
                      }}
                    >
                      {t("全选建议")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setSelected({})}
                    >
                      {t("清空选择")}
                    </button>
                  </div>
                  <ul className="kb-list" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                    {proposal.peers.map((p) => (
                      <li key={p.id} className="kb-list-row">
                        <label className="awf-node-check">
                          <input
                            type="checkbox"
                            checked={selected[p.id] !== false}
                            onChange={(e) =>
                              setSelected((s) => ({ ...s, [p.id]: e.target.checked }))
                            }
                            data-testid={`discovery-suggest-${p.id}`}
                          />
                          <span>
                            <code>{p.id}</code>
                            {p.note ? ` · ${p.note}` : ""}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="discovery-suggest-merge"
                    onClick={mergeProposal}
                  >
                    {t("合并建议到名单")}
                  </button>
                </>
              )}
            </div>
          ) : null}

          {localPeerId ? (
            <p className="awf-node-meta">
              {t("本机 peer id（供对端加入名单）")}：<code>{localPeerId}</code>
            </p>
          ) : null}

          {msg ? <p className="awf-node-msg">{msg}</p> : null}

          <div className="awf-node-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
              {busy ? t("保存中…") : t("保存")}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
              {t("刷新")}
            </button>
          </div>
        </div>
      </CollapsibleCard>

      <DiscoveryAspWizardModal
        open={aspWizardOpen}
        onClose={() => setAspWizardOpen(false)}
        onSeedPeers={seedFromWizard}
      />
    </>
  );
}
