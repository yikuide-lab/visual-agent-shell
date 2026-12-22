/**
 * 退出确认决策状态机。
 *
 * 从 Electron 里抽出为纯逻辑，便于单测锁死「绝不死等」这一条：
 * - **不依赖渲染端必应答**：到点默认 proceed（关窗可靠性优先于确认）；
 * - **不 await 无超时的东西**：任何一次等待都有硬超时；
 * - **可重入**：重复请求复用同一个在途 Promise，不叠加确认弹窗。
 *
 * 渲染端「有进行中任务弹确认、无任务直接刷盘 proceed」的行为由它自己实现；
 * 这里只保证：无论渲染端处于何种状态（未重建 / 未订阅 / 逻辑挂起），
 * request() 都会在 timeoutMs 内 resolve，且默认放行。
 */

/** 一个决策通道的宿主（生产里是 mainWindow.webContents，测试里是假对象）。 */
export interface QuitDecisionTransport {
  /** true 表示渲染端不可达（窗口销毁 / send 抛错），此时直接放行。 */
  isRendererReachable(): boolean;
  /** 向渲染端发退出确认请求。抛错等价于不可达。 */
  sendRequest(): void;
}

export interface QuitDecider {
  /**
   * 请求退出确认，返回是否放行关窗。
   * 有在途请求时返回同一次等待（可重入）。
   */
  request(timeoutMs: number): Promise<boolean>;
  /** 渲染端通过 app:quit-decision 应答；无在途等待时安全丢弃（幂等）。 */
  onDecision(proceed: boolean): void;
}

/** 尝试把请求送达到渲染端；不可达时返回 false（等价于「别等了，放行」）。 */
function tryDeliver(transport: QuitDecisionTransport): boolean {
  try {
    if (!transport.isRendererReachable()) return false;
    transport.sendRequest();
    return true;
  } catch {
    return false;
  }
}

export function createQuitDecider(transport: QuitDecisionTransport): QuitDecider {
  let notify: ((proceed: boolean) => void) | null = null;
  let inFlight: Promise<boolean> | null = null;

  const request = (timeoutMs: number): Promise<boolean> => {
    if (inFlight) return inFlight;
    const p = new Promise<boolean>((resolve) => {
      // 渲染端可达才等应答；不可达（窗口销毁 / send 抛错）直接放行，不死等。
      if (!tryDeliver(transport)) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => {
        notify = null;
        resolve(true); // 超时默认放行：关窗可靠性优先
      }, timeoutMs);
      notify = (proceed) => {
        clearTimeout(timer);
        notify = null;
        resolve(proceed);
      };
    }).finally(() => {
      inFlight = null;
    });
    inFlight = p;
    return p;
  };

  return {
    request,
    onDecision(proceed) {
      notify?.(proceed);
      notify = null;
    },
  };
}