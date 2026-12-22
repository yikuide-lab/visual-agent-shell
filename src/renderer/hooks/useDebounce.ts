import { useEffect, useRef, useState, useCallback } from "react";

/**
 * 通用 UI 防抖 Hook（防抖值）：
 * 用于输入框连续输入、搜索过滤、窗口尺寸变动等高频触发源，
 * 仅在静默 `delayMs` 后发射最新值，减少中间状态的不必要重算与渲染。
 */
export function useDebouncedValue<T>(value: T, delayMs = 150): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

/**
 * 通用 UI 防抖回调 Hook：
 * 包装高频函数调用，确保在连续调用停止后的 `delayMs` 才真正执行一次。
 */
export function useDebouncedCallback<T extends (...args: never[]) => void>(
  callback: T,
  delayMs = 150,
): (...args: Parameters<T>) => void {
  const callbackRef = useRef(callback);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return useCallback(
    (...args: Parameters<T>) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        callbackRef.current(...args);
      }, delayMs);
    },
    [delayMs],
  );
}

/**
 * 通用 UI 节流 Hook（节流值）：
 * 限制高频数据流（如流式 token、滚动位置）在每个 `intervalMs` 周期内最多更新一次，
 * 减轻急速更新时的 React 树重渲染与 DOM 排版颠簸。
 */
export function useThrottledValue<T>(value: T, intervalMs = 50): T {
  const [throttled, setThrottled] = useState<T>(value);
  const lastUpdateRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;

    if (elapsed >= intervalMs) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastUpdateRef.current = now;
      setThrottled(value);
      return;
    }

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      lastUpdateRef.current = Date.now();
      setThrottled(value);
    }, intervalMs - elapsed);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [value, intervalMs]);

  return throttled;
}

/**
 * 通用 UI 节流回调 Hook：
 * 限制高频操作（如滚动监听、鼠标移动）在每个 `intervalMs` 最多执行一次。
 */
export function useThrottledCallback<T extends (...args: never[]) => void>(
  callback: T,
  intervalMs = 50,
): (...args: Parameters<T>) => void {
  const callbackRef = useRef(callback);
  const lastRunRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return useCallback(
    (...args: Parameters<T>) => {
      const now = Date.now();
      const elapsed = now - lastRunRef.current;

      if (elapsed >= intervalMs) {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        lastRunRef.current = now;
        callbackRef.current(...args);
        return;
      }

      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        lastRunRef.current = Date.now();
        callbackRef.current(...args);
      }, intervalMs - elapsed);
    },
    [intervalMs],
  );
}
