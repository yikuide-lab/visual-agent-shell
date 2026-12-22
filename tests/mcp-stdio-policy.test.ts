import { describe, expect, it } from "vitest";
import {
  isAllowedMcpStdioCommand,
  normalizeMcpStdioBasename,
} from "../src/shared/mcp-stdio-policy";

describe("mcp-stdio-policy", () => {
  it("允许常见运行时 basename 与其绝对路径", () => {
    expect(isAllowedMcpStdioCommand("npx")).toBe(true);
    expect(isAllowedMcpStdioCommand("node")).toBe(true);
    expect(isAllowedMcpStdioCommand("/usr/bin/npx")).toBe(true);
    expect(isAllowedMcpStdioCommand("/home/u/.local/bin/uvx")).toBe(true);
    expect(normalizeMcpStdioBasename("/Tools/node.exe")).toBe("node");
  });

  it("拒绝任意二进制、shell 与元字符", () => {
    expect(isAllowedMcpStdioCommand("malware")).toBe(false);
    expect(isAllowedMcpStdioCommand("/tmp/evil")).toBe(false);
    expect(isAllowedMcpStdioCommand("bash")).toBe(false);
    expect(isAllowedMcpStdioCommand("sh")).toBe(false);
    expect(isAllowedMcpStdioCommand("npx; id")).toBe(false);
    expect(isAllowedMcpStdioCommand("npx && id")).toBe(false);
    expect(isAllowedMcpStdioCommand("")).toBe(false);
  });
});
