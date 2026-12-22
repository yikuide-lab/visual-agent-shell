import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LANGUAGES,
  allDictionaries,
  DICTIONARY_NAMES,
  noticePrefixSources,
  translate,
  translateNotice,
  translationKeys,
} from "../src/renderer/i18n";
import { mainMessageTranslations, mainParamNotices } from "../src/renderer/i18n-main";
import { mapUiLanguage, UI_LANGUAGES } from "../src/shared/settings";

/** 除简体中文（源语言）外的全部界面语言。 */
const TRANSLATED = LANGUAGES.map((l) => l.id).filter((id) => id !== "zh-CN");
const RENDERER_ROOT = fileURLToPath(new URL("../src/renderer", import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith("i18n.ts")) out.push(full);
  }
  return out;
}

/** 去掉注释，避免把注释里的中文说明误判成界面文案。 */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let inString: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += next;
        i += 2;
        continue;
      }
      if (c === inString) inString = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inString = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

const HAN = /[\u4e00-\u9fff]/;

/** 源码字面量解转义：测试按源码文本取 key，需与运行时字符串（\n 等为真实字符）对齐。 */
function decodeLiteralEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));
}
const LITERAL_CALL = /\b(?:t|tr|tt|translate)\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;

/** 收集字面量 t()/tr("…") 调用的 key → 使用它的文件列表。 */
function collectLiteralKeys(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const file of sourceFiles(RENDERER_ROOT)) {
    const src = stripComments(fs.readFileSync(file, "utf8"));
    LITERAL_CALL.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LITERAL_CALL.exec(src)) !== null) {
      const key = decodeLiteralEscapes(m[2]);
      if (key.includes("${")) continue; // 模板拼接的动态文案不在此列
      if (!HAN.test(key)) continue;
      const files = used.get(key) ?? [];
      if (!files.includes(path.basename(file))) files.push(path.basename(file));
      used.set(key, files);
    }
  }
  return used;
}

/**
 * 动态 key（`t(label)` 这类变量入参）静态扫描取不到，登记其来源容器：
 * - App.tsx 工作流主视图页签 label 来自内联数组
 * - SettingsModal.tsx 的 NAV 分组/条目（label + desc）
 * - SettingsModal.tsx → 设置 Agent 区：t(k.label) / t(k.hint) 取自 shared/kernels.ts
 * 新增这类写法时请在此补一行，否则漏翻不会被测试捕获。
 */
