// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MarketPanel } from "../src/renderer/components/MarketPanel";
import { useStore } from "../src/renderer/store";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useStore.setState({
    bridge: null as unknown as ReturnType<typeof useStore.getState>["bridge"],
    awfAuth: null,
  });
});

describe("MarketPanel capability market and personalized catalog", () => {
  it("loads capability market public feed when unauthenticated", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/capability-market/feed") {
        return {
          ok: true,
          json: {
            items: [
              {
                id: 7,
                capability_key: "science.arxiv_verifier",
                title: "ArXiv Citation Verifier",
                description: "Verify citations",
                status: "open",
                reward_millicredits: 20000,
                submission_count: 1,
              },
            ],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: false }));

    useStore.setState({
      bridge: {
        awfProxy,
        awfAuth,
      } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    const marketTab = screen.getByRole("button", { name: "能力市场" });
    fireEvent.click(marketTab);

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed" });
    });
    expect(await screen.findByText("ArXiv Citation Verifier")).toBeTruthy();
    expect(screen.getByText("science.arxiv_verifier")).toBeTruthy();
  });

  it("requests personalized catalog and renders match_reason badges when signed in", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path.startsWith("/api/catalog")) {
        return {
          ok: true,
          json: {
            items: [
              {
                id: 1,
                title: "Followed Author Flow",
                description: "From followed creator",
                match_reason: "following",
              },
              {
                id: 2,
                title: "Interest Match Flow",
                description: "Matches tags",
                match_reason: "interest",
              },
            ],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({
      ok: true,
      hasSession: true,
      email: "user@example.com",
    }));

    useStore.setState({
      bridge: {
        awfProxy,
        awfAuth,
      } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    const catalogTab = screen.getByRole("button", { name: "共享" });
    fireEvent.click(catalogTab);

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/catalog?personalized=true" });
    });
    expect(await screen.findByText("关注作者")).toBeTruthy();
    expect(screen.getByText("兴趣匹配")).toBeTruthy();
  });

  it("loads authenticated capability requests, renders submissions in detail, and submits a capability", async () => {
    let submitted = false;
    const awfProxy = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              {
                id: 42,
                capability_key: "weather.forecast",
                title: "Weather Forecast API",
                description: "7-day forecast",
                status: "open",
                reward_millicredits: 15000,
                submission_count: 1,
              },
            ],
            total: 1,
          },
        };
      }
      if (args.path === "/api/capability-requests/42" && (!args.method || args.method === "GET")) {
        return {
          ok: true,
          json: {
            id: 42,
            capability_key: "weather.forecast",
            title: "Weather Forecast API",
            description: "7-day forecast",
            status: "open",
            reward_millicredits: 15000,
            submissions: submitted
              ? [
                  {
                    id: 101,
                    title: "Existing Provider",
                    verification_status: "failed",
                    verification_score: 20,
                    status: "rejected",
                  },
                  {
                    id: 102,
                    title: "My Weather Service",
                    verification_status: "passed",
                    verification_score: 96,
                    status: "verified",
                  },
                ]
              : [
                  {
                    id: 101,
                    title: "Existing Provider",
                    verification_status: "failed",
                    verification_score: 20,
                    status: "rejected",
                  },
                ],
          },
        };
      }
      if (args.path === "/api/capability-requests/42/submissions" && args.method === "POST") {
        submitted = true;
        return {
          ok: true,
          json: {
            submission: { id: 102, verification_status: "passed", verification_score: 96 },
            report: { passed: true, score: 96 },
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({
      ok: true,
      hasSession: true,
      email: "dev@example.com",
    }));

    useStore.setState({
      bridge: {
        awfProxy,
        awfAuth,
      } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    const cardTitle = await screen.findByText("Weather Forecast API");
    fireEvent.click(cardTitle);

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests/42" });
    });
    expect(await screen.findByText("Existing Provider")).toBeTruthy();
    expect(screen.queryByText("选择条目后可预览 YAML 并导入本地，无需登录。")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("提交标题"), { target: { value: "My Weather Service" } });
    fireEvent.change(screen.getByLabelText("HTTP Method"), { target: { value: "GET" } });
    fireEvent.change(screen.getByPlaceholderText("https://..."), {
      target: { value: "https://api.example.com/weather" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({
        path: "/api/capability-requests/42/submissions",
        method: "POST",
        body: {
          title: "My Weather Service",
          endpoint_url: "https://api.example.com/weather",
          method: "GET",
        },
      });
    });
    expect(await screen.findByText("My Weather Service")).toBeTruthy();
    expect(screen.getByText(/已提交能力实现 \(passed · 96\)/)).toBeTruthy();
  });

  it("allows requester to select a passed submission and hides actions once no longer open", async () => {
    let selectedDone = false;
    const awfProxy = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              {
                id: 42,
                capability_key: "weather.forecast",
                title: "Weather Forecast API",
                status: "open",
                reward_millicredits: 15000,
                submission_count: 3,
              },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/42" && (!args.method || args.method === "GET")) {
        return {
          ok: true,
          json: {
            id: 42,
            capability_key: "weather.forecast",
            title: "Weather Forecast API",
            status: selectedDone ? "fulfilled" : "open",
            requester_id: 100,
            reward_millicredits: 15000,
            submissions: [
              {
                id: 101,
                title: "Failed Provider",
                verification_status: "failed",
                verification_score: 20,
                status: "rejected",
              },
              {
                id: 102,
                title: "Passed Provider",
                verification_status: "passed",
                verification_score: 96,
                status: selectedDone ? "selected" : "verified",
              },
              {
                id: 103,
                title: "Already Selected Provider",
                verification_status: "passed",
                verification_score: 90,
                status: "selected",
              },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/42/select" && args.method === "POST") {
        selectedDone = true;
        return {
          ok: true,
          json: {
            request: { id: 42, status: "fulfilled" },
            submission: { id: 102, status: "selected" },
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "req@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Weather Forecast API"));

    await screen.findByText("Passed Provider");
    const selectButtons = screen.getAllByRole("button", { name: "选定该实现" });
    expect(selectButtons).toHaveLength(1);
    expect(screen.getByRole("button", { name: "取消需求" })).toBeTruthy();

    fireEvent.click(selectButtons[0]);

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({
        path: "/api/capability-requests/42/select",
        method: "POST",
        body: { submission_id: 102 },
      });
    });
    expect(await screen.findByText("已选定该能力实现")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选定该实现" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: "提交能力实现" })).toBeNull();
  });

  it("allows requester to cancel an open request and surfaces errors on failure", async () => {
    let cancelled = false;
    let shouldFailCancel = true;
    const awfProxy = vi.fn(async (args: { path: string; method?: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              {
                id: 55,
                capability_key: "nlp.summarize",
                title: "Summarizer",
                status: "open",
                reward_millicredits: 5000,
                submission_count: 0,
              },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/55" && (!args.method || args.method === "GET")) {
        return {
          ok: true,
          json: {
            id: 55,
            capability_key: "nlp.summarize",
            title: "Summarizer",
            status: cancelled ? "cancelled" : "open",
            requester_id: 100,
            reward_millicredits: 5000,
            submissions: [],
          },
        };
      }
      if (args.path === "/api/capability-requests/55/cancel" && args.method === "POST") {
        if (shouldFailCancel) {
          return { ok: false, error: "only requester can cancel" };
        }
        cancelled = true;
        return { ok: true, json: { request: { id: 55, status: "cancelled" } } };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "req@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Summarizer"));

    const cancelBtn = await screen.findByRole("button", { name: "取消需求" });
    fireEvent.click(cancelBtn);
    expect(await screen.findByText("only requester can cancel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消需求" })).toBeTruthy();

    shouldFailCancel = false;
    fireEvent.click(screen.getByRole("button", { name: "取消需求" }));

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({
        path: "/api/capability-requests/55/cancel",
        method: "POST",
      });
    });
    expect(await screen.findByText("已取消该能力需求")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "取消需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: "提交能力实现" })).toBeNull();
  });

  it("falls back to select response payload when detail refresh fails and syncs 401 on cancel", async () => {
    const awfProxy = vi.fn(async (args: { path: string; method?: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              { id: 70, capability_key: "img.ocr", title: "OCR Service", status: "open", reward_millicredits: 8000 },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/70" && (!args.method || args.method === "GET")) {
        // First call succeeds to load submissions; subsequent refresh fails
        const getCalls = awfProxy.mock.calls.filter(
          (c) => c[0].path === "/api/capability-requests/70" && (!c[0].method || c[0].method === "GET"),
        ).length;
        if (getCalls > 1) return { ok: false, status: 500, error: "temporary error" };
        return {
          ok: true,
          json: {
            id: 70,
            capability_key: "img.ocr",
            title: "OCR Service",
            status: "open",
            requester_id: 100,
            submissions: [
              { id: 201, title: "Fast OCR", verification_status: "passed", verification_score: 92, status: "verified" },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/70/cancel" && args.method === "POST") {
        return { ok: false, status: 401, error: "unauthorized" };
      }
      if (args.path === "/api/capability-requests/70/select" && args.method === "POST") {
        return {
          ok: true,
          json: {
            request: { id: 70, status: "fulfilled" },
            submission: { id: 201, status: "selected" },
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "req@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("OCR Service"));
    await screen.findByText("Fast OCR");

    // 401 on cancel triggers refreshAuth + opens auth panel
    fireEvent.click(screen.getByRole("button", { name: "取消需求" }));
    expect(await screen.findByText("unauthorized")).toBeTruthy();
    expect(awfAuth.mock.calls.length).toBeGreaterThanOrEqual(2);

    // Select falls back to response payload even when detail refresh fails
    fireEvent.click(screen.getByRole("button", { name: "选定该实现" }));
    expect(await screen.findByText("已选定该能力实现")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选定该实现" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消需求" })).toBeNull();
  });

  it("submits optional description and masked auth_token when non-empty", async () => {
    const awfProxy = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [{ id: 88, capability_key: "code.lint", title: "Linter API", status: "open" }],
          },
        };
      }
      if (args.path === "/api/capability-requests/88" && (!args.method || args.method === "GET")) {
        return {
          ok: true,
          json: { id: 88, capability_key: "code.lint", title: "Linter API", status: "open", submissions: [] },
        };
      }
      if (args.path === "/api/capability-requests/88/submissions" && args.method === "POST") {
        return {
          ok: true,
          json: { submission: { id: 301, verification_status: "passed" }, report: { passed: true, score: 100 } },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 5, email: "dev@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Linter API"));
    await screen.findByPlaceholderText("实现说明（可选）");

    const descInput = screen.getByPlaceholderText("实现说明（可选）") as HTMLInputElement;
    const tokenInput = screen.getByPlaceholderText("鉴权 Token（可选）") as HTMLInputElement;
    expect(tokenInput.type).toBe("password");

    fireEvent.change(screen.getByPlaceholderText("提交标题"), { target: { value: "Fast Linter" } });
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://lint.example.com" } });
    fireEvent.change(descInput, { target: { value: "  Supports ESLint 9  " } });
    fireEvent.change(tokenInput, { target: { value: "secret-bearer-123" } });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));

    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({
        path: "/api/capability-requests/88/submissions",
        method: "POST",
        body: {
          title: "Fast Linter",
          endpoint_url: "https://lint.example.com",
          method: "POST",
          description: "Supports ESLint 9",
          auth_token: "secret-bearer-123",
        },
      });
    });
    expect(descInput.value).toBe("");
    expect(tokenInput.value).toBe("");
  });

  it("supports quick filters (all/open/mine) and keyword q on market tab", async () => {
    const awfProxy = vi.fn(async () => ({ ok: true, json: { items: [] } }));
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 7, email: "u@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30" });
    });

    fireEvent.click(screen.getByRole("button", { name: "开放中" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30&status=open" });
    });

    fireEvent.click(screen.getByRole("button", { name: "我发起的" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30&mine=true" });
    });

    fireEvent.change(screen.getByPlaceholderText("搜索能力需求…"), { target: { value: "weather" } });
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30&mine=true&q=weather" });
    });

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30&q=weather" });
    });
  });

  it("gates select and cancel actions by requester_id when auth userId is known", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              { id: 91, capability_key: "other.req", title: "Other User Request", status: "open", requester_id: 200 },
              { id: 92, capability_key: "own.req", title: "My Own Request", status: "open", requester_id: 100 },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/91") {
        return {
          ok: true,
          json: {
            id: 91,
            capability_key: "other.req",
            title: "Other User Request",
            status: "open",
            requester_id: 200,
            submissions: [
              { id: 501, title: "Passed A", verification_status: "passed", verification_score: 95, status: "verified" },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/92") {
        return {
          ok: true,
          json: {
            id: 92,
            capability_key: "own.req",
            title: "My Own Request",
            status: "open",
            requester_id: 100,
            submissions: [
              { id: 502, title: "Passed B", verification_status: "passed", verification_score: 98, status: "verified" },
            ],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "me@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));

    // Non-requester cannot see select or cancel, but can still submit a capability
    fireEvent.click(await screen.findByText("Other User Request"));
    await screen.findByText("Passed A");
    expect(screen.queryByRole("button", { name: "选定该实现" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消需求" })).toBeNull();
    expect(screen.getByRole("button", { name: "提交能力实现" })).toBeTruthy();

    // Requester sees select and cancel
    fireEvent.click(screen.getByText("My Own Request"));
    await screen.findByText("Passed B");
    expect(screen.getByRole("button", { name: "选定该实现" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消需求" })).toBeTruthy();
  });

  it("hides mine filter when signed out and sends open/q to capability-market feed", async () => {
    const awfProxy = vi.fn(async () => ({ ok: true, json: { items: [] } }));
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: false }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed" });
    });
    expect(screen.queryByRole("button", { name: "我发起的" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "开放中" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed?status=open" });
    });

    fireEvent.change(screen.getByPlaceholderText("搜索能力需求…"), { target: { value: "ocr" } });
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed?status=open&q=ocr" });
    });
  });

  it("hides requester actions when auth userId is missing and blocks self-submission for own request", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              { id: 95, capability_key: "own.req", title: "Own Request", status: "open", requester_id: 100 },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/95") {
        return {
          ok: true,
          json: {
            id: 95,
            capability_key: "own.req",
            title: "Own Request",
            status: "open",
            requester_id: 100,
            submissions: [
              { id: 601, title: "Passed Sub", verification_status: "passed", verification_score: 90, status: "verified" },
            ],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });

    // 1) Missing userId -> never optimistically expose select/cancel
    let currentAuth: { ok: boolean; hasSession: boolean; userId?: number; email: string } = {
      ok: true,
      hasSession: true,
      email: "me@example.com",
    };
    const awfAuth = vi.fn(async () => currentAuth);

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    const view = render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Own Request"));
    await screen.findByText("Passed Sub");
    expect(screen.queryByRole("button", { name: "选定该实现" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消需求" })).toBeNull();
    view.unmount();

    // 2) Known userId === requester_id -> show manage actions, hide submit form
    currentAuth = { ok: true, hasSession: true, userId: 100, email: "me@example.com" };
    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Own Request"));
    await screen.findByText("Passed Sub");
    expect(screen.getByRole("button", { name: "选定该实现" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消需求" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "提交能力实现" })).toBeNull();
    expect(screen.getByText("不能为自己发起的需求提交实现。")).toBeTruthy();
  });

  it("syncs auth and opens login panel when load receives HTTP 401 regardless of message text", async () => {
    let sessionValid = true;
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        sessionValid = false;
        return { ok: false, status: 401, error: "session expired" };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () =>
      sessionValid
        ? { ok: true, hasSession: true, userId: 1, email: "u@example.com" }
        : { ok: true, hasSession: false, email: "u@example.com" },
    );

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    expect(await screen.findByText(/session expired/)).toBeTruthy();
    await waitFor(() => expect(awfAuth.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole("button", { name: "登录并获取 Token" })).toBeTruthy();
  });

  it("debounces search input and drops stale load responses", async () => {
    let resolveSlow!: (v: { ok: true; json: { items: unknown[] } }) => void;
    const slowPromise = new Promise<{ ok: true; json: { items: unknown[] } }>((res) => {
      resolveSlow = res;
    });
    const awfProxy = vi.fn((args: { path: string }) => {
      if (args.path === "/api/capability-market/feed") {
        return slowPromise;
      }
      if (args.path === "/api/capability-market/feed?q=ocr") {
        return Promise.resolve({
          ok: true,
          json: { items: [{ id: 2, capability_key: "img.ocr", title: "OCR Result", status: "open" }] },
        });
      }
      return Promise.resolve({ ok: true, json: { items: [] } });
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: false }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed" });

    // Rapid typing should coalesce into a single debounced query after 300ms
    const input = screen.getByPlaceholderText("搜索能力需求…");
    fireEvent.change(input, { target: { value: "o" } });
    fireEvent.change(input, { target: { value: "oc" } });
    fireEvent.change(input, { target: { value: "ocr" } });
    await vi.advanceTimersByTimeAsync(200);
    expect(awfProxy).not.toHaveBeenCalledWith({ path: "/api/capability-market/feed?q=o" });
    expect(awfProxy).not.toHaveBeenCalledWith({ path: "/api/capability-market/feed?q=oc" });

    await vi.advanceTimersByTimeAsync(150);
    expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-market/feed?q=ocr" });
    expect(awfProxy).not.toHaveBeenCalledWith({ path: "/api/capability-market/feed?q=o" });
    expect(awfProxy).not.toHaveBeenCalledWith({ path: "/api/capability-market/feed?q=oc" });
    vi.useRealTimers();

    expect(await screen.findByText("OCR Result")).toBeTruthy();

    // Resolving the earlier in-flight request later must not clobber newer results
    resolveSlow({
      ok: true,
      json: { items: [{ id: 1, capability_key: "stale.item", title: "Stale Item", status: "open" }] },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("OCR Result")).toBeTruthy();
    expect(screen.queryByText("Stale Item")).toBeNull();
  });

  it("renders readable status/reward units, loads credits balance, and paginates capability requests", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/credits/me?limit=1") {
        return { ok: true, json: { balance: 42.5, ledger: [] } };
      }
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            total: 2,
            items: [
              {
                id: 1,
                capability_key: "cap.one",
                title: "First Capability",
                status: "open",
                reward_millicredits: 15000,
                submission_count: 1,
              },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests?limit=30&offset=1") {
        return {
          ok: true,
          json: {
            total: 2,
            items: [
              {
                id: 2,
                capability_key: "cap.two",
                title: "Second Capability",
                status: "fulfilled",
                reward_millicredits: 0,
                submission_count: 0,
              },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/1") {
        return {
          ok: true,
          json: {
            id: 1,
            capability_key: "cap.one",
            title: "First Capability",
            status: "open",
            reward_millicredits: 15000,
            submissions: [
              { id: 11, title: "Verified Impl", verification_status: "passed", verification_score: 95, status: "verified" },
            ],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 7, email: "u@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    expect(await screen.findByText("First Capability")).toBeTruthy();
    expect(screen.getByText("开放悬赏")).toBeTruthy();
    expect(await screen.findByTestId("awf-credits-balance")).toBeTruthy();
    expect(screen.getByTestId("awf-credits-balance").textContent).toBe("积分余额 42.50");

    fireEvent.click(screen.getByText("First Capability"));
    expect(await screen.findByText(/cap\.one.*15 积分/)).toBeTruthy();
    expect(screen.getByText(/验证通过 · 95/)).toBeTruthy();

    const loadMoreBtn = screen.getByRole("button", { name: "加载更多" });
    fireEvent.click(loadMoreBtn);
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests?limit=30&offset=1" });
    });
    expect(await screen.findByText("Second Capability")).toBeTruthy();
    expect(screen.getByText("已达成")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("matches community share ownership by author_id when available", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/community/feed?sort=new") {
        return {
          ok: true,
          json: {
            items: [{ id: 8, title: "My Shared Flow", author_id: 55, author: "Ada" }],
          },
        };
      }
      if (args.path === "/api/community/shares/8") {
        return { ok: true, json: { id: 8, yaml_text: "apiVersion: workflow-wise/v1\nkind: Workflow" } };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 55, email: "ada@example.com" }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "社区" }));
    fireEvent.click(await screen.findByText("My Shared Flow"));
    expect(await screen.findByRole("button", { name: "隐藏发布" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤回发布" })).toBeTruthy();
  });

  it("syncs shared store awfAuth across login/logout and collapses advanced submission options by default", async () => {
    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [{ id: 12, capability_key: "x.cap", title: "Open Cap", status: "open", requester_id: 200 }],
          },
        };
      }
      if (args.path === "/api/capability-requests/12") {
        return {
          ok: true,
          json: { id: 12, capability_key: "x.cap", title: "Open Cap", status: "open", requester_id: 200, submissions: [] },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async (args: { action: string }) => {
      if (args.action === "login") return { ok: true, hasSession: true, userId: 10, email: "shared@example.com" };
      if (args.action === "logout") return { ok: true, hasSession: false };
      return { ok: true, hasSession: false };
    });

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(useStore.getState().awfAuth?.hasSession).toBe(false));

    // Shared store login updates MarketPanel reactively without a local duplicate call
    await useStore.getState().submitAwfAuth({
      action: "login",
      email: "shared@example.com",
      password: "secret",
    });
    expect(await screen.findByText(/shared@example\.com/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Open Cap"));
    const advSummary = await screen.findByText("高级选项（Method / 说明 / Token）");
    expect((advSummary.closest("details") as HTMLDetailsElement).open).toBe(false);

    await useStore.getState().logoutAwfAuth();
    expect(await screen.findByText("提交能力实现需要登录 AWF。")).toBeTruthy();
  });

  it("shows reward/payout hints on submit and select, and runs pre-submit connectivity probe", async () => {
    const awfProxy = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/credits/me?limit=1") {
        return { ok: true, json: { balance: 80, ledger: [] } };
      }
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              { id: 201, capability_key: "cap.other", title: "Other Bounty", status: "open", requester_id: 999, reward_millicredits: 25000 },
              { id: 202, capability_key: "cap.mine", title: "My Bounty", status: "open", requester_id: 100, reward_millicredits: 12000 },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/201") {
        return {
          ok: true,
          json: {
            id: 201,
            capability_key: "cap.other",
            title: "Other Bounty",
            status: "open",
            requester_id: 999,
            reward_millicredits: 25000,
            submissions: [],
          },
        };
      }
      if (args.path === "/api/capability-requests/202") {
        return {
          ok: true,
          json: {
            id: 202,
            capability_key: "cap.mine",
            title: "My Bounty",
            status: "open",
            requester_id: 100,
            reward_millicredits: 12000,
            submissions: [
              { id: 801, title: "Verified Impl", verification_status: "passed", verification_score: 94, status: "verified" },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/201/submissions" && args.method === "POST") {
        return {
          ok: true,
          json: { submission: { id: 901, verification_status: "passed" }, report: { passed: true, score: 94 } },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "me@example.com" }));
    const awfProbeEndpoint = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "ECONNREFUSED" })
      .mockResolvedValueOnce({ ok: true, status: 200, latencyMs: 18 });

    useStore.setState({
      bridge: {
        awfProxy,
        awfAuth,
        awfProbeEndpoint,
      } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Other Bounty"));
    expect((await screen.findByTestId("market-submit-reward-hint")).textContent).toContain("25 积分");

    // Invalid URL is rejected before probe or submission
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "ftp://bad.local" } });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));
    expect((await screen.findByTestId("market-probe-status")).textContent).toBe("请输入有效的 http(s) Endpoint URL");
    expect(awfProbeEndpoint).not.toHaveBeenCalled();

    // Reachability failure on pre-submit probe blocks wasted server submission
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://down.example.com/api" } });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));
    await waitFor(() => expect(awfProbeEndpoint).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId("market-probe-status")).textContent).toContain("连通性检查未通过：ECONNREFUSED");
    expect(awfProxy).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/capability-requests/201/submissions" }),
    );

    // Explicit connectivity test passes, then submit succeeds without redundant probe
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://up.example.com/api" } });
    fireEvent.click(screen.getByTestId("market-probe-endpoint"));
    expect((await screen.findByTestId("market-probe-status")).textContent).toBe("连通正常（HTTP 200 · 18ms）");
    expect(awfProbeEndpoint).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith(
        expect.objectContaining({ path: "/api/capability-requests/201/submissions", method: "POST" }),
      );
    });
    expect(awfProbeEndpoint).toHaveBeenCalledTimes(2);

    // Requester view shows payout hint near select action
    fireEvent.click(screen.getByText("My Bounty"));
    expect((await screen.findByTestId("market-select-reward-hint")).textContent).toContain("12 积分");
  });

  it("allows submission when probe gets 400/422 without sample_payload, sends synthetic body instead of null, and blocks 422 when sample_payload is provided", async () => {
    const awfProxy = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/capability-requests?limit=30") {
        return {
          ok: true,
          json: {
            items: [
              { id: 301, capability_key: "cap.nosample", title: "No Sample Cap", status: "open", requester_id: 999, sample_payload: null },
              { id: 302, capability_key: "cap.withsample", title: "With Sample Cap", status: "open", requester_id: 999, sample_payload: { q: "hello" } },
            ],
          },
        };
      }
      if (args.path === "/api/capability-requests/301") {
        return {
          ok: true,
          json: { id: 301, capability_key: "cap.nosample", title: "No Sample Cap", status: "open", requester_id: 999, sample_payload: null, submissions: [] },
        };
      }
      if (args.path === "/api/capability-requests/302") {
        return {
          ok: true,
          json: { id: 302, capability_key: "cap.withsample", title: "With Sample Cap", status: "open", requester_id: 999, sample_payload: { q: "hello" }, submissions: [] },
        };
      }
      if (args.path === "/api/capability-requests/301/submissions" && args.method === "POST") {
        return { ok: true, json: { submission: { id: 910, verification_status: "passed" }, report: { passed: true, score: 88 } } };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: true, userId: 100, email: "me@example.com" }));
    const awfProbeEndpoint = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 422, latencyMs: 14, error: "HTTP 422" })
      .mockResolvedValueOnce({ ok: false, status: 400, latencyMs: 11, error: "HTTP 400" })
      .mockResolvedValueOnce({ ok: false, status: 422, latencyMs: 12, error: "HTTP 422" });

    useStore.setState({
      bridge: { awfProxy, awfAuth, awfProbeEndpoint } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("No Sample Cap"));
    await waitFor(() => expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests/301" }));

    // 1) Explicit connectivity test gets 422 without sample_payload -> warn status, allows submit without re-probing
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://cap.example.com/nosample" } });
    fireEvent.click(screen.getByTestId("market-probe-endpoint"));

    await waitFor(() => expect(awfProbeEndpoint).toHaveBeenCalledTimes(1));
    expect(awfProbeEndpoint).toHaveBeenNthCalledWith(1, {
      url: "https://cap.example.com/nosample",
      method: "POST",
      body: { capability_key: "cap.nosample", probe: true },
    });
    const probeBanner = await screen.findByTestId("market-probe-status");
    expect(probeBanner.className).toContain("warn");
    expect(probeBanner.textContent).toBe("端点可达（HTTP 422 · 14ms，未配置示例载荷，已放行提交）");

    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith(
        expect.objectContaining({ path: "/api/capability-requests/301/submissions", method: "POST" }),
      );
    });
    expect(awfProbeEndpoint).toHaveBeenCalledTimes(1);

    // 2) Direct submit (without prior probe) getting 400 without sample_payload still proceeds to submit
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://cap.example.com/nosample2" } });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));
    await waitFor(() => expect(awfProbeEndpoint).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(awfProxy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/api/capability-requests/301/submissions",
          method: "POST",
          body: expect.objectContaining({ endpoint_url: "https://cap.example.com/nosample2" }),
        }),
      );
    });

    // 3) When sample_payload IS configured, 422 must still block submission
    fireEvent.click(screen.getByText("With Sample Cap"));
    await waitFor(() => expect(awfProxy).toHaveBeenCalledWith({ path: "/api/capability-requests/302" }));
    fireEvent.change(screen.getByPlaceholderText("https://..."), { target: { value: "https://cap.example.com/withsample" } });
    fireEvent.click(screen.getByRole("button", { name: "提交能力实现" }));

    await waitFor(() => expect(awfProbeEndpoint).toHaveBeenCalledTimes(3));
    expect(awfProbeEndpoint).toHaveBeenNthCalledWith(3, {
      url: "https://cap.example.com/withsample",
      method: "POST",
      body: { q: "hello" },
    });
    const errBanner = await screen.findByTestId("market-probe-status");
    expect(errBanner.className).toContain("err");
    expect(errBanner.textContent).toBe("连通性检查未通过：HTTP 422");
    expect(awfProxy).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/capability-requests/302/submissions" }),
    );
  });

  it("keeps current market tab/selection when toggling login and ignores stale openDetail responses", async () => {
    let resolveSlowDetail!: (r: { ok: boolean; json: unknown }) => void;
    const slowDetailPromise = new Promise<{ ok: boolean; json: unknown }>((resolve) => {
      resolveSlowDetail = resolve;
    });

    const awfProxy = vi.fn(async (args: { path: string }) => {
      if (args.path === "/api/templates") {
        return {
          ok: true,
          json: [
            { id: "slow-tpl", title: "Slow Template" },
            { id: "fast-tpl", title: "Fast Template" },
          ],
        };
      }
      if (args.path === "/api/templates/slow-tpl") {
        return slowDetailPromise;
      }
      if (args.path === "/api/templates/fast-tpl") {
        return {
          ok: true,
          json: {
            yaml_text: "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: fast-tpl\nspec:\n  steps: []\n",
          },
        };
      }
      if (args.path === "/api/capability-market/feed") {
        return {
          ok: true,
          json: {
            items: [{ id: 401, capability_key: "cap.keep", title: "Keep Tab Bounty", status: "open" }],
          },
        };
      }
      return { ok: true, json: { items: [] } };
    });
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: false }));

    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as ReturnType<typeof useStore.getState>["bridge"],
    });

    render(<MarketPanel />);
    await waitFor(() => expect(awfAuth).toHaveBeenCalled());

    // 1) Stale openDetail response from slow-tpl must not overwrite fast-tpl YAML
    fireEvent.click(await screen.findByText("Slow Template"));
    fireEvent.click(screen.getByText("Fast Template"));
    await waitFor(() => {
      const toggle = screen.getByRole("tab", { name: "YAML" });
      fireEvent.click(toggle);
      expect(document.querySelector(".market-yaml")?.textContent).toContain("name: fast-tpl");
    });
    resolveSlowDetail({
      ok: true,
      json: {
        yaml_text: "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: slow-tpl\nspec:\n  steps: []\n",
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector(".market-yaml")?.textContent).toContain("name: fast-tpl");
    expect(document.querySelector(".market-yaml")?.textContent).not.toContain("name: slow-tpl");

    // 2) Toggling login from capability market tab stays on capability market tab and keeps selection
    fireEvent.click(screen.getByRole("button", { name: "能力市场" }));
    fireEvent.click(await screen.findByText("Keep Tab Bounty"));
    fireEvent.click(screen.getByRole("button", { name: "登录以分享 / 获取更多" }));
    expect(screen.getByPlaceholderText("you@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "能力市场" }).className).toContain("active");
    expect(screen.getByText("提交能力实现需要登录 AWF。")).toBeTruthy();
  });
});
