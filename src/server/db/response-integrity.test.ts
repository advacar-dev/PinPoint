import { describe, expect, it } from "vitest";
import {
  DB_RESPONSE_INTEGRITY_CODE,
  DbResponseIntegrityError,
  assertRowOwnership,
  assertRowsOwnership,
  ownershipValuesMatch,
} from "~/server/db/response-integrity";

describe("DbResponseIntegrityError", () => {
  it("exposes stable name, code, and structural metadata without PII", () => {
    const err = new DbResponseIntegrityError({
      operation: "viewer.readViewerProfile",
      reason: "row_ownership_mismatch",
      expectedCount: 1,
      actualCount: 0,
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(DbResponseIntegrityError);
    expect(err.name).toBe("DbResponseIntegrityError");
    expect(err.code).toBe(DB_RESPONSE_INTEGRITY_CODE);
    expect(err.operation).toBe("viewer.readViewerProfile");
    expect(err.reason).toBe("row_ownership_mismatch");
    expect(err.expectedCount).toBe(1);
    expect(err.actualCount).toBe(0);
    expect(err.message).toBe(
      "Database response integrity check failed in viewer.readViewerProfile (row_ownership_mismatch: expected 1, actual 0)"
    );
  });

  it("formats cleanly when counts are omitted or only actualCount is set", () => {
    const bare = new DbResponseIntegrityError({
      operation: "db.select",
      reason: "column_name_mismatch",
    });
    expect(bare.message).toBe(
      "Database response integrity check failed in db.select (column_name_mismatch)"
    );
    expect(bare.expectedCount).toBeUndefined();
    expect(bare.actualCount).toBeUndefined();

    const actualOnly = new DbResponseIntegrityError({
      operation: "db.select",
      reason: "unexpected_row_count",
      actualCount: 3,
    });
    expect(actualOnly.message).toBe(
      "Database response integrity check failed in db.select (unexpected_row_count: actual 3)"
    );
  });
});

describe("assertRowOwnership", () => {
  it("allows undefined and null (0-row miss)", () => {
    expect(() =>
      assertRowOwnership("viewer.readViewerProfile", undefined, {
        id: "user-a",
      })
    ).not.toThrow();
    expect(() =>
      assertRowOwnership("viewer.readViewerProfile", null, { id: "user-a" })
    ).not.toThrow();
  });

  it("passes when all expected key fields match", () => {
    expect(() =>
      assertRowOwnership(
        "collections.isEditorCollaborator",
        { collectionId: "col-1", userId: "user-a", role: "editor" },
        { collectionId: "col-1", userId: "user-a", role: "editor" }
      )
    ).not.toThrow();
  });

  it("throws DbResponseIntegrityError without leaking IDs or row values on mismatch", () => {
    const victimId = "11111111-1111-4111-8111-111111111111";
    const leakedId = "22222222-2222-4222-8222-222222222222";
    const leakedEmail = "secret-admin@example.com";

    let caught: unknown;
    try {
      assertRowOwnership(
        "settings.getSettingsAccount",
        { id: leakedId, email: leakedEmail, discordUserId: "999999" },
        { id: victimId }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DbResponseIntegrityError);
    if (!(caught instanceof DbResponseIntegrityError)) return;
    expect(caught.code).toBe("DB_RESPONSE_INTEGRITY");
    expect(caught.operation).toBe("settings.getSettingsAccount");
    expect(caught.reason).toBe("row_ownership_mismatch");
    expect(caught.expectedCount).toBeUndefined();
    expect(caught.actualCount).toBeUndefined();

    const serialized = `${caught.message} ${JSON.stringify(caught)}`;
    expect(serialized).not.toContain(victimId);
    expect(serialized).not.toContain(leakedId);
    expect(serialized).not.toContain(leakedEmail);
    expect(serialized).not.toContain("999999");
  });

  it("reports a single-row mismatch without counts, so it never reads as a missing row", () => {
    expect(() =>
      assertRowOwnership(
        "viewer.readViewerProfile",
        { id: "user-b" },
        { id: "user-a" }
      )
    ).toThrow(
      "Database response integrity check failed in viewer.readViewerProfile (row_ownership_mismatch)"
    );
  });

  it("fails closed when the ownership property is missing on the row", () => {
    const rowMissingId = { role: "admin" } as { id?: string; role: string };
    expect(() =>
      assertRowOwnership("permissions.getUserAccessLevel", rowMissingId, {
        id: "user-a",
      })
    ).toThrow(DbResponseIntegrityError);
  });

  it("fails closed on an empty expectation object", () => {
    expect(() =>
      assertRowOwnership("test.emptyExpectation", { id: "user-a" }, {})
    ).toThrow(DbResponseIntegrityError);
  });

  it("matches canonical UUIDs case-insensitively while keeping non-UUID strings case-sensitive", () => {
    const lowerUuid = "abcdef12-3456-4789-abcd-ef0123456789";
    const upperUuid = "ABCDEF12-3456-4789-ABCD-EF0123456789";
    const otherUuid = "abcdef12-3456-4789-abcd-ef0123456780";

    expect(ownershipValuesMatch(lowerUuid, upperUuid)).toBe(true);
    expect(ownershipValuesMatch(lowerUuid, otherUuid)).toBe(false);
    expect(ownershipValuesMatch("editor", "Editor")).toBe(false);
    expect(ownershipValuesMatch("client-AbC", "client-abc")).toBe(false);

    expect(() =>
      assertRowOwnership(
        "collections.isEditorCollaborator",
        { collectionId: lowerUuid, userId: lowerUuid, role: "editor" },
        { collectionId: upperUuid, userId: upperUuid, role: "editor" }
      )
    ).not.toThrow();

    expect(() =>
      assertRowOwnership(
        "mcp.findMcpOAuthClient",
        { clientId: "client-abc" },
        { clientId: "client-AbC" }
      )
    ).toThrow(DbResponseIntegrityError);
  });

  it("supports predicate expectations", () => {
    expect(() =>
      assertRowOwnership(
        "test.predicate",
        { ownerId: "other", collaboratorUserId: "user-a" },
        (row) => row.ownerId === "user-a" || row.collaboratorUserId === "user-a"
      )
    ).not.toThrow();

    expect(() =>
      assertRowOwnership(
        "test.predicate",
        { ownerId: "other", collaboratorUserId: "third" },
        (row) => row.ownerId === "user-a" || row.collaboratorUserId === "user-a"
      )
    ).toThrow(DbResponseIntegrityError);
  });
});

describe("assertRowsOwnership", () => {
  it("allows an empty array", () => {
    const emptyRows: { userId: string }[] = [];
    expect(() =>
      assertRowsOwnership("notifications.loadHeaderNotifications", emptyRows, {
        userId: "user-a",
      })
    ).not.toThrow();
  });

  it("passes when every row matches", () => {
    expect(() =>
      assertRowsOwnership(
        "notifications.loadHeaderNotifications",
        [
          { id: "n1", userId: "user-a" },
          { id: "n2", userId: "user-a" },
        ],
        { userId: "user-a" }
      )
    ).not.toThrow();
  });

  it("throws with total vs matching counts on partial mismatch and leaks no row values", () => {
    const expectedUser = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const foreignUser = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    let caught: unknown;
    try {
      assertRowsOwnership(
        "notifications.loadHeaderNotifications",
        [
          { id: "n1", userId: expectedUser },
          { id: "n2", userId: foreignUser },
          { id: "n3", userId: expectedUser },
        ],
        { userId: expectedUser }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DbResponseIntegrityError);
    if (!(caught instanceof DbResponseIntegrityError)) return;
    expect(caught.operation).toBe("notifications.loadHeaderNotifications");
    expect(caught.reason).toBe("row_ownership_mismatch");
    expect(caught.expectedCount).toBe(3);
    expect(caught.actualCount).toBe(2);

    const serialized = `${caught.message} ${JSON.stringify(caught)}`;
    expect(serialized).not.toContain(expectedUser);
    expect(serialized).not.toContain(foreignUser);
    expect(serialized).not.toContain("n2");
  });

  it("throws on full mismatch with actualCount 0", () => {
    let caught: unknown;
    try {
      assertRowsOwnership(
        "savedViews.listSavedViews",
        [
          { id: "v1", userId: "user-b", host: "machines" },
          { id: "v2", userId: "user-b", host: "machines" },
        ],
        { userId: "user-a", host: "machines" }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DbResponseIntegrityError);
    if (!(caught instanceof DbResponseIntegrityError)) return;
    expect(caught.expectedCount).toBe(2);
    expect(caught.actualCount).toBe(0);
  });

  it("matches canonical UUIDs case-insensitively across multiple rows", () => {
    const lowerUuid = "abcdef12-3456-4789-abcd-ef0123456789";
    const upperUuid = "ABCDEF12-3456-4789-ABCD-EF0123456789";
    expect(() =>
      assertRowsOwnership(
        "collections.getEditorCollaborators",
        [
          { id: "u1", collectionId: lowerUuid, role: "editor" },
          { id: "u2", collectionId: lowerUuid, role: "editor" },
        ],
        { collectionId: upperUuid, role: "editor" }
      )
    ).not.toThrow();
  });

  it("supports predicate checks for OR-scoped rows", () => {
    const rows = [
      { id: "c1", ownerId: "user-a", collaboratorUserId: null },
      { id: "c2", ownerId: "user-b", collaboratorUserId: "user-a" },
    ];
    expect(() =>
      assertRowsOwnership(
        "collections.getMyCollectionOptions",
        rows,
        (r) => r.ownerId === "user-a" || r.collaboratorUserId === "user-a"
      )
    ).not.toThrow();

    expect(() =>
      assertRowsOwnership(
        "collections.getMyCollectionOptions",
        [...rows, { id: "c3", ownerId: "user-b", collaboratorUserId: null }],
        (r) => r.ownerId === "user-a" || r.collaboratorUserId === "user-a"
      )
    ).toThrow(DbResponseIntegrityError);
  });
});
