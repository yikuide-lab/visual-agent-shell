import { describe, expect, it } from "vitest";
import {
  actorMayClaim,
  actorMayPatch,
  buildIssueResumeHint,
  DEFAULT_COLLAB_SCOPE,
  formatVasTaskRefMarker,
  grantAllowedByScope,
  isClosedIssueStatus,
  parseCollabScope,
  parseVasTaskRef,
  pickCollabKnowledgeForConsult,
  resolveKnowledgeScopesForRetrieve,
  ROSTER_COLLAB_SCOPE,
  validateCollabScope,
} from "../src/shared/collab-scope";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";
import { findTaskRef, listTaskRefs, upsertTaskRef } from "../src/main/taskref-store";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("CollabScope", () => {
  it("parse 回落默认并接受合法字段", () => {
    expect(parseCollabScope(null)).toEqual(DEFAULT_COLLAB_SCOPE);
    expect(
      parseCollabScope({
        visibility: "team",
        claim: "any-executor",
        patch: "deny",
        knowledge: ["project", "global"],
      }),
    ).toEqual({
      visibility: "team",
      claim: "any-executor",
      patch: "deny",
      knowledge: ["project", "global"],
    });
  });

  it("validate 拒绝非法枚举", () => {
    expect(validateCollabScope({ ...DEFAULT_COLLAB_SCOPE, claim: "everyone" })).toBe(
      "claim 无效",
    );
    expect(validateCollabScope(DEFAULT_COLLAB_SCOPE)).toBeNull();
  });

  it("resolveKnowledgeScopesForRetrieve 保留 team 只读层、丢弃 remote", () => {
    expect(resolveKnowledgeScopesForRetrieve("team")).toEqual(["team"]);
    expect(resolveKnowledgeScopesForRetrieve("remote")).toEqual([]);
    expect(resolveKnowledgeScopesForRetrieve(["project", "team", "global"])).toEqual([
      "project",
      "team",
      "global",
    ]);
    expect(resolveKnowledgeScopesForRetrieve("all")).toEqual(["all"]);
  });
});

describe("CollabScope enforcement helpers", () => {
  it("actorMayClaim / actorMayPatch 按策略判断", () => {
    const admin = { actorJid: "a@x/c", adminJid: "a@x/c", activeRosterJids: ["p@x/1"] };
    const peer = { actorJid: "p@x/1", adminJid: "a@x/c", activeRosterJids: ["p@x/1"], isRosterWriter: true };
    expect(actorMayClaim(DEFAULT_COLLAB_SCOPE, admin)).toBe(true);
    expect(actorMayClaim(DEFAULT_COLLAB_SCOPE, peer)).toBe(false);
    expect(actorMayClaim(ROSTER_COLLAB_SCOPE, peer)).toBe(true);
    expect(actorMayPatch({ ...DEFAULT_COLLAB_SCOPE, patch: "deny" }, admin)).toBe(false);
    expect(actorMayPatch(ROSTER_COLLAB_SCOPE, peer)).toBe(true);
    expect(grantAllowedByScope({ ...DEFAULT_COLLAB_SCOPE, patch: "deny" }, ["patch"])).toMatch(/deny/);
  });

  it("VasTaskRef 解析与 marker 往返", () => {
    const ref = { issueId: "task-mkl9", loopId: "loop-a", runId: "run-1" };
    const marker = formatVasTaskRefMarker(ref);
    expect(parseVasTaskRef(marker)).toEqual(ref);
    expect(parseVasTaskRef({ issueId: "x" })?.issueId).toBe("x");
  });

  it("pickCollabKnowledgeForConsult 按优先级解析", () => {
    expect(
      pickCollabKnowledgeForConsult({
        explicit: "global",
        taskRef: { knowledgeScope: "project" },
        loop: { collabScope: { ...DEFAULT_COLLAB_SCOPE, knowledge: "all" } },
      }),
    ).toBe("global");
    expect(
      pickCollabKnowledgeForConsult({
        taskRef: { knowledgeScope: "project", collabScope: { ...DEFAULT_COLLAB_SCOPE, knowledge: "global" } },
      }),
    ).toBe("project");
    expect(
      pickCollabKnowledgeForConsult({
        taskRef: { collabScope: { ...DEFAULT_COLLAB_SCOPE, knowledge: "global" } },
      }),
    ).toBe("global");
    expect(
      pickCollabKnowledgeForConsult({
        loop: { collabScope: { ...ROSTER_COLLAB_SCOPE, knowledge: ["project", "global"] } },
      }),
    ).toEqual(["project", "global"]);
    expect(pickCollabKnowledgeForConsult({})).toBeUndefined();
  });

  it("buildIssueResumeHint：关 issue 不 abort，仅提示", () => {
    expect(isClosedIssueStatus("closed")).toBe(true);
    expect(isClosedIssueStatus("in_progress")).toBe(false);
    const closed = buildIssueResumeHint({ issueId: "task-vlf5", issueStatus: "closed", runId: "R1" });
    expect(closed?.abortRun).toBe(false);
    expect(closed?.level).toBe("warn");
    expect(closed?.message).toMatch(/已关闭/);
    expect(closed?.message).toMatch(/不会因此中止/);
    const open = buildIssueResumeHint({ issueId: "bd-1", issueStatus: "in_progress" });
    expect(open?.level).toBe("info");
    expect(open?.abortRun).toBe(false);
    expect(buildIssueResumeHint({ issueId: "" })).toBeNull();
  });
});

describe("taskref-store", () => {
  it("upsert / find / list", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-taskref-"));
    const up = upsertTaskRef(root, { issueId: "bd-1", loopId: "L1", runId: "R1" }, { note: "n" });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(findTaskRef(root, { issueId: "bd-1" })?.runId).toBe("R1");
    expect(listTaskRefs(root)).toHaveLength(1);
  });
});

describe("KnowledgeStore team/remote 写入 fail-closed", () => {
  it("team/remote 写入抛错；无缓存时 team 检索为空", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const store = new KnowledgeStore(knowledgeRoots(root, cwd));
    for (const scope of ["team", "remote"] as const) {
      expect(() =>
        store.upsertDocument(
          {
            id: `d1-${scope}`,
            scope,
            title: "t",
            sourcePath: "x.md",
            tags: [],
            mtime: Date.now(),
          },
          [],
        ),
      ).toThrow(/只读或未接线/);
      expect(store.retrieve({ query: "anything", scope }).hits).toEqual([]);
    }
  });
});
