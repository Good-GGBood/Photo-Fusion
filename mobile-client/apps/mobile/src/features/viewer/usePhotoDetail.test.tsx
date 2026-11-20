import { Text } from "react-native";
import { waitFor } from "@testing-library/react-native";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { putPhotoDetail } from "@/db/queries/detail";
import { captionPhoto } from "@/mutations/actions";
import { renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import photo from "../../../../../packages/api-client/src/__tests__/fixtures/photoDetail.json";
import { usePhotoDetail } from "./usePhotoDetail";
import { sql } from "drizzle-orm";
import { QueryClient } from "@tanstack/react-query";
function Probe() {
  const { detail } = usePhotoDetail("hashA");
  const caption = detail?.captions_json?.user_caption;
  return (
    <Text testID="caption-probe">
      {typeof caption === "string" ? caption : "—"}
    </Text>
  );
}
let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [remotePhoto({ id: "one", imageHash: "hashA" })]);
  putPhotoDetail(
    t.db,
    "one",
    JSON.stringify({
      ...photo,
      captions_json: { user_caption: "computer-old" },
    }),
    1,
  );
});
afterEach(() => t.close());
it.each(["phone-new", ""])(
  "shows the saved offline caption %p even when a network detail answer still contains the old value",
  async (text) => {
    captionPhoto(t.db, { imageHash: "hashA", caption: text });
    const client = makeMockClient(async () =>
      jsonResponse({
        ...photo,
        captions_json: { user_caption: "computer-old" },
      }),
    );
    const ui = renderWithDb(<Probe />, t.db, client);
    await waitFor(() =>
      expect(ui.getByTestId("caption-probe").props.children).toBe(text),
    );
  },
);
it("treats an unreadable cached detail as missing instead of crashing the viewer", async () => {
  t.db.run(
    sql`UPDATE remote_photo_detail SET payload='{' WHERE photo_id='one'`,
  );
  const ui = renderWithDb(<Probe />, t.db);
  await waitFor(() =>
    expect(ui.getByTestId("caption-probe").props.children).toBe("—"),
  );
});

it.each([false, true])("reopens a freshly cached photo after a desktop rename (deferred detail=%p)", async (deferred) => {
  let name = "old.jpg";
  const client = makeMockClient(async () => jsonResponse({ ...photo, image_path: ["/originals/" + name] }));
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  function Filename({ active = true }: { active?: boolean }) {
    const { detail } = usePhotoDetail(active ? "hashA" : undefined);
    return <Text testID="filename-probe">{detail?.image_path?.[0] || "loading"}</Text>;
  }
  const ui = renderWithDb(<Filename />, t.db, client, queries);
  await waitFor(() => expect(ui.getByTestId("filename-probe").props.children).toBe("/originals/old.jpg"));
  ui.rerender(<Text>viewer closed</Text>);
  if (deferred) ui.rerender(<Filename active={false} />);
  name = "desktop-renamed.jpg";
  ui.rerender(<Filename />);
  await waitFor(() => expect(ui.getByTestId("filename-probe").props.children).toBe("/originals/desktop-renamed.jpg"));
  ui.unmount();
  queries.clear();
});
