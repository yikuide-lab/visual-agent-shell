/**
 * 研读/科研：论文结构解析、读后卡/综述/假设/实验模板、DOI·arXiv 元数据。
 * 纯函数优先；网络拉取失败时静默回退本地启发式。
 */

export type PaperSection = {
  heading: string;
  level: number;
  text: string;
  /** 近似页/序锚点（无版面模型时用节序） */
  anchor: string;
};

export type PaperStructure = {
  title: string;
  abstract?: string;
  sections: PaperSection[];
  doi?: string;
  arxivId?: string;
  authorsHint?: string;
};

export type ScholarMeta = {
  title?: string;
  authors?: string[];
  year?: string;
  venue?: string;
  doi?: string;
  arxivId?: string;
  abstract?: string;
  url?: string;
  source: "local" | "crossref" | "arxiv";
};

const DOI_RE = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+\b/i;
const ARXIV_RE = /\b(?:arxiv[:\s]*)?(\d{4}\.\d{4,5})(?:v\d+)?\b/i;

export function extractDoi(text: string): string | undefined {
  const m = text.match(DOI_RE);
  return m ? m[0]!.replace(/[.,;]+$/, "") : undefined;
}

export function extractArxivId(text: string): string | undefined {
  const m = text.match(ARXIV_RE);
  return m?.[1];
}

