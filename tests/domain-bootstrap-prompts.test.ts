import { describe, expect, it } from "vitest";
import {
  DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE,
  DOMAIN_BOOTSTRAP_PROMPT_TEMPLATES,
  domainBootstrapPromptBatch,
  nextDomainBootstrapPromptOffset,
} from "../src/shared/domain-bootstrap-prompts";

describe("domainBootstrapPromptBatch", () => {
  it("返回固定批次大小且不重复于批内", () => {
    const batch = domainBootstrapPromptBatch(0);
    expect(batch).toHaveLength(DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE);
    expect(new Set(batch).size).toBe(batch.length);
  });

  it("换一批偏移环形前进", () => {
    const a = domainBootstrapPromptBatch(0);
    const next = nextDomainBootstrapPromptOffset(0);
    const b = domainBootstrapPromptBatch(next);
    expect(next).toBe(DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE % DOMAIN_BOOTSTRAP_PROMPT_TEMPLATES.length);
    expect(b[0]).not.toBe(a[0]);
  });
});
