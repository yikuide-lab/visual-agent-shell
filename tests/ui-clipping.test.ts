import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("UI select / input 文本垂直裁切防退化测试", () => {
  const root = path.resolve(__dirname, "..");

  it(".welcome-select 与 .welcome-prompt-input 覆写了 padding 与 line-height，避免 28px 高度下文字被裁", () => {
    const modalsCss = fs.readFileSync(path.join(root, "src/renderer/styles/modals.css"), "utf8");

    // .welcome-select
    const welcomeSelectMatch = modalsCss.match(/\.welcome-select\s*\{([^}]+)\}/);
    expect(welcomeSelectMatch).not.toBeNull();
    const welcomeSelectBody = welcomeSelectMatch![1];
    expect(welcomeSelectBody).toMatch(/height:\s*28px/);
    expect(welcomeSelectBody).toMatch(/padding:\s*0\s+8px/);
    expect(welcomeSelectBody).toMatch(/line-height:\s*1\.25/);

    // .welcome-prompt-input
    const welcomePromptMatch = modalsCss.match(/\.welcome-prompt-input\s*\{([^}]+)\}/);
    expect(welcomePromptMatch).not.toBeNull();
    const welcomePromptBody = welcomePromptMatch![1];
    expect(welcomePromptBody).toMatch(/height:\s*28px/);
    expect(welcomePromptBody).toMatch(/padding:\s*0\s+8px/);

    // .welcome-language
    const welcomeLangMatch = modalsCss.match(/\.welcome-language\s*\{([^}]+)\}/);
    expect(welcomeLangMatch).not.toBeNull();
    const welcomeLangBody = welcomeLangMatch![1];
    expect(welcomeLangBody).toMatch(/height:\s*28px/);
    expect(welcomeLangBody).toMatch(/padding:\s*0\s+8px/);
    expect(welcomeLangBody).toMatch(/line-height:\s*1\.25/);
  });

  it(".asp-chat-meta select/input 覆写了 padding 与 line-height", () => {
    const chatCss = fs.readFileSync(path.join(root, "src/renderer/styles/chat.css"), "utf8");
    const aspChatMetaMatch = chatCss.match(/\.asp-chat-meta\s+input,\s*\.asp-chat-meta\s+select\s*\{([^}]+)\}/);
    expect(aspChatMetaMatch).not.toBeNull();
    const body = aspChatMetaMatch![1];
    expect(body).toMatch(/height:\s*28px/);
    expect(body).toMatch(/padding:\s*0\s+8px/);
    expect(body).toMatch(/line-height:\s*1\.25/);
  });

  it(".cap-filter 覆写了 padding 与 line-height", () => {
    const panelsCss = fs.readFileSync(path.join(root, "src/renderer/styles/panels.css"), "utf8");
    const capFilterMatch = panelsCss.match(/\.cap-filter\s*\{([^}]+)\}/);
    expect(capFilterMatch).not.toBeNull();
    const body = capFilterMatch![1];
    expect(body).toMatch(/height:\s*28px/);
    expect(body).toMatch(/padding:\s*0\s+8px/);

    const tierMatch = panelsCss.match(/\.models-catalog-tier\s*\{([^}]+)\}/);
    expect(tierMatch).not.toBeNull();
    expect(tierMatch![1]).toMatch(/height:\s*28px/);
    expect(tierMatch![1]).toMatch(/line-height:\s*1\.25/);

    const priorityMatch = panelsCss.match(/\.provider-model-priority\s*\{([^}]+)\}/);
    expect(priorityMatch).not.toBeNull();
    expect(priorityMatch![1]).toMatch(/height:\s*28px/);
    expect(priorityMatch![1]).toMatch(/line-height:\s*1\.25/);
  });

  it(".input-sm 与 .select-sm 规范化紧凑高度并提供 line-height 约束", () => {
    const layoutCss = fs.readFileSync(path.join(root, "src/renderer/styles/layout.css"), "utf8");
    const smMatch = layoutCss.match(/\.input-sm,\s*\.select-sm\s*\{([^}]+)\}/);
    expect(smMatch).not.toBeNull();
    const body = smMatch![1];
    expect(body).toMatch(/height:\s*28px/);
    expect(body).toMatch(/padding:\s*0\s+8px/);
    expect(body).toMatch(/line-height:\s*1\.25/);
  });

  it(".sg-filter .input 与 .notifier-row 具备 line-height 约束", () => {
    const workspaceCss = fs.readFileSync(path.join(root, "src/renderer/styles/workspace.css"), "utf8");
    const filterMatch = workspaceCss.match(/\.sg-filter\s+\.input\s*\{([^}]+)\}/);
    expect(filterMatch).not.toBeNull();
    expect(filterMatch![1]).toMatch(/line-height:\s*1\.25/);

    const notifierMatch = workspaceCss.match(/\.notifier-row\s+\.input,\s*\.notifier-row\s+\.select\s*\{([^}]+)\}/);
    expect(notifierMatch).not.toBeNull();
    expect(notifierMatch![1]).toMatch(/line-height:\s*1\.25/);
  });

  it(".starter-capsule-label 与 .starter-menu-label 具备 line-height 约束", () => {
    const workspaceCss = fs.readFileSync(path.join(root, "src/renderer/styles/workspace.css"), "utf8");
    const capsuleMatch = workspaceCss.match(/\.starter-capsule-label\s*\{([^}]+)\}/);
    expect(capsuleMatch).not.toBeNull();
    expect(capsuleMatch![1]).toMatch(/line-height:\s*1\.25/);

    const menuLabelMatch = workspaceCss.match(/\.starter-menu-label\s*\{([^}]+)\}/);
    expect(menuLabelMatch).not.toBeNull();
    expect(menuLabelMatch![1]).toMatch(/line-height:\s*1\.35/);
  });
});
