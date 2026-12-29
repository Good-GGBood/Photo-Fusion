import { fireEvent, waitFor } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { NetworkTimeoutError, NetworkTransportError } from "@/sync/network-requests";
import { SearchScreen } from "./SearchScreen";
import { renderWithDb, makeMockClient, jsonResponse, mockRouter } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { seedRemotePhotos, remotePhoto } from "@/db/__tests__/fixtures";
import { getRecentSearches, pushRecentSearch } from "@/db/queries/search";
import type { AppDatabase } from "@/db/types";
import { useAuthStore } from "@/stores/auth";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";
import { z } from "zod";

function setOnline(v: boolean) {
  globalThis.__mockNetworkConnected = v;
}

const router = mockRouter();

const SERVER_RESULTS = {
  results: [
    {
      date: "2024-01-01",
      location: "Berlin",
      items: [{ id: "00000000-0000-4000-8000-000000000001", image_hash: "srv-hash", aspectRatio: 1 }],
    },
  ],
};

/** Mirror rows that all match the term "ber". */
function seedBerlin(db: AppDatabase) {
  db.run(sql`INSERT INTO person (id, name, face_count) VALUES (1, 'Bernard', 4)`);
  db.run(sql`INSERT INTO user_album (id, title, photo_count) VALUES (11, 'Berlin trip', 4)`);
  db.run(sql`INSERT INTO place_album (id, title, photo_count) VALUES (12, 'Berlin', 9)`);
  db.run(sql`INSERT INTO thing_album (id, title, photo_count) VALUES (13, 'Bergamot', 2)`);
  db.run(sql`INSERT INTO tag_album (id, title, photo_count) VALUES (14, 'Berry', 1)`);
}

