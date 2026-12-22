// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import {
  httpErrorStatus,
  readHttpBody,
  safeTokenEqual,
} from "../src/main/http-security";

function request(chunks: Buffer[]): IncomingMessage {
  return Readable.from(chunks) as IncomingMessage;
}

describe("readHttpBody", () => {
  it("按 UTF-8 读取完整请求体", async () => {
    const req = request([Buffer.from("你"), Buffer.from("好")]);
    await expect(readHttpBody(req)).resolves.toBe("你好");
  });

  it("超限停止累积并返回 413", async () => {
    const req = request([Buffer.alloc(6, 97), Buffer.alloc(6, 98)]);
    await expect(readHttpBody(req, 10)).rejects.toMatchObject({ statusCode: 413 });
  });
});

describe("safeTokenEqual / httpErrorStatus", () => {
  it("只接受非空且完全一致的令牌", () => {
    expect(safeTokenEqual("secret", "secret")).toBe(true);
    expect(safeTokenEqual("secret", "secres")).toBe(false);
    expect(safeTokenEqual("secret", "secret-longer")).toBe(false);
    expect(safeTokenEqual("", "")).toBe(false);
  });

  it("只采用有效的 HTTP 错误状态", () => {
    expect(httpErrorStatus(Object.assign(new Error("large"), { statusCode: 413 }))).toBe(413);
    expect(httpErrorStatus(new Error("plain"), 400)).toBe(400);
    expect(httpErrorStatus(Object.assign(new Error("bad"), { statusCode: 200 }))).toBe(500);
  });
});