const DYNAMIC_T_KEYS = [
  "项目库",
  "设计",
  "运行",
  "市场",
  "节点配置",
  "协作",
  "总览",
  "安装与自定义",
  "套餐绑定",
  "能力画像",
  "业界对照",
  "诊断",
  "内核中心",
  // SurfaceRegionControl：区域按钮 label 来自 REGION_LABELS 映射
  "展示区域",
  "全屏",
  "左侧停靠",
  "居中浮层",
  "右侧停靠",
  // awf-capability-market.ts：能力市场状态与悬赏格式化（动态传给 t()）
  "开放悬赏",
  "匹配中",
  "已匹配",
  "已达成",
  "已取消",
  "已过期",
  "验证中",
  "验证通过",
  "验证未通过",
  "已选定",
  "已验证",
  "已拒绝",
  "已提交",
  "免费 / 无悬赏",
  "{0} 积分",
  // WorkspaceSection：存储分类 label 来自主进程 workspace-stats.ts（渲染处 t(cat.label)）
  "会话归档",
  "检查点",
  "审计日志",
  "回收站",
  // 设置 → 内核：常用参数模板（shared/kernels.ts argPresets，渲染处 t(p.label)）
  "自动批准全部操作（--yolo）",
  "跳过权限确认（--dangerously-skip-permissions）",
  "全自动模式（--full-auto）",
  "只读沙箱（--sandbox read-only）",
  "工作区可写沙箱（--sandbox workspace-write）",
  "沙箱模式（--sandbox）",
  "调试输出（--debug）",
  // 设置 → Agent（内核）：行内 label 与未安装内核的安装提示
  "Workflow（VAS 引擎）",
  "安装 DeepSeek Harness CLI（bin: dsh）后重启本应用",
  "uv tool install --python 3.13 kimi-cli，参考 https://moonshotai.github.io/kimi-code/",
  "VAS 内嵌引擎：workflow-wise/v1 真实执行面（DAG/门禁/子流程/transcript），无需 dsh CLI",
  "直连模型",
  "不启动 CLI 内核：直接调用「模型与套餐」里的 provider/model，纯对话无工具。需至少配置一个已启用套餐。",
  "npm install -g @anthropic-ai/claude-code（国内套餐经「模型与套餐」路由）",
  "npm install -g @openai/codex（套餐经 OPENAI_BASE_URL 路由，见「模型与套餐」）",
  "npm install -g @google/gemini-cli（单轮模式；套餐路由支持有限，见文档）",
  "npm install -g @qwen-code/qwen-code（OpenAI 兼容 env 路由，见「模型与套餐」）",
  "安装 Google Antigravity CLI（bin: agy），参考 https://antigravity.google",
  "curl https://cursor.com/install -fsS | bash（bin: cursor-agent）",
  // 设置 → Capabilities：Provider 模板名与 key 提示（shared/providers.ts，经 t(e.name)/t(tp.name) 展示）
  "GLM Coding Plan（智谱 z.cn 套餐）",
  "BigModel API（智谱按量付费）",
  "Z.ai Coding Plan（智谱海外）",
  "Kimi for Coding（月之暗面套餐）",
  "DeepSeek API（Anthropic 端点）",
  "DeepSeek API（OpenAI 端点）",
  "MiMo Token Plan（小米，Anthropic 端点）",
  "MiMo Token Plan（小米，OpenAI 端点）",
  "OpenCode Go（Anthropic 端点）",
  "OpenCode Go（OpenAI 端点）",
  "自定义（迁移）",
  // workflow/dashboard 动态键：Run 状态表（WorkflowPanel 渲染处 t()）与对比维度表（ComparisonRadar）
  "待运行",
  "已完成",
  "已取消",
  "等待审批",
  "上下文工程",
  "会话恢复",
  "回滚/检查点",
  "权限/沙箱",
  "编排/子代理",
  "扩展性",
  "生态/社区",
  "隐私透明",
  // 权限模式 / 会话片段 / live-validate（模块表与引擎合成消息，渲染处 t()）
  "默认（请求时弹窗）",
  "自动接受编辑",
  "只读（拒绝写入）",
  "提问",
  "思考",
  "回复",
  "读取",
  "执行",
  "拉取",
  "YAML 为空",
  "根节点必须是对象",
  // slash 命令描述（SLASH_COMMANDS 表，t(c.desc) 动态取值）
  "压缩上下文（将对话历史精简为执行摘要）",
  "添加文件上下文（同 📎 按钮）",
  "查看上下文用量与模型信息",
  "清空当前输入框与附件",
  "导出会话为 Markdown 文件",
  "导出会话为 HTML 文件",
  "回滚到之前的检查点（含变更预览）",
  "新建会话 (⌘N)",
  "切换模型",
  "复制当前会话为新会话",
  "切换会话权限模式（默认/自动接受/只读）",
  "打开驾驶舱 (⌘D)",
  "打开设置 (⌘,)",
  "打开项目笔记",
  "打开文件面板 (⌘B)",
  "查看内核调试日志 (⌘J)",
  "打开内置终端（当前项目目录；⌘`）",
  "打开工作流市场（AWF 模板）",
  "打开工作流选择（与对话模式二选一）",
  "A/B 对照（同一提示双内核并行）",
  "AI 健康检查（分析当前工作区状态）",
  "显示所有可用命令",
  "bigmodel.cn 的 API Key",
  "tp- 开头的 Token Plan Key",
  "OPENCODE_API_KEY（Go/Zen 共用）",
  // MorphToolbar 模块名（t(LABELS[m])）与 slash 描述（t(c.desc)）
  "聊天",
  "设计器",
  "执行器",
  "社区",
  "ASP 对话",
  "提出形态武装建议（需确认，不静默应用）",
  "提出策略变更建议（权限模式等，需确认）",
  // 领域目录：t(d.title) / t(p.title)（内置 catalog 的 title 即源文案）；延迟类别标签亦为动态渲染
  "通用",
  "编码",
  "评审",
  "分析",
  "写作",
  "软件开发",
  "代码评审",
  "代码分析",
  "发布说明",
  "实时响应",
  "均衡",
  "深度思考",
  // 路由建议理由：renderReasonParts(parts, t) 按片段模板做动态 t()，模板即源文案
  "；",
  "套餐意愿：优先匹配",
  "套餐意愿：规避该能力/领域",
  "套餐意愿：倾向 {0} 档",
  "套餐优先级 {0}",
  "模型优先级 {0}",
  "匹配{0}档",
  "未指定类别，按默认{0}档",
  "{0}模型中健康度最高",
  "难度 {0}→{1}档",
  "难度 {0} 无类别提示，回落到 {1}→{2}档",
  "本机没有可用的{0}档模型，回落到{1}档",
  "价格档偏高，深度任务成本敏感时留意",
  "该套餐含深度思考档，成本主要在思考时长",
  // L1 回落提示：proposal.noticeParts 片段模板（动态 t()）
  "L1 建议无有效绑定，已回落 L0 规则建议",
  "L1 协助不可用，已回落 L0 规则建议",
  "L1 失败（{0}），已回落 L0 规则建议",
  // 预检诊断：物理阶段模板（renderReasonParts 动态填充）+ 概念阶段静态文案（t(issue.message)）
  "能力「{0}」未绑定模型路由（role={1}）。已绑定：",
  "能力「{0}」未绑定模型路由（role 未写）。已绑定：",
  "{0}→{1}",
  "步骤 role「{0}」未绑定模型，当前回落到能力「{1}」→ {2}",
  "YAML 为空",
  "根节点必须是对象",
  // 预检「已绑定」为空时的可本地化标签
  "无",
  // 引擎概念阶段校验（workflow-engine-messages → messageParts）
  "必须填写名称",
  "llm 步骤需要填写 prompt",
  "找不到依赖「{0}」",
  "引擎校验：{0}",
];

