// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  useDebouncedValue,
  useDebouncedCallback,
  useThrottledValue,
  useThrottledCallback,
} from "../src/renderer/hooks/useDebounce";

describe("UI 防抖与节流 Hook (useDebounce / useThrottle)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("useDebouncedValue", () => {
    it("在延迟时间内不更新，静默指定毫秒后更新最新值", () => {
      const { result, rerender } = renderHook(
        ({ val }) => useDebouncedValue(val, 150),
        { initialProps: { val: "initial" } },
      );

      expect(result.current).toBe("initial");

      rerender({ val: "update 1" });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      // 50ms < 150ms，保持原值
      expect(result.current).toBe("initial");

      rerender({ val: "update 2" });
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(result.current).toBe("initial");

      act(() => {
        vi.advanceTimersByTime(60);
      });
      // 满 150ms，更新为最新值 update 2
      expect(result.current).toBe("update 2");
    });
  });

  describe("useDebouncedCallback", () => {
    it("高频调用时只在静默后执行最后一次", () => {
      const fn = vi.fn();
      const { result } = renderHook(() => useDebouncedCallback(fn, 100));

      act(() => {
        result.current("a");
        result.current("b");
        result.current("c");
      });

      expect(fn).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(110);
      });

      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith("c");
    });
  });

  describe("useThrottledValue", () => {
    it("在节流周期内限制值更新频率", () => {
      const { result, rerender } = renderHook(
        ({ val }) => useThrottledValue(val, 100),
        { initialProps: { val: 0 } },
      );

      expect(result.current).toBe(0);

      // 周期刚开始，更新 1
      rerender({ val: 1 });
      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(result.current).toBe(0);

      // 在同一周期内连续变化
      rerender({ val: 2 });
      rerender({ val: 3 });
      expect(result.current).toBe(0);

      // 节流周期到
      act(() => {
        vi.advanceTimersByTime(90);
      });
      expect(result.current).toBe(3);
    });
  });

  describe("useThrottledCallback", () => {
    it("在指定间隔内最多触发一次回调", () => {
      const fn = vi.fn();
      const { result } = renderHook(() => useThrottledCallback(fn, 100));

      act(() => {
        result.current("first");
      });
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith("first");

      act(() => {
        result.current("second");
        result.current("third");
      });
      // 周期未满，不额外立即触发
      expect(fn).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(110);
      });
      // 周期结束后触发最后一次调用
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fn).toHaveBeenCalledWith("third");
    });
  });
});
