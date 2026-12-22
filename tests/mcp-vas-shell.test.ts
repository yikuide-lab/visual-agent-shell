import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

describe("mcp-vas-shell", () => {
  it("initialize + tools/list 暴露 arm/reduce/prompt", async () => {
    const child = spawn("node", [path.join(ROOT, "resources", "mcp-vas-shell.mjs")], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("timeout"));
      }, 8000);
      let buf = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("{")) continue;
          out.push(JSON.parse(t));
        }
        if (out.length >= 2) {
          clearTimeout(timer);
          child.kill("SIGKILL");
          resolve();
        }
      });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n",
      );
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n",
      );
    });
    const list = out.find((m) => (m as { id?: number }).id === 2) as {
      result?: { tools?: { name: string }[] };
    };
    const names = (list.result?.tools ?? []).map((t) => t.name);
    expect(names).toEqual([
      "vas_status",
      "vas_list_sessions",
      "vas_arm",
      "vas_reduce",
      "vas_prompt",
      "vas_apply_template",
      "vas_set_focus",
      "vas_apply_patch",
      "vas_set_policy",
    ]);
    for (const required of [
      "vas_apply_template",
      "vas_set_focus",
      "vas_apply_patch",
      "vas_set_policy",
    ]) {
      expect(names).toContain(required);
    }
  });
});
