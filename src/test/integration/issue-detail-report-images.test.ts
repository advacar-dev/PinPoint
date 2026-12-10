/**
 * Integration test: getIssueForDetail scopes the initial report's images to
 * the report itself (PP-buwx).
 *
 * The issue detail page renders `issue.images` as the initial report's photo
 * gallery (InitialReport, spec issue-detail §5.4). Every `issue_images` row
 * carries a non-null `issueId`, but only report images have a null
 * `commentId` — an image attached to a comment points at that comment. The
 * loader used to return every non-deleted image on the issue, so comment
 * photos leaked into the report gallery. This guards that the top-level
 * `images` array holds report images only, while each comment still carries
 * its own.
 *
 * Test layer: Integration (PGlite, direct loader call) — the cheapest layer
 * that exercises the relational `where` clause (CORE-TEST-005).
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { InferInsertModel } from "drizzle-orm";

import { getTestDb, setupTestDb } from "~/test/setup/pglite";
import { seedIssue, seedMachine, seedUser } from "~/test/helpers/seed";
import { createTestComment } from "~/test/helpers/factories";
import { issueComments, issueImages } from "~/server/db/schema";

// `~/server/db` is forwarded to worker-scoped PGlite globally for the
// integration project (src/test/setup/integration-db.ts), so the loader's db
// import — and its mention/timeline helpers — run real SQL with no file-level
// mock here (pinpoint-testing: the forward is global).

type ImageOverrides = Partial<InferInsertModel<typeof issueImages>>;

async function insertImage(
  issueId: string,
  overrides: ImageOverrides = {}
): Promise<string> {
  const db = await getTestDb();
  const [row] = await db
    .insert(issueImages)
    .values({
      issueId,
      commentId: null,
      fullImageUrl: "https://blob.example/full.jpg",
      fullBlobPathname: "issue-images/full.jpg",
      fileSizeBytes: 1234,
      mimeType: "image/jpeg",
      ...overrides,
    })
    .returning({ id: issueImages.id });
  if (!row) throw new Error("insertImage: insert returned no row");
  return row.id;
}

describe("getIssueForDetail report image scoping (integration)", () => {
  setupTestDb();

  let initials: string;
  let issueId: string;
  let commentId: string;

  beforeEach(async () => {
    await seedUser();
    const machine = await seedMachine();
    initials = machine.initials;
    const issue = await seedIssue(initials, { issueNumber: 1 });
    issueId = issue.id;

    const db = await getTestDb();
    const [comment] = await db
      .insert(issueComments)
      .values(createTestComment(issueId))
      .returning({ id: issueComments.id });
    if (!comment) throw new Error("beforeEach: comment insert returned no row");
    commentId = comment.id;
  });

  it("returns only the report's own images, not images attached to comments", async () => {
    const reportImageId = await insertImage(issueId, { commentId: null });
    await insertImage(issueId, { commentId });

    const { getIssueForDetail } =
      await import("~/app/(app)/m/[initials]/i/[issueNumber]/_data");
    const detail = await getIssueForDetail(initials, 1);

    expect(detail).toBeDefined();
    expect(detail?.images.map((image) => image.id)).toEqual([reportImageId]);
    expect(detail?.images.every((image) => image.commentId === null)).toBe(
      true
    );

    // The comment image is not lost — it travels with its comment.
    expect(detail?.comments).toHaveLength(1);
    expect(detail?.comments[0]?.images).toHaveLength(1);
    expect(detail?.comments[0]?.images[0]?.commentId).toBe(commentId);
  });

  it("still excludes soft-deleted report images", async () => {
    const liveImageId = await insertImage(issueId, { commentId: null });
    await insertImage(issueId, { commentId: null, deletedAt: new Date() });

    const { getIssueForDetail } =
      await import("~/app/(app)/m/[initials]/i/[issueNumber]/_data");
    const detail = await getIssueForDetail(initials, 1);

    expect(detail?.images.map((image) => image.id)).toEqual([liveImageId]);
  });
});