/**
 * 按花括号配平切出每套词典里的语言块（行锚头会误切多词典文件）。
 * 用于检测「同一对象字面量里重复键」——这种重复 esbuild 只告警、JS 静默取后者，
 * 且 translationKeys 去重后看不出来，是既有冲突用例覆盖不到的盲区。
 */
function dictionaryLanguageBlocks(src: string): Array<{ lang: string; body: string }> {
  const out: Array<{ lang: string; body: string }> = [];
  const marks = [...src.matchAll(/^ {2}(?:"([a-zA-Z-]+)"|([a-zA-Z]+)): \{$/gm)];
  for (const m of marks) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let i = start;
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === '"' || c === "'") {
        const quote = c;
        i += 1;
        while (i < src.length && src[i] !== quote) {
          if (src[i] === "\\") i += 1;
          i += 1;
        }
      }
      i += 1;
    }
    out.push({ lang: m[1] ?? m[2] ?? "?", body: src.slice(start, i - 1) });
  }
  return out;
}

function navBlockKeys(): string[] {
  const src = fs.readFileSync(path.join(RENDERER_ROOT, "components", "SettingsModal.tsx"), "utf8");
  const block = src.match(/const NAV[\s\S]*?\n\];/);
  if (!block) return [];
  return [...block[0].matchAll(/"((?:\\.|[^"\\])*[\u4e00-\u9fff](?:\\.|[^"\\])*)"/g)].map((m) => m[1]);
}

