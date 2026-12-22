import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { parseCommunityFeed, type CommunityFeedItem } from "../../shared/awf-community";

const REFRESH_MS = 90_000;
const ROTATE_MS = 5_500;

/**
 * 状态栏社区动态滚动条：拉取 AWF `/api/community/feed`，点击打开市场社区页。
 */
export function CommunityFeedTicker() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const openMarketCommunity = useStore((s) => s.openMarketCommunity);
  const [items, setItems] = useState<CommunityFeedItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    if (!bridge?.awfProxy) return;
    try {
      const r = await bridge.awfProxy({ path: "/api/community/feed?sort=new" });
      if (!r.ok) {
        setOffline(true);
        setItems([]);
        return;
      }
      setOffline(false);
      const next = parseCommunityFeed(r.json).slice(0, 24);
      setItems(next);
      setIdx(0);
    } catch {
      setOffline(true);
      setItems([]);
    }
  }, [bridge]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (items.length <= 1) return;
    const timer = window.setInterval(() => {
      setIdx((i) => (i + 1) % items.length);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [items.length]);

  const current = items[idx];
  const label = offline
    ? t("社区动态暂不可用")
    : current
      ? `${current.author ? `${current.author} · ` : ""}${current.title}`
      : t("暂无社区动态");

  return (
    <button
      type="button"
      className="status-item status-community-ticker"
      data-testid="statusbar-community-ticker"
      title={t("打开 AWF 社区动态")}
      onClick={() => openMarketCommunity(current?.id)}
    >
      <Users size={12} aria-hidden />
      <span className="status-community-ticker-label">{t("社区")}</span>
      <span className="status-community-ticker-marquee" key={current?.id ?? "empty"}>
        {label}
      </span>
    </button>
  );
}
