import { describe, expect, it } from "vitest";
import {
  capabilityRewardLabel,
  capabilityStatusLabel,
  formatCapabilityReward,
  mergeCapabilityEntries,
  parseCapabilityMarketFeed,
  parseCapabilityMarketTotal,
} from "../src/shared/awf-capability-market";

describe("awf-capability-market", () => {
  it("parses capability market feed and request list payloads", () => {
    const items = parseCapabilityMarketFeed({
      items: [
        {
          id: 12,
          capability_key: "finance.sec_filing_parser",
          title: "SEC Filing Parser",
          description: "Parse 10-K filings",
          requester_id: 77,
          status: "open",
          reward_millicredits: 15000,
          selection_policy: "auto_best",
          submission_count: 2,
          latest_submission_status: "passed",
          latest_submission_score: 94,
          sample_payload: { ticker: "AAPL" },
        },
        { id: "bad", capability_key: "x" },
        null,
      ],
    });

    expect(items).toEqual([
      {
        id: 12,
        capability_key: "finance.sec_filing_parser",
        title: "SEC Filing Parser",
        description: "Parse 10-K filings",
        requester_id: 77,
        sample_payload: { ticker: "AAPL" },
        status: "open",
        reward_millicredits: 15000,
        selection_policy: "auto_best",
        submission_count: 2,
        latest_submission_status: "passed",
        latest_submission_score: 94,
      },
    ]);
  });

  it("handles empty or non-object payloads gracefully", () => {
    expect(parseCapabilityMarketFeed(null)).toEqual([]);
    expect(parseCapabilityMarketFeed({})).toEqual([]);
    expect(parseCapabilityMarketFeed([])).toEqual([]);
  });

  it("formats millicredit rewards cleanly", () => {
    expect(formatCapabilityReward(0)).toBe("0");
    expect(formatCapabilityReward(undefined)).toBe("0");
    expect(formatCapabilityReward(15000)).toBe("15");
    expect(formatCapabilityReward(2500)).toBe("2.50");
  });

  it("maps status enums and formats reward credits via translator", () => {
    const tr = (k: string) => `[${k}]`;
    expect(capabilityStatusLabel("open", tr)).toBe("[开放悬赏]");
    expect(capabilityStatusLabel("fulfilled", tr)).toBe("[已达成]");
    expect(capabilityStatusLabel("passed", tr)).toBe("[验证通过]");
    expect(capabilityStatusLabel("custom_state", tr)).toBe("custom_state");
    expect(capabilityRewardLabel(0, tr)).toBe("[免费 / 无悬赏]");
    expect(capabilityRewardLabel(15000, tr)).toBe("[{0} 积分]".replace("{0}", "15"));
  });

  it("extracts total and merges paginated entries without duplicates", () => {
    expect(parseCapabilityMarketTotal({ items: [], total: 42 })).toBe(42);
    expect(parseCapabilityMarketTotal({ items: [] })).toBeNull();
    expect(mergeCapabilityEntries([{ id: 1, t: "a" }, { id: 2, t: "b" }], [{ id: 2, t: "dup" }, { id: 3, t: "c" }])).toEqual([
      { id: 1, t: "a" },
      { id: 2, t: "b" },
      { id: 3, t: "c" },
    ]);
  });
});