describe("renderer localization", () => {
  it("exposes all requested languages and translates core navigation labels", () => {
    expect(LANGUAGES.map((language) => language.id)).toEqual([
      "en", "zh-CN", "zh-TW", "fr", "de", "es", "ko", "ja",
    ]);
    for (const language of LANGUAGES) {
      const workflow = translate(language.id, "工作流");
      expect(workflow.length).toBeGreaterThan(0);
      if (language.id !== "zh-CN") expect(workflow).not.toBe("工作流");
    }
  });

  it("keeps the Simplified Chinese source copy as the default fallback", () => {
    expect(translate("zh-CN", "开始会话")).toBe("开始会话");
    expect(translate("en", "unknown source copy")).toBe("unknown source copy");
  });

  it("localizes session/history labels and app-notice templates", () => {
    expect(translate("fr", "会话与历史")).toBe("Sessions et historique");
    expect(translateNotice("en", "会话已导出为 Markdown")).toBe("Session exported as Markdown");
    expect(translateNotice("en", "会话已导出为 HTML")).toBe("Session exported as HTML");
    expect(translateNotice("en", "已导出为 HTML")).toBe("Exported as HTML");
    expect(translateNotice("ja", "创建会话失败：Network error")).toBe("セッションの作成に失敗しました：Network error");
    expect(translateNotice("en", "provider-specific runtime detail")).toBe("provider-specific runtime detail");
    // 各语言的失败前缀必须与 en 一致（历史上除 en 外只覆盖 11/15 条）
    expect(translateNotice("fr", "安装失败：boom")).toBe("Échec de l'installation : boom");
    expect(translateNotice("zh-TW", "卸载失败：boom")).toBe("解除安裝失敗：boom");
  });

  it("keeps every dictionary's key set identical across languages", () => {
    const enKeys = new Set(translationKeys("en"));
    expect(enKeys.size).toBeGreaterThan(300);
    for (const lang of TRANSLATED) {
      const keys = translationKeys(lang);
      const extra = keys.filter((key) => !enKeys.has(key));
      const missing = [...enKeys].filter((key) => !keys.includes(key));
      expect({ lang, extra, missing }).toEqual({ lang, extra: [], missing: [] });
    }
  });

  it("translates every literal t()/tr() call site", () => {
    const used = collectLiteralKeys();
    expect(used.size).toBeGreaterThan(100); // 扫描失效时立刻暴露，而不是静默通过
    const enKeys = new Set(translationKeys("en"));
    const missing = [...used].filter(([key]) => !enKeys.has(key));
    expect(missing.map(([key, files]) => `${key} (${files.join(", ")})`)).toEqual([]);
  });

  it("translates dynamic t() keys (App tabs + Settings nav)", () => {
    const nav = navBlockKeys();
    expect(nav.length).toBeGreaterThan(10); // NAV 结构改动/正则失效时暴露
    const enKeys = new Set(translationKeys("en"));
    const missing = [...DYNAMIC_T_KEYS, ...nav].filter((key) => !enKeys.has(key));
    expect(missing).toEqual([]);
  });

  /**
   * 同一对象字面量内的重复键：esbuild 只告警、JS 静默取后者，translationKeys 去重后
   * 也看不出来（跨词典冲突用例覆盖不到）。补词条时插错语言块就会踩到。
   */
  it("每套词典的语言块内不出现重复键", () => {
    const files = fs
      .readdirSync(RENDERER_ROOT)
      .filter((name) => /^i18n.*\.ts$/.test(name))
      .sort();
    expect(files.length).toBeGreaterThan(3); // 扫描失效时暴露
    const dups: string[] = [];
    for (const name of files) {
      const src = fs.readFileSync(path.join(RENDERER_ROOT, name), "utf8");
      for (const { lang, body } of dictionaryLanguageBlocks(src)) {
        const counts = new Map<string, number>();
        for (const m of body.matchAll(/"((?:\\.|[^"\\])*)":/g)) {
          counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
        }
        for (const [key, n] of counts) {
          if (n > 1) dups.push(`${name}[${lang}] ${key} ×${n}`);
        }
      }
    }
    expect(dups).toEqual([]);
  });

  it("covers the same notice prefixes in every language (built-in + i18n-groups)", () => {
    const base = noticePrefixSources("en");
    expect(base.length).toBeGreaterThanOrEqual(39); // 15 内置 + 24 分组；扫描/登记失效时暴露
    for (const lang of TRANSLATED) expect(noticePrefixSources(lang)).toEqual(base);
  });

  /**
   * 收集渲染端字面量通知里的「……：」前缀（pushAppNotice 目前仅 store.ts 调用，但按全目录扫描防回归）。
   * 与 noticePrefixSources("en") 对拍：新增通知前缀必须登记到内置表或 i18n-groups/*，
   * 否则非中文界面会漏出中文前缀。动态前缀（${} 在：之前）无法静态覆盖，会跳过。
   */
  function collectNoticePrefixLiterals(): string[] {
    const out = new Set<string>();
    for (const file of sourceFiles(RENDERER_ROOT)) {
      const src = stripComments(fs.readFileSync(file, "utf8"));
      let from = 0;
      for (;;) {
        const idx = src.indexOf("pushAppNotice(", from);
        if (idx < 0) break;
        const open = idx + "pushAppNotice(".length - 1;
        let depth = 0;
        let quote: string | null = null;
        let i = open;
        for (; i < src.length; i += 1) {
          const c = src[i]!;
          if (quote) {
            if (c === "\\") {
              i += 1;
              continue;
            }
            if (c === quote) quote = null;
            continue;
          }
          if (c === '"' || c === "'" || c === "`") quote = c;
          else if (c === "(" || c === "[" || c === "{") depth += 1;
          else if (c === ")" || c === "]" || c === "}") {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        const span = src.slice(open + 1, i);
        const litRe = /(["'`])((?:\\.|(?!\1).)*)\1/gs;
        let m: RegExpExecArray | null;
        while ((m = litRe.exec(span)) !== null) {
          const pm = m[2]!.match(/^[^${}`]*[\u4e00-\u9fff][^${}`]*：/);
          if (pm) out.add(pm[0]);
        }
        from = i + 1;
      }
    }
    return [...out];
  }

  it("covers every literal pushAppNotice prefix (built-in noticePrefixes + i18n-groups)", () => {
    const prefixes = collectNoticePrefixLiterals();
    expect(prefixes.length).toBeGreaterThanOrEqual(39); // 扫描失效时立刻暴露，而不是静默通过
    const covered = new Set(noticePrefixSources("en"));
    expect(prefixes.filter((p) => !covered.has(p))).toEqual([]);
  });

  it("translates i18n-group notice prefixes (spot checks)", () => {
    expect(translateNotice("en", "回滚失败：boom")).toBe("Rewind failed: boom");
    expect(translateNotice("ja", "内置终端不可用：vca 未注入")).toBe("内蔵ターミナルを利用できません：vca 未注入");
    expect(translateNotice("de", "Skill 已保存：/tmp/x")).toBe("Skill gespeichert: /tmp/x");
    expect(translateNotice("zh-CN", "插件已安装：demo")).toBe("插件已安装：demo"); // 源语言直通
  });

  it("never leaves untranslated Chinese in fr/de/es/ko notice prefixes", () => {
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const leaked = noticePrefixSources(lang).filter((source) => HAN.test(translateNotice(lang, source)));
      expect({ lang, leaked }).toEqual({ lang, leaked: [] });
    }
  });

  it("never leaves untranslated Chinese in the fr/de/es/ko copy", () => {
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const untranslated = translationKeys(lang).filter((key) => HAN.test(translate(lang, key)));
      expect({ lang, untranslated }).toEqual({ lang, untranslated: [] });
    }
  });

  it("maps the system locale onto a supported UI language", () => {
    expect(mapUiLanguage("en-US")).toBe("en");
    expect(mapUiLanguage("zh-Hans-CN")).toBe("zh-CN");
    expect(mapUiLanguage("zh-TW")).toBe("zh-TW");
    expect(mapUiLanguage("zh-HK")).toBe("zh-TW");
    expect(mapUiLanguage("fr")).toBe("fr");
    expect(mapUiLanguage("de-AT")).toBe("de");
    expect(mapUiLanguage("ko-KR")).toBe("ko");
    expect(mapUiLanguage("ja")).toBe("ja");
    expect(mapUiLanguage("ru-RU")).toBeNull();
    expect(mapUiLanguage(undefined)).toBeNull();
    for (const lang of UI_LANGUAGES) expect(mapUiLanguage(lang)).toBe(lang);
  });

  it("never resolves one key to two different translations (flat-key collisions)", () => {
    // translate() 按固定顺序链式查找；同 key 不同 en 译文 = 后登记词典被静默遮蔽，
    // 某处调用点必然取错译文。同义必须换唯一键。
    const seen = new Map<string, { dict: string; value: string }[]>();
    allDictionaries().forEach((d, idx) => {
      const dict = DICTIONARY_NAMES[idx] ?? `#${idx}`;
      for (const [key, value] of Object.entries(d.en ?? {})) {
        const arr = seen.get(key) ?? [];
        arr.push({ dict, value });
        seen.set(key, arr);
      }
    });
    const collisions: string[] = [];
    for (const [key, entries] of seen) {
      if (entries.length > 1 && new Set(entries.map((e) => e.value)).size > 1) {
        collisions.push(`${key} :: ${entries.map((e) => `${e.dict}=${e.value}`).join(" | ")}`);
      }
    }
    expect(collisions).toEqual([]);
  });

  it("keeps the ulz new keys reachable and Han-free in fr/de/es/ko", () => {
    // 改键后的唯一键必须有 8 语言词条（键集一致由 translationKeys 用例覆盖，这里防漏改调用点）
    const newKeys = [
      "个会话", "内核（命令面板）", "文件面板菜单", "选择项目目录（命令）",
      "项目（侧栏）", "项目（面板行）",
      "暂无项目或全局工作流",
      // 「欢迎默认模型…」已从启动面移除（无模型表时不占位），不再要求调用点
    ];
    const en = new Set(translationKeys("en"));
    expect(newKeys.filter((k) => !en.has(k))).toEqual([]);
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const leaked = newKeys.filter((k) => HAN.test(translate(lang, k)));
      expect({ lang, leaked }).toEqual({ lang, leaked: [] });
    }
    // 调用点侧：新键必须真的被 t()/tr() 用到（防词典孤儿）
    const rendererSrc = sourceFiles(RENDERER_ROOT)
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
    const orphan = newKeys.filter((k) => !new RegExp(`(t|tr|tt)\\(\\s*"${k}"`).test(rendererSrc));
    expect(orphan).toEqual([]);
  });
});

