import { describe, expect, it } from "vitest";
import {
  buildKnowledgePackV1,
  isStudyRelatedDocument,
  sanitizeExportSourcePath,
  selectStudyPackSources,
  validateKnowledgePackV1,
  KNOWLEDGE_PACK_FORMAT,
} from "../src/shared/knowledge-pack";
import { sanitizeTeamCatalog } from "../src/main/knowledge-store";
import type { KnowledgeChunk, KnowledgeDocument } from "../src/shared/knowledge";
import {
  knowledgePackDownloadUrl,
  parseKnowledgePackList,
  publishKnowledgePackToAwf,
} from "../src/shared/awf-knowledge-publish";

const paperDoc: KnowledgeDocument = {
  id: "paper-card-abc",
  scope: "project",
  title: "Reading card",
  sourcePath: "/home/me/secret/paper.pdf",
  tags: ["paper", "reading-card"],
  mtime: 1,
  category: "paper",
  domain: "research",
  summary: "notes",
};

const otherDoc: KnowledgeDocument = {
  id: "note-1",
  scope: "project",
  title: "Ops note",
  sourcePath: "notes/ops.md",
  tags: ["ops"],
  mtime: 2,
  category: "ops",
};

const chunks: KnowledgeChunk[] = [
  {
    id: "c1",
    docId: "paper-card-abc",
    scope: "project",
    tags: [],
    text: "Abstract text",
    anchor: "abs",
  },
  {
    id: "c2",
    docId: "note-1",
    scope: "project",
    tags: [],
    text: "deploy steps",
  },
];

describe("knowledge-pack v1", () => {
  it("detects study-related docs and strips absolute paths", () => {
    expect(isStudyRelatedDocument(paperDoc)).toBe(true);
    expect(isStudyRelatedDocument(otherDoc)).toBe(false);
    expect(sanitizeExportSourcePath("/abs/path.pdf", "x")).toBe("inline:x.md");
    expect(sanitizeExportSourcePath("inline:card.md", "x")).toBe("inline:card.md");
  });

  it("builds pack that sanitizeTeamCatalog accepts", () => {
    const selected = selectStudyPackSources([paperDoc, otherDoc], chunks, { studyOnly: true });
    expect(selected.documents).toHaveLength(1);
    const pack = buildKnowledgePackV1({
      title: "Study pack",
      documents: selected.documents,
      chunks: selected.chunks,
      license: "CC-BY-4.0",
    });
    expect(pack.format).toBe(KNOWLEDGE_PACK_FORMAT);
    expect(pack.catalog.documents[0]?.sourcePath.startsWith("inline:")).toBe(true);
    expect(pack.catalog.documents[0]?.scope).toBe("team");
    expect(pack.catalog.chunks[0]?.docId).toBe("paper-card-abc");

    const catalog = sanitizeTeamCatalog(pack);
    expect(catalog.documents).toHaveLength(1);
    expect(catalog.chunks).toHaveLength(1);
    expect(catalog.documents[0]?.id).toBe("paper-card-abc");
  });

  it("accepts document_id alias in team sanitize", () => {
    const catalog = sanitizeTeamCatalog({
      format: KNOWLEDGE_PACK_FORMAT,
      catalog: {
        documents: [{ id: "d1", title: "T", sourcePath: "inline:d1.md" }],
        chunks: [{ id: "c1", document_id: "d1", text: "hello" }],
      },
    });
    expect(catalog.chunks).toHaveLength(1);
    expect(catalog.chunks[0]?.docId).toBe("d1");
  });

  it("validateKnowledgePackV1 rejects bad format", () => {
    const bad = validateKnowledgePackV1({ format: "other", catalog: { documents: [], chunks: [] } });
    expect(bad.ok).toBe(false);
  });
});

describe("awf-knowledge-publish helpers", () => {
  it("parses list and builds download url", () => {
    const items = parseKnowledgePackList({
      items: [{ id: 3, title: "P", price_credits: 2, visibility: "public", status: "published" }],
    });
    expect(items[0]?.id).toBe(3);
    expect(items[0]?.priceCredits).toBe(2);
    expect(knowledgePackDownloadUrl("http://localhost:8000/", 3, "tok")).toBe(
      "http://localhost:8000/api/knowledge-packs/3/download?token=tok",
    );
  });

  it("publishKnowledgePackToAwf create+publish", async () => {
    const calls: Array<{ path: string; method?: string }> = [];
    const pack = buildKnowledgePackV1({
      title: "P",
      documents: [paperDoc],
      chunks: chunks.filter((c) => c.docId === paperDoc.id),
    });
    const r = await publishKnowledgePackToAwf(
      async (req) => {
        calls.push({ path: req.path, method: req.method });
        if (req.path === "/api/knowledge-packs") {
          return { ok: true, status: 201, json: { id: 9, status: "draft" } };
        }
        return {
          ok: true,
          status: 200,
          json: { id: 9, status: "published", visibility: "private", price_credits: 0, etag: "abc", share_token: "s1" },
        };
      },
      { pack, visibility: "private", publish: true },
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.packId).toBe(9);
      expect(r.shareToken).toBe("s1");
    }
    expect(calls.map((c) => c.path)).toEqual([
      "/api/knowledge-packs",
      "/api/knowledge-packs/9/publish",
    ]);
  });

  it("publish requires login on 401", async () => {
    const pack = buildKnowledgePackV1({
      title: "P",
      documents: [paperDoc],
      chunks: chunks.filter((c) => c.docId === paperDoc.id),
    });
    const r = await publishKnowledgePackToAwf(
      async () => ({ ok: false, status: 401, error: "请先登录" }),
      { pack },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.needsLogin).toBe(true);
  });
});