/** 从正文启发式拆章节（Markdown 标题或 ALL-CAPS 行）。 */
export function parsePaperStructure(text: string, fallbackTitle = "untitled"): PaperStructure {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const doi = extractDoi(normalized);
  const arxivId = extractArxivId(normalized);

  const lines = normalized.split("\n");
  let title = fallbackTitle;
  const firstMd = lines.find((l) => /^#\s+\S/.test(l));
  if (firstMd) title = firstMd.replace(/^#\s+/, "").trim().slice(0, 200);
  else {
    const firstNonEmpty = lines.find((l) => l.trim().length > 8);
    if (firstNonEmpty) title = firstNonEmpty.trim().slice(0, 200);
  }

  const abstractMatch = normalized.match(
    /(?:^|\n)(?:#{1,3}\s*)?(?:abstract|摘要)\s*\n+([\s\S]{20,2500}?)(?=\n#{1,3}\s|\n(?:1\.|I\.|INTRODUCTION|引言)\b|$)/i,
  );
  const abstract = abstractMatch?.[1]?.replace(/\s+/g, " ").trim().slice(0, 2000);

  const sections: PaperSection[] = [];
  const parts = normalized.split(/(?=^#{1,3}\s)/m).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      const hm = part.match(/^(#{1,3})\s+(.+)/);
      const heading = hm?.[2]?.trim() || `Section ${i + 1}`;
      const level = hm?.[1]?.length ?? 2;
      const body = part.replace(/^#{1,3}\s+.+\n?/, "").trim();
      if (!body && i === 0) continue;
      sections.push({
        heading: heading.slice(0, 120),
        level,
        text: body.slice(0, 12_000),
        anchor: `s${i}-${slug(heading)}`,
      });
    }
  } else {
    // 无 Markdown 标题：按空行大块切
    const blocks = normalized.split(/\n{2,}/).map((s) => s.trim()).filter((s) => s.length > 40);
    blocks.slice(0, 24).forEach((block, i) => {
      const heading = block.split("\n")[0]!.slice(0, 80) || `Block ${i + 1}`;
      sections.push({
        heading,
        level: 2,
        text: block.slice(0, 12_000),
        anchor: `b${i}`,
      });
    });
  }

  return {
    title,
    ...(abstract ? { abstract } : {}),
    sections,
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
  };
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "sec";
}

export function buildReadingCardDraft(
  structure: PaperStructure,
  meta?: ScholarMeta,
): string {
  const title = meta?.title || structure.title;
  const authors =
    meta?.authors?.join(", ") ||
    structure.authorsHint ||
    "（待填）";
  const idLine = [
    meta?.doi || structure.doi ? `DOI: ${meta?.doi || structure.doi}` : null,
    meta?.arxivId || structure.arxivId ? `arXiv: ${meta?.arxivId || structure.arxivId}` : null,
    meta?.year ? `Year: ${meta.year}` : null,
    meta?.venue ? `Venue: ${meta.venue}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const abstract = meta?.abstract || structure.abstract || "（待填）";
  const outline = structure.sections
    .slice(0, 12)
    .map((s) => `- ${s.heading} (\`${s.anchor}\`)`)
    .join("\n");

  return `# 读后卡 · ${title}

## 文献信息

- 作者：${authors}
${idLine ? `- ${idLine}\n` : ""}
## 摘要要点

${abstract}

## 结构大纲

${outline || "（未解析到章节）"}

## 核心贡献

（待填：本文解决了什么问题？相对先验工作的增量？）

## 方法与证据

（待填：方法概要、关键实验/数据、主要指标）

## 局限与开放问题

（待填）

## 可复现检查

- [ ] 数据/代码是否可得
- [ ] 超参与评估协议是否写清
- [ ] 基线是否公平

## 对我方工作的启发

（待填）
`;
}

export function buildSurveyDraft(title: string, papers: Array<{ title: string; excerpt: string }>): string {
  const rows = papers
    .map((p, i) => {
      const one = p.excerpt.replace(/\s+/g, " ").trim().slice(0, 280);
      return `| ${i + 1} | ${p.title.slice(0, 60)} | ${one || "—"} | （待评） |`;
    })
    .join("\n");
  return `# 综述草稿 · ${title}

## 范围与问题

（待填：综述要回答的核心问题）

## 文献对照

| # | 文献 | 要点 | 评价 |
|---|------|------|------|
${rows || "| — | — | — | — |"}

## 主题地图

（待填：方法族 / 数据设定 / 评价维度）

## 共识与分歧

（待填）

## 空白与下一步

（待填）
`;
}

export function buildHypothesisDraft(title: string, excerpt: string): string {
  const body = excerpt.trim().slice(0, 4000) || "（从文献/会话摘录启发）";
  return `# 假设卡 · ${title}

## 背景摘录

${body}

## 可检验假设

（待填：若 … 则 …，在 … 条件下）

## 自变量 / 因变量

- 自变量：
- 因变量：
- 控制变量：

## 成功判据

（待填：指标与阈值）

## 失败模式

（待填）

## 下一步实验

（待填）

## Beads 任务建议

（确认入库后可一键创建 beads issue；正文仍在知识库）
`;
}

export function buildExperimentDraft(title: string, excerpt: string): string {
  const body = excerpt.trim().slice(0, 4000) || "（实验动机）";
  return `# 实验设计 · ${title}

## 动机

${body}

## 假设引用

（待填：关联假设卡 id / 标题）

## 协议

1. 数据准备
2. 基线
3. 处理组
4. 评估

## 资源与风险

（待填：算力、标注、合规）

## 交付物

- [ ] 原始结果表
- [ ] 图表
- [ ] 失败记录
`;
}

/** 解析用户输入的 DOI / arXiv / URL。 */
export function parseScholarIdentifier(raw: string): { doi?: string; arxivId?: string; url?: string } {
  const s = raw.trim();
  if (!s) return {};
  if (/^https?:\/\//i.test(s)) {
    const doiFromUrl = s.match(/doi\.org\/(10\.\S+)/i)?.[1];
    const arxivFromUrl = s.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i)?.[1];
    return {
      url: s,
      ...(doiFromUrl ? { doi: doiFromUrl.replace(/[.,;]+$/, "") } : {}),
      ...(arxivFromUrl ? { arxivId: arxivFromUrl } : {}),
      ...(!doiFromUrl && !arxivFromUrl
        ? { doi: extractDoi(s), arxivId: extractArxivId(s) }
        : {}),
    };
  }
  if (/^10\.\d{4,9}\//i.test(s)) return { doi: s };
  const arxiv = extractArxivId(s);
  if (arxiv) return { arxivId: arxiv };
  return { doi: extractDoi(s), arxivId: extractArxivId(s) };
}

/**
 * 尝试从 Crossref / arXiv API 拉元数据；失败返回 local 启发式。
 */
export async function resolveScholarMeta(
  opts: { doi?: string; arxivId?: string; localText?: string; titleHint?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ScholarMeta> {
  const local: ScholarMeta = {
    title: opts.titleHint,
    doi: opts.doi || (opts.localText ? extractDoi(opts.localText) : undefined),
    arxivId: opts.arxivId || (opts.localText ? extractArxivId(opts.localText) : undefined),
    abstract: opts.localText ? parsePaperStructure(opts.localText).abstract : undefined,
    source: "local",
  };

  try {
    if (opts.arxivId) {
      const id = opts.arxivId;
      const res = await fetchImpl(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const xml = await res.text();
        const title = xml.match(/<title>([^<]+)<\/title>/g)?.[1]?.replace(/<\/?title>/g, "").replace(/\s+/g, " ").trim();
        const summary = xml.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.replace(/\s+/g, " ").trim();
        const authors = [...xml.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1]!.trim());
        const published = xml.match(/<published>(\d{4})/)?.[1];
        return {
          ...local,
          title: title || local.title,
          abstract: summary || local.abstract,
          authors: authors.length ? authors : undefined,
          year: published,
          arxivId: id,
          url: `https://arxiv.org/abs/${id}`,
          source: "arxiv",
        };
      }
    }
    if (opts.doi) {
      const res = await fetchImpl(`https://api.crossref.org/works/${encodeURIComponent(opts.doi)}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          message?: {
            title?: string[];
            author?: Array<{ given?: string; family?: string }>;
            published?: { "date-parts"?: number[][] };
            "container-title"?: string[];
            abstract?: string;
            URL?: string;
          };
        };
        const msg = json.message;
        const authors = (msg?.author ?? [])
          .map((a) => [a.given, a.family].filter(Boolean).join(" "))
          .filter(Boolean);
        const year = msg?.published?.["date-parts"]?.[0]?.[0];
        return {
          ...local,
          title: msg?.title?.[0] || local.title,
          authors: authors.length ? authors : undefined,
          year: year ? String(year) : undefined,
          venue: msg?.["container-title"]?.[0],
          doi: opts.doi,
          abstract: msg?.abstract?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || local.abstract,
          url: msg?.URL || `https://doi.org/${opts.doi}`,
          source: "crossref",
        };
      }
    }
  } catch {
    /* offline / timeout → local */
  }
  return local;
}

/** 把批注块追加到文档正文（幂等按 anchor+note 哈希防完全重复可后续加强）。 */
export function appendAnnotationBlock(
  body: string,
  args: { anchor: string; note: string; at?: string },
): string {
  const anchor = args.anchor.trim().slice(0, 120) || "unanchored";
  const note = args.note.trim().slice(0, 4000);
  if (!note) return body;
  const stamp = args.at ?? new Date().toISOString();
  const block = `\n\n### 批注 · \`${anchor}\`\n\n> ${stamp}\n\n${note}\n`;
  if (!/^##\s*批注\s*$/m.test(body) && !/^##\s*Annotations\s*$/im.test(body)) {
    return `${body.trimEnd()}\n\n## 批注${block}`;
  }
  return `${body.trimEnd()}${block}`;
}
