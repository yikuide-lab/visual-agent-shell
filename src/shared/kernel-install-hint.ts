import { KERNEL_DESCRIPTORS } from "./kernels";

/** 冷启动与按需提示共用的 pi 安装命令。只展示，不代为执行。 */
export const PI_INSTALL_CMD =
  KERNEL_DESCRIPTORS.find((d) => d.kernel === "pi")?.hint ??
  "npm install -g @earendil-works/pi-coding-agent";

/** 点名内核的安装说明；没有说明或没点名时用 pi。 */
export function kernelInstallHint(kernel: string | null | undefined, probedHint?: string): string {
  if (!kernel) return PI_INSTALL_CMD;
  const desc = KERNEL_DESCRIPTORS.find((d) => d.kernel === kernel);
  const hint = desc?.hint?.trim() || probedHint?.trim();
  return hint || PI_INSTALL_CMD;
}

/**
 * 工作流步骤要路由到本机探测不到的 CLI 内核。
 * 该内核有 hint 时用它；没有时附上 pi 安装命令。
 */
export function kernelRouteMissingHint(kernel: string, probedHint?: string): string {
  const desc = KERNEL_DESCRIPTORS.find((d) => d.kernel === kernel);
  const specific = desc?.hint?.trim() || (probedHint?.trim() && probedHint.trim() !== "已在设置中禁用" ? probedHint.trim() : "");
  if (!specific) return `本机未探测到内核 ${kernel}。${PI_INSTALL_CMD}`;
  return `本机未探测到内核 ${kernel}。${specific}`;
}
