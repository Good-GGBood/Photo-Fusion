import { describe, expect, it } from "vitest";
import { FusionAccountPermissions, User, SyncUserAlbumItem } from "../schemas";
import user from "./fixtures/user.json";

describe("desktop-managed account and album capabilities", () => {
  it("preserves optional older-server compatibility and validates each capability", () => {
    expect(User.parse(user).fusion_permissions).toBeUndefined();
    const permissions = {
      upload: true,
      edit: false,
      delete: false,
      share: true,
    };
    expect(
      User.parse({
        ...user,
        fusion_permissions: permissions,
        fusion_permissions_revision: "7",
      }),
    ).toMatchObject({
      fusion_permissions: permissions,
      fusion_permissions_revision: "7",
    });
    expect(
      FusionAccountPermissions.safeParse({ ...permissions, edit: "true" })
        .success,
    ).toBe(false);
    expect(FusionAccountPermissions.safeParse({ edit: false }).success).toBe(
      false,
    );
  });

  it("retains the authoritative directory lock through the delta feed", () => {
    const album = {
      id: 1,
      title: "Originals",
      owner_id: 1,
      favorited: false,
      shared: 0,
      cover_hash: null,
      photo_count: 2,
      created_on: 1,
      last_modified: 2,
      photo_ids: ["a", "b"],
    };
    expect(SyncUserAlbumItem.parse({ ...album, locked: true }).locked).toBe(
      true,
    );
    expect(SyncUserAlbumItem.parse({ ...album, locked: false }).locked).toBe(
      false,
    );
    expect(SyncUserAlbumItem.parse(album).locked).toBe(false);
    expect(
      SyncUserAlbumItem.safeParse({ ...album, locked: "true" }).success,
    ).toBe(false);
  });
});
