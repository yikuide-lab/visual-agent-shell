#!/usr/bin/env node
/**
 * Mock Gemini/Qwen agent — `gemini -p/--prompt` 演示内核（一次性进程）。
 * 从 argv 取 --prompt 值，输出 --output-format json 形状 {"response": "..."}。
 * 经 node 运行（resources/）。
 */
const argv = process.argv.slice(2);
const idx = argv.indexOf("--prompt");
const prompt = idx >= 0 ? argv[idx + 1] : "";
process.stdout.write(
  JSON.stringify({ response: `已收到：${String(prompt).slice(0, 50)}`, stats: {} }) + "\n",
);
process.exit(0);
