/**
 * VAS 发现策略持久化：userData/vas-discovery.json（0600），与 awf-node.json 分离。
 */
import fs from "node:fs";
import path from "node:path";
import {
  defaultDiscoveryPolicy,
  sanitizeDiscoveryPolicy,
  type DiscoveryPolicy,
} from "../shared/discovery-policy";

const FILE = "vas-discovery.json";

function recordPath(userData: string): string {
  return path.join(userData, FILE);
}

export function readDiscoveryPolicy(userData: string): DiscoveryPolicy {
  try {
    const raw = JSON.parse(fs.readFileSync(recordPath(userData), "utf8")) as unknown;
    return sanitizeDiscoveryPolicy(raw);
  } catch {
    return defaultDiscoveryPolicy();
  }
}

export function writeDiscoveryPolicy(userData: string, policy: DiscoveryPolicy): DiscoveryPolicy {
  const next = sanitizeDiscoveryPolicy(policy);
  const file = recordPath(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows 等可忽略 */
  }
  return next;
}

/** 可变缓存：主进程内热更新，供 ControlPlane HTTP 门控读取。 */
export class DiscoveryPolicyStore {
  private policy: DiscoveryPolicy;

  constructor(private readonly userData: string) {
    this.policy = readDiscoveryPolicy(userData);
  }

  get(): DiscoveryPolicy {
    return this.policy;
  }

  set(raw: unknown): DiscoveryPolicy {
    this.policy = writeDiscoveryPolicy(this.userData, sanitizeDiscoveryPolicy(raw));
    return this.policy;
  }

  reload(): DiscoveryPolicy {
    this.policy = readDiscoveryPolicy(this.userData);
    return this.policy;
  }
}
