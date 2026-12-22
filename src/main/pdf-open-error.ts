/** pdfjs 打开失败 → 对用户友好的错误（密码 PDF 单独说明）。 */
export const PDF_ENCRYPTED_MESSAGE = "PDF 已加密，需要密码；请先解除加密后再研读";

export function friendlyPdfOpenError(err: unknown): Error {
  const name = (err as { name?: string } | null)?.name;
  if (name === "PasswordException") return new Error(PDF_ENCRYPTED_MESSAGE);
  return err instanceof Error ? err : new Error(String(err));
}
