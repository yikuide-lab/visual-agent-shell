import { useEffect, useRef } from "react";
import { disableUninstalledKernels } from "../../shared/kernels";
import { useStore } from "../store";

/**
 * 未安装内核若设置里仍是启用（缺省即启用），把 enabled 写回 false。
 * 同一批内核只提交一次，避免探测刷新或保存失败时反复写设置。
 */
export function useDisableUninstalledKernels(active: boolean): void {
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const attempted = useRef("");

  useEffect(() => {
    if (!active || !settings) return;
    const current = settings.kernels ?? {};
    const next = disableUninstalledKernels(kernels, current);
    if (!next) {
      attempted.current = "";
      return;
    }
    const sig = Object.keys(next)
      .filter((id) => next[id]?.enabled === false && current[id]?.enabled !== false)
      .sort()
      .join("\n");
    if (!sig || attempted.current === sig) return;
    attempted.current = sig;
    void updateSettings({ kernels: next });
  }, [active, kernels, settings, updateSettings]);
}
