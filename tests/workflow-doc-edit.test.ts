import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  prepareDocEdit,
  readDocxText,
  stripModelFences,
  textToDocx,
  writeEditedDocument,
} from "../resources/workflow-doc-edit.mjs";

describe("workflow doc edit", () => {
  it("uses upstream step output when suggestions are empty", () => {
    const prepared = prepareDocEdit({
      step: {
        id: "revise",
        type: "doc_edit",
        deps: ["advise"],
        inputs: { document: "第一段。", suggestions: "" },
      },
      stepOutputs: { advise: { text: "把第一段改成第二段。" } },
    });
    expect(prepared.error).toBeUndefined();
    expect(prepared.suggestions).toBe("把第一段改成第二段。");
    expect(prepared.prompt).toContain("第一段。");
    expect(prepared.prompt).toContain("把第一段改成第二段。");
  });

  it("errors when both document and suggestions are missing", () => {
    const prepared = prepareDocEdit({
      step: { id: "revise", type: "doc_edit", inputs: {} },
    });
    expect(prepared.error).toContain("缺少文档内容");
  });

  it("round-trips a minimal docx and writes the revision inside the workspace", () => {
    const buf = textToDocx("原文甲\n原文乙");
    expect(readDocxText(buf)).toBe("原文甲\n原文乙");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-doc-edit-"));
    const written = writeEditedDocument(dir, "notes/draft.docx", "改后甲", "docx");
    expect(written.startsWith(dir)).toBe(true);
    expect(readDocxText(fs.readFileSync(written))).toBe("改后甲");
    expect(() => writeEditedDocument(dir, "../outside.txt", "x", "text")).toThrow(/超出工作区/);
  });

  it("strips a single markdown fence from the model reply", () => {
    expect(stripModelFences("```markdown\n改后正文\n```")).toBe("改后正文");
  });
});
