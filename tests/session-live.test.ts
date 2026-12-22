import { describe, expect, it } from "vitest";
import { emptySession, emptyWorkflow } from "../src/renderer/store";
import { sessionHasLiveWork } from "../src/renderer/session-live";

describe("sessionHasLiveWork", () => {
  it("空闲已结束会话不算运行中", () => {
    const s = emptySession("s1");
    s.busy = false;
    s.turnActive = false;
    expect(sessionHasLiveWork(s)).toBe(false);
  });

  it("对话 busy 或工作流 running 算运行中", () => {
    const busy = emptySession("s2");
    busy.busy = true;
    expect(sessionHasLiveWork(busy)).toBe(true);

    const wf = emptySession("s3");
    wf.workflow = {
      ...emptyWorkflow(),
      runOrder: ["r1"],
      runs: {
        r1: {
          runId: "r1",
          status: "running",
          steps: {},
          order: [],
          shared: {},
          sharedUpdates: 0,
          startedAt: 1,
        },
      },
    };
    expect(sessionHasLiveWork(wf)).toBe(true);
  });
});
