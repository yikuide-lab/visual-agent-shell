import { describe, expect, it } from "vitest";
import {
  authorFromAwfPayload,
  readWorkflowProvenance,
  stampImportProvenance,
  stampPublishProvenance,
} from "../src/shared/workflow-provenance";

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  uid: d9d8566e-f269-4a0a-a85d-5f202340bf0b
spec:
  steps:
    - id: plan
      type: llm
      prompt: x
`;

describe("authorFromAwfPayload", () => {
  it("reads share author fields", () => {
    expect(
      authorFromAwfPayload({
        author_email: "alice@ex.com",
        author_name: "Alice",
        author_id: 7,
      }),
    ).toEqual({ email: "alice@ex.com", name: "Alice", userId: 7 });
  });

  it("reads catalog owner fields", () => {
    expect(
      authorFromAwfPayload({
        owner_email: "bob@ex.com",
        owner_name: "Bob",
        owner_id: 3,
      }),
    ).toEqual({ email: "bob@ex.com", name: "Bob", userId: 3 });
  });
});

describe("stampImportProvenance / stampPublishProvenance", () => {
  it("marks community author on import", () => {
    const { yaml, stamped } = stampImportProvenance(YAML, {
      kind: "share",
      id: "42",
      author: { email: "alice@ex.com", name: "Alice", userId: 7 },
      at: "2026-10-09T00:00:00.000Z",
    });
    expect(stamped).toBe(true);
    const p = readWorkflowProvenance(yaml);
    expect(p?.imported_from).toEqual({
      kind: "share",
      id: "42",
      author_email: "alice@ex.com",
      author_name: "Alice",
      author_id: 7,
      imported_at: "2026-10-09T00:00:00.000Z",
    });
  });

  it("marks publisher on publish without wiping import mark", () => {
    const imported = stampImportProvenance(YAML, {
      kind: "catalog",
      id: "9",
      author: { email: "src@ex.com" },
      at: "2026-10-01T00:00:00.000Z",
    }).yaml;
    const { yaml, stamped } = stampPublishProvenance(imported, {
      email: "pub@ex.com",
      displayName: "Publisher",
      at: "2026-10-09T12:00:00.000Z",
    });
    expect(stamped).toBe(true);
    const p = readWorkflowProvenance(yaml);
    expect(p?.imported_from?.author_email).toBe("src@ex.com");
    expect(p?.published_by).toEqual({
      email: "pub@ex.com",
      display_name: "Publisher",
      published_at: "2026-10-09T12:00:00.000Z",
    });
  });

  it("skips publish stamp when no identity", () => {
    const r = stampPublishProvenance(YAML, {});
    expect(r.stamped).toBe(false);
    expect(r.yaml).toBe(YAML);
  });
});