/** 主进程消息提取（与生成器同规则）：throw new Error / error: 返回 / notify 消息。 */
const MAIN_ROOT = fileURLToPath(new URL("../src/main", import.meta.url));
const LIT_RE = /(["'`])((?:\\.|(?!\1).)*)\1/g;
const HAN_ANY = /[\u4e00-\u9fff]/;

/** `${...}` → `{n}`（括号深度感知，嵌套模板合并为单参数）。 */
function toParamTemplate(msg: string): string {
  let out = "";
  let i = 0;
  let n = 0;
  while (i < msg.length) {
    if (msg.startsWith("${", i)) {
      let depth = 1;
      let j = i + 2;
      while (j < msg.length && depth > 0) {
        if (msg.startsWith("${", j)) {
          depth += 1;
          j += 2;
          continue;
        }
        if (msg[j] === "{") depth += 1;
        else if (msg[j] === "}") depth -= 1;
        j += 1;
      }
      out += `{${n}}`;
      n += 1;
      i = j;
    } else {
      out += msg[i];
      i += 1;
    }
  }
  return out;
}

function collectMainMessages(): { statics: Set<string>; templates: Set<string> } {
  const statics = new Set<string>();
  const templates = new Set<string>();
  const add = (msg: string): void => {
    if (!HAN_ANY.test(msg)) return;
    if (msg.includes("${")) templates.add(toParamTemplate(msg));
    else statics.add(msg);
  };
  const walk = (dir: string): string[] => {
    const res: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) res.push(...walk(full));
      else if (e.name.endsWith(".ts")) res.push(full);
    }
    return res;
  };
  for (const file of walk(MAIN_ROOT)) {
    const src = fs.readFileSync(file, "utf8");
    for (const line of src.split("\n")) {
      for (const prefix of ["throw new Error(", "error: "]) {
        const idx = line.indexOf(prefix);
        if (idx < 0) continue;
        LIT_RE.lastIndex = idx + prefix.length;
        const m = LIT_RE.exec(line);
        if (m && m.index === idx + prefix.length) add(m[2]);
      }
    }
    for (const m of src.matchAll(/type:\s*"notify"[\s\S]{0,500}?message:\s*(["'`])((?:\\.|(?!\1).)*)\1/g)) {
      add(m[2]);
    }
  }
  return { statics, templates };
}

describe("main-process messages reach the UI in every language (re8)", () => {
  it("registers every static and parameterized message from src/main", () => {
    const { statics, templates } = collectMainMessages();
    expect(statics.size).toBeGreaterThanOrEqual(100); // 扫描失效时立刻暴露
    expect(templates.size).toBeGreaterThanOrEqual(50);
    const dict = mainMessageTranslations.en ?? {};
    const missingStatic = [...statics].filter((k) => !dict[k]);
    const registered = new Set((mainParamNotices.en ?? []).map(([src]) => src));
    const missingTpl = [...templates].filter((k) => !registered.has(k));
    expect(missingStatic.map((k) => `static: ${k}`)).toEqual([]);
    expect(missingTpl.map((k) => `template: ${k}`)).toEqual([]);
  });

  it("keeps template sources identical and translations Han-free across languages", () => {
    const en = mainParamNotices.en ?? [];
    for (const lang of TRANSLATED) {
      const groups = mainParamNotices[lang] ?? [];
      expect(groups.map(([s]) => s)).toEqual(en.map(([s]) => s));
    }
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const leaked: string[] = [];
      for (const [k, v] of Object.entries(mainMessageTranslations[lang] ?? {})) {
        if (HAN.test(v)) leaked.push(`msg ${k}`);
      }
      for (const [, v] of mainParamNotices[lang] ?? []) {
        if (HAN.test(v)) leaked.push(`tpl ${v}`);
      }
      expect({ lang, leaked }).toEqual({ lang, leaked: [] });
    }
  });

  it("translates fs-guard / composed / parameterized main messages (spot checks)", () => {
    expect(translateNotice("en", "拒绝访问会话目录之外的路径: /tmp/x")).toBe(
      "Access outside the session directory denied: /tmp/x",
    );
    expect(translateNotice("ja", "目录不存在: /tmp/x")).toBe("ディレクトリが存在しません：/tmp/x");
    // 合成消息：英译头 + 主进程中文尾（前缀/切尾递归解开）
    expect(translateNotice("en", "Failed to save: 模板不存在: demo")).toBe(
      "Failed to save: Template not found: demo",
    );
    // 参数首置模板
    expect(translateNotice("en", "pi 参数必须是字符串数组")).toBe(
      "pi arguments must be an array of strings",
    );
    expect(translateNotice("en", "路径不能为空")).toBe("Path cannot be empty");
  });
});
