import { fireEvent, waitFor } from "@testing-library/react-native";
import { SearchScreen } from "./SearchScreen";
import { createTestDb } from "@/db/test-db";
import { renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { useAuthStore } from "@/stores/auth";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";
import { z } from "zod";

it("saves and reloads an account's optional similarity filter", async () => {
  const db=createTestDb();globalThis.__mockNetworkConnected=true;useAuthStore.setState({userId:1});
  let threshold:number|null=null;const patches:unknown[]=[];
  const client=makeMockClient(async (url,init)=>{
    if(url.includes("/user/1/")){
      if(init?.method==="PATCH") { const body=z.object({fusion_search_min_similarity:z.number().nullable()}).parse(JSON.parse(String(init.body))); patches.push(body);threshold=body.fusion_search_min_similarity; }
      return jsonResponse({...SELF_USER,semantic_search_topk:100,fusion_search_min_similarity:threshold});
    }
    if(url.includes("/photos/searchlist/")) return jsonResponse({results:[],fusion_search:{mode:"semantic",reason:null}});
    return jsonResponse({},404);
  });
  try {
    const view=renderWithDb(<SearchScreen />,db.db,client);
    await waitFor(()=>expect(view.getByTestId("search-similarity-2")).toBeEnabled());
    fireEvent.press(view.getByTestId("search-similarity-2"));
    await waitFor(()=>expect(patches).toEqual([{fusion_search_min_similarity:0.26}]));
    await waitFor(()=>expect(view.getByTestId("search-similarity-2")).toBeSelected());
    fireEvent.press(view.getByTestId("search-similarity-0"));
    await waitFor(()=>expect(patches[1]).toEqual({fusion_search_min_similarity:null}));
    await waitFor(()=>expect(view.getByTestId("search-similarity-0")).toBeSelected());
    view.unmount();
  } finally {db.close();useAuthStore.setState({userId:null});}
});

it("does not offer a Photo Fusion filter on an older server", async () => {
  const db=createTestDb();globalThis.__mockNetworkConnected=true;useAuthStore.setState({userId:1});
  const client=makeMockClient(async url=>url.includes("/user/1/")?jsonResponse({...SELF_USER,semantic_search_topk:100}):jsonResponse({},404));
  try {
    const view=renderWithDb(<SearchScreen />,db.db,client);
    await waitFor(()=>expect(view.getByTestId("search-mode-ai")).toBeEnabled());
    expect(view.queryByTestId("search-similarity-0")).toBeNull();
    view.unmount();
  } finally {db.close();useAuthStore.setState({userId:null});}
});
