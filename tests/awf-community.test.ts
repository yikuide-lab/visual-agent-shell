// @vitest-environment node
import { describe, expect, it } from "vitest";
import { awfCommunityJid, parseCommunityFeed } from "../src/shared/awf-community";

describe("awf-community", () => {
  it("awfCommunityJid 规范化 email / handle", () => {
    expect(awfCommunityJid("Alice.Dev@Example.com")).toBe("alice.dev@awf.community/vas");
    expect(awfCommunityJid("bob_user")).toBe("bob_user@awf.community/vas");
  });

  it("parseCommunityFeed 抽取 id/title/author", () => {
    const items = parseCommunityFeed({
      items: [
        {
          id: 7,
          title: "并行审查流水线",
          author_id: 42,
          author_name: "Ada",
          author_email: "ada@seedwill.com",
        },
        { id: "9", caption: "无标题分享", username: "neo", user_id: 99 },
      ],
    });
    expect(items).toEqual([
      { id: "7", title: "并行审查流水线", authorId: 42, author: "Ada", identity: "ada@seedwill.com" },
      { id: "9", title: "无标题分享", authorId: 99, author: "neo", identity: "neo" },
    ]);
  });
});
