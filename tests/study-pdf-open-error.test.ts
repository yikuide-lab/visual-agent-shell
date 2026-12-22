import { describe, expect, it } from "vitest";
import { friendlyPdfOpenError, PDF_ENCRYPTED_MESSAGE } from "../src/main/pdf-open-error";

describe("friendlyPdfOpenError", () => {
  it("PasswordException → 明确的加密提示", () => {
    const e = friendlyPdfOpenError({ name: "PasswordException", message: "No password given" });
    expect(e.message).toBe(PDF_ENCRYPTED_MESSAGE);
  });
  it("其他错误原样保留", () => {
    const orig = new Error("boom");
    expect(friendlyPdfOpenError(orig)).toBe(orig);
    expect(friendlyPdfOpenError("str").message).toBe("str");
  });
});
