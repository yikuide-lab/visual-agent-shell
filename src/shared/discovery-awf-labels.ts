/**
 * 当 DiscoveryPolicy.scope=awf 且 advertise 时，
 * 随 AWF executor 注册 labels 广播本机 peer id（平台忽略未知 label）。
 * Control Plane 绑定面仍为 loopback；对端需已知可达面或隧道。
 */
import { isDiscoveryServing, type DiscoveryPolicy } from "./discovery-policy";

export const VAS_DISCOVERY_LABEL_FLAG = "vas-discovery";
export const VAS_DISCOVERY_LABEL_PEER = "vas-peer-id";
export const VAS_DISCOVERY_LABEL_SCOPE = "vas-discovery-scope";

/** 是否应在 AWF 节点注册时附带发现 labels。 */
export function shouldAdvertiseDiscoveryViaAwf(policy: DiscoveryPolicy): boolean {
  return isDiscoveryServing(policy) && policy.scope === "awf";
}

/**
 * 生成透传 labels（全为字符串）。peerId 非法时返回空对象（宁可不上报）。
 */
export function discoveryAdvertiseLabels(
  policy: DiscoveryPolicy,
  peerId: string,
): Record<string, string> {
  if (!shouldAdvertiseDiscoveryViaAwf(policy)) return {};
  const id = peerId.trim();
  if (!id || id.length > 64) return {};
  return {
    [VAS_DISCOVERY_LABEL_FLAG]: "1",
    [VAS_DISCOVERY_LABEL_PEER]: id,
    [VAS_DISCOVERY_LABEL_SCOPE]: "awf",
  };
}
