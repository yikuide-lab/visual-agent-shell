import { describe, expect, it } from "vitest";
import { aggregateWorkflowUsage, summarizeTranscriptRun } from "../src/shared/workflow-usage-stats";

describe("workflow usage stats", () => {
  it("aggregates completed and failed runs by workflowName", () => {
    const a = summarizeTranscriptRun([
      { type: "run.start", ts: "2026-10-01T00:00:00Z", data: { workflowName: "review" } },
      { type: "run.complete", ts: "2026-10-01T00:00:02Z", data: { status: "completed" } },
    ]);
    const b = summarizeTranscriptRun([
      { type: "run.start", ts: "2026-10-01T01:00:00Z", data: { workflowName: "review" } },
      { type: "run.fail", ts: "2026-10-01T01:00:05Z" },
    ]);
    const c = summarizeTranscriptRun([
      { type: "run.start", ts: "2026-10-01T02:00:00Z", data: { workflowName: "other" } },
      { type: "run.abort", ts: "2026-10-01T02:00:01Z" },
    ]);
    expect(a?.outcome).toBe("completed");
    expect(b?.outcome).toBe("failed");
    const rows = aggregateWorkflowUsage([a!, b!, c!]);
    expect(rows[0]?.workflowName).toBe("other");
    const review = rows.find((r) => r.workflowName === "review");
    expect(review?.runs).toBe(2);
    expect(review?.completed).toBe(1);
    expect(review?.failed).toBe(1);
    expect(review?.totalDurationMs).toBe(7000);
  });

  it("ignores transcripts without workflowName", () => {
    expect(summarizeTranscriptRun([{ type: "dispatch.settle", ts: "2026-10-01T00:00:00Z" }])).toBeNull();
  });
});
