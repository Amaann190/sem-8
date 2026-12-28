// The post form saves only what the user changed.
import { describe, expect, it } from "vitest";
import { changedPayload, draftFromPost, mergeDraft } from "../../artifacts/agency-os/src/components/content/post-draft";

const post = { id: "p", title: "Reel", caption: "Old", scheduledAt: "2099-01-10", status: "IDEA" };

describe("content post draft", () => {
  it("sends nothing for an untouched form, and null for a cleared field", () => {
    const opened = draftFromPost(post);
    expect(changedPayload(opened, opened)).toEqual({});
    expect(changedPayload(opened, { ...opened, caption: "", scheduledAt: "" })).toEqual({ caption: null, scheduledAt: null });
  });

  it("takes newer server values only for fields the user has not edited", () => {
    const opened = draftFromPost(post);
    const merged = mergeDraft({ ...opened, caption: "Mine" }, opened, draftFromPost({ ...post, caption: "Theirs", status: "IN_REVIEW" }));
    expect([merged.caption, merged.status]).toEqual(["Mine", "IN_REVIEW"]);
  });
});