describe("SearchScreen", () => {
  it("shows a semantic response without misreporting a connection error", async () => {
    const client = makeMockClient(async (url) => {
      if (url.includes("/photos/searchlist/")) return jsonResponse({results:[{id:"00000000-0000-4000-8000-000000000001",image_hash:"semantic-hash",aspectRatio:1,type:"image"}]});
      return jsonResponse({},404);
    });
    const local = createTestDb();
    try {
      const {getByTestId,queryByTestId}=renderWithDb(<SearchScreen />,local.db,client);
      fireEvent.changeText(getByTestId("search-input"),"red");
      await waitFor(()=>expect(getByTestId("search-server-grid")).toBeTruthy());
      expect(queryByTestId("search-server-grid-error")).toBeNull();
    } finally {local.close();}
  });
  let t: TestDb;
  beforeEach(() => {
    useAuthStore.setState({userId:null});
    t = createTestDb();
    setOnline(true);
    router.push.mockClear();
  });
  afterEach(() => {
    useAuthStore.setState({userId:null});
    t.close();
    setOnline(true);
  });

  it("switches text to AI and back without retaining the other mode's results", async () => {
    useAuthStore.setState({userId:1});
    let topk=0;
    const client=makeMockClient(async(url,init)=>{
      if(url.includes('/user/1/')) {
        if(init?.method==='PATCH')topk=z.object({semantic_search_topk:z.number()}).parse(JSON.parse(String(init.body))).semantic_search_topk;
        return jsonResponse({...SELF_USER,semantic_search_topk:topk});
      }
      if(url.includes('/photos/searchlist/'))return jsonResponse({results:topk?[{id:'00000000-0000-4000-8000-000000000001',image_hash:'semantic-hash',aspectRatio:1,type:'image'}]:[]});
      return jsonResponse({},404);
    });
    const {getByTestId,queryByTestId}=renderWithDb(<SearchScreen />,t.db,client);
    await waitFor(()=>expect(getByTestId('search-mode-ai')).toBeEnabled());
    fireEvent.changeText(getByTestId('search-input'),'red');
    await waitFor(()=>expect(getByTestId('search-server-grid-empty')).toBeTruthy());
    for(let i=0;i<2;i++) {
      fireEvent.press(getByTestId('search-mode-ai'));
      await waitFor(()=>expect(getByTestId('search-mode-ai')).toBeEnabled());
      await waitFor(()=>expect(queryByTestId('search-server-grid-empty')).toBeNull());
      expect(topk).toBe(100);
      fireEvent.press(getByTestId('search-mode-text'));
      await waitFor(()=>expect(getByTestId('search-mode-text')).toBeEnabled());
      await waitFor(()=>expect(getByTestId('search-server-grid-empty')).toBeTruthy());
      expect(topk).toBe(0);
    }
  });

  it("shows server results when online", async () => {
    const client = makeMockClient(async (url) => {
      if (url.includes("/photos/searchlist/")) return jsonResponse(SERVER_RESULTS);
      return jsonResponse({}, 404);
    });
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db, client);

    fireEvent.changeText(getByTestId("search-input"), "berlin");
    await waitFor(() => expect(getByTestId("search-server-grid")).toBeTruthy());
    expect(getByTestId("search-banner-online")).toHaveTextContent("Results for “berlin”");
  });

  it("groups mirror matches by type next to the online photo results", async () => {
    seedBerlin(t.db);
    const client = makeMockClient(async (url) => {
      if (url.includes("/photos/searchlist/")) return jsonResponse(SERVER_RESULTS);
      return jsonResponse({}, 404);
    });
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db, client);

    fireEvent.changeText(getByTestId("search-input"), "ber");
    await waitFor(() => expect(getByTestId("search-groups")).toBeTruthy());

    expect(getByTestId("search-person-1")).toBeTruthy();
    expect(getByTestId("search-group-albums")).toBeTruthy();
    expect(getByTestId("search-group-places")).toBeTruthy();
    expect(getByTestId("search-group-things")).toBeTruthy();
    expect(getByTestId("search-group-tags")).toBeTruthy();

    fireEvent.press(getByTestId("search-album-place-12"));
    expect(router.push).toHaveBeenCalledWith("/albums/places/12");
  });

  it("falls back to offline results when disconnected, clearly labelled", async () => {
    setOnline(false);
    seedRemotePhotos(t.db, [remotePhoto({ id: "p1", imageHash: "loc-hash", searchLocation: "Berlin, DE" })]);
    t.db.run(sql`INSERT INTO person (id, name, face_count) VALUES (1, 'Bernard', 4)`);
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db);

    fireEvent.changeText(getByTestId("search-input"), "ber");
    await waitFor(() => {
      expect(getByTestId("search-offline")).toBeTruthy();
      expect(getByTestId("search-offline-photo-loc-hash")).toBeTruthy();
      expect(getByTestId("search-person-1")).toBeTruthy();
    });
    expect(getByTestId("search-banner-offline")).toHaveTextContent(/Offline results/);
    expect(getByTestId("search-banner-offline")).toHaveTextContent(/Only previously synced details from the computer/);
  });

  it("shows a localized no-results state offline", async () => {
    setOnline(false);
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db);

    fireEvent.changeText(getByTestId("search-input"), "zzzz");
    await waitFor(() => expect(getByTestId("search-offline-empty")).toHaveTextContent("No matches for “zzzz”"));
  });

  it("shows a localized error state with a retry affordance", async () => {
    const client = makeMockClient(async () => jsonResponse({ detail: "boom" }, 500));
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db, client);

    fireEvent.changeText(getByTestId("search-input"), "berlin");
    await waitFor(() => expect(getByTestId("search-server-grid-error")).toBeTruthy());
    expect(getByTestId("search-server-grid-retry")).toBeTruthy();
  });

  it("pauses after a transport failure, keeps mirror matches and retries only the newest term", async () => {
    seedBerlin(t.db);
    const terms: string[] = [];
    const client = makeMockClient(async url => {
      terms.push(new URL(url).searchParams.get("search") ?? "");
      if (terms.length === 1) throw new NetworkTransportError();
      return jsonResponse(SERVER_RESULTS);
    });
    const ui = renderWithDb(<SearchScreen />, t.db, client);
    const input = ui.getByTestId("search-input");
    fireEvent.changeText(input, "人");
    expect(await ui.findByTestId("search-server-grid-error")).toHaveTextContent(/^Can't reach the computer/);
    expect(ui.getByTestId("search-offline-empty")).toHaveTextContent("No matches in synced details.");
    expect(ui.getByTestId("search-recovery-scroll").props.keyboardShouldPersistTaps).toBe("handled");
    fireEvent.changeText(input, "ber");
    await ui.findByTestId("search-person-1");
    expect(ui.getByTestId("search-group-tags")).toBeTruthy();
    fireEvent(input, "submitEditing");
    expect(terms).toEqual(["人"]);
    fireEvent.changeText(input, "Berlin");
    fireEvent.press(ui.getByTestId("search-server-grid-retry"));
    await ui.findByTestId("tile-00000000-0000-4000-8000-000000000001");
    expect(ui.queryByTestId("search-server-grid-error")).toBeNull();
    expect(terms).toEqual(["人", "Berlin"]);
    fireEvent.changeText(input, "green");
    await waitFor(() => expect(terms).toEqual(["人", "Berlin", "green"]));
  });

  it("retries the same term once per tap and recovers after consecutive interruptions", async () => {
    let attempts = 0;
    const client = makeMockClient(async () => {
      if (++attempts < 3) throw new NetworkTimeoutError();
      return jsonResponse({ results: [] });
    });
    const ui = renderWithDb(<SearchScreen />, t.db, client);
    fireEvent.changeText(ui.getByTestId("search-input"), "人");
    for (let n = 1; n <= 2; n++) {
      const retry = await ui.findByTestId("search-server-grid-retry");
      expect(attempts).toBe(n);
      fireEvent.press(retry);
    }
    await ui.findByTestId("search-server-grid-empty");
    expect(attempts).toBe(3);
    expect(ui.queryByTestId("search-server-grid-error")).toBeNull();
  });

  it("offers phone search during a slow connection without reporting an error or an empty result", async () => {
    const onPhone = jest.fn();
    const client = makeMockClient(() => new Promise<Response>(() => undefined));
    const ui = renderWithDb(<SearchScreen onPhone={onPhone} />, t.db, client);
    fireEvent.changeText(ui.getByTestId("search-input"), "人");
    await ui.findByTestId("search-waiting", {}, { timeout: 4000 });
    expect(ui.queryByTestId("search-server-grid-error")).toBeNull();
    expect(ui.queryByTestId("search-server-grid-retry")).toBeNull();
    expect(ui.queryByTestId("search-offline-empty")).toBeNull();
    fireEvent.press(ui.getByTestId("search-on-phone"));
    expect(onPhone).toHaveBeenCalledWith("人");
  });

  it("holds searches when the computer profile is unreachable and reloads it before retry", async () => {
    useAuthStore.setState({ userId: 1 });
    let profiles = 0, searches = 0;
    const client = makeMockClient(async url => {
      if (url.includes("/user/1/")) {
        if (++profiles === 1) throw new NetworkTimeoutError();
        return jsonResponse({ ...SELF_USER, semantic_search_topk: 0 });
      }
      searches++;
      return jsonResponse({ results: [] });
    });
    const ui = renderWithDb(<SearchScreen />, t.db, client);
    fireEvent.changeText(ui.getByTestId("search-input"), "人");
    fireEvent.press(await ui.findByTestId("search-server-grid-retry"));
    expect(searches).toBe(0);
    await ui.findByTestId("search-server-grid-empty");
    expect(ui.getByTestId("search-mode-ai")).toBeEnabled();
    expect(ui.queryByTestId("search-server-grid-error")).toBeNull();
    expect([profiles, searches]).toEqual([2, 1]);
  });

  it("does not mistake a server error for a lost connection or run a phone search without consent", async () => {
    const onPhone = jest.fn();
    const client = makeMockClient(async () => jsonResponse({}, 503));
    const ui = renderWithDb(<SearchScreen onPhone={onPhone} />, t.db, client);
    fireEvent.changeText(ui.getByTestId("search-input"), "人");
    expect(await ui.findByTestId("search-server-grid-error")).toHaveTextContent(/^Computer search failed/);
    expect(onPhone).not.toHaveBeenCalled();
    fireEvent.changeText(ui.getByTestId("search-input"), "  人像  ");
    fireEvent.press(ui.getByTestId("search-on-phone"));
    expect(onPhone).toHaveBeenCalledWith("人像");
  });

  it("shows seeded recent searches and clears them", async () => {
    pushRecentSearch(t.db, "oslo");
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db);

    // Empty query → recent chips render from app_meta.
    await waitFor(() => expect(getByTestId("search-recent-oslo")).toBeTruthy());

    fireEvent.press(getByTestId("search-recent-clear"));
    // The clear write lands in app_meta (reactive re-render needs the live
    // listener, which the test subscribe stubs out — assert the DB instead).
    expect(getRecentSearches(t.db)).toEqual([]);
  });

  it("prompts the user when there is nothing typed and no history", async () => {
    const { getByTestId, getByText } = renderWithDb(<SearchScreen />, t.db);

    await waitFor(() => expect(getByTestId("search-intro")).toBeTruthy());
    expect(getByTestId("search-recent-empty")).toBeTruthy();
    expect(getByText("Search your library")).toBeTruthy();
  });

  it("clears the field with the clear button", async () => {
    const { getByTestId, queryByTestId } = renderWithDb(<SearchScreen />, t.db);
    const input = getByTestId("search-input");

    expect(queryByTestId("search-clear")).toBeNull();
    fireEvent.changeText(input, "oslo");
    expect(getByTestId("search-clear")).toBeTruthy();

    fireEvent.press(getByTestId("search-clear"));
    await waitFor(() => expect(getByTestId("search-intro")).toBeTruthy());
    expect(input.props.value).toBe("");
  });

  it("tapping a recent search runs it", async () => {
    setOnline(false);
    pushRecentSearch(t.db, "oslo");
    const { getByTestId } = renderWithDb(<SearchScreen />, t.db);

    fireEvent.press(getByTestId("search-recent-oslo"));
    await waitFor(() => expect(getByTestId("search-offline")).toBeTruthy());
  });
});
