import { describe, expect, it } from "vitest";
import { mimeForPreviewKind, previewKindFromPath } from "../src/shared/output-preview";

describe("output-preview helpers", () => {
  it("previewKindFromPath maps md/html/pdf/image extensions", () => {
    expect(previewKindFromPath("/tmp/a.md")).toBe("markdown");
    expect(previewKindFromPath("report.markdown")).toBe("markdown");
    expect(previewKindFromPath("out.HTML")).toBe("html");
    expect(previewKindFromPath("/x/y.pdf")).toBe("pdf");
    expect(previewKindFromPath("shot.PNG")).toBe("image");
    expect(previewKindFromPath("x.webp")).toBe("image");
    expect(previewKindFromPath("notes.txt")).toBe("markdown");
    expect(previewKindFromPath("notes.text")).toBe("markdown");
    expect(previewKindFromPath("noext")).toBeNull();
  });

  it("mimeForPreviewKind returns sensible MIME types", () => {
    expect(mimeForPreviewKind("markdown")).toContain("markdown");
    expect(mimeForPreviewKind("html")).toContain("html");
    expect(mimeForPreviewKind("pdf")).toBe("application/pdf");
    expect(mimeForPreviewKind("image", "a.png")).toBe("image/png");
    expect(mimeForPreviewKind("image", "a.jpg")).toBe("image/jpeg");
    expect(mimeForPreviewKind("image", "a.svg")).toBe("image/svg+xml");
  });
});
