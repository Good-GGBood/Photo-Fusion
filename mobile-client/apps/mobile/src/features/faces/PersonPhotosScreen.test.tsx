import { act, cleanup, fireEvent, waitFor } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { FusionPersonPhotosPage } from "@librephotos/api-client";
import { PersonPhotosScreen } from "./PersonPhotosScreen";
import { createTestDb, type TestDb } from "@/db/test-db";
import { renderWithDb, makeMockClient, jsonResponse, mockRouter } from "@/test/test-utils";
import { viewerContext } from "@/features/viewer/context";
import i18n from "@/i18n";
import { isRecord } from "@/lib/guards";
import { grantTestAccount } from "@/test/grants";
import { rememberAccountPermissions } from "@/features/albums/accountPermissions";
jest.mock("@/sync/triggers", () => ({ notifyOutboxWrite: jest.fn() }));
// Session/token refresh has separate integration coverage; these tests exercise
// authorization and native person membership without asynchronous image headers.
jest.mock("@/hooks/use-access-token", () => ({ useAccessToken: () => null }));
const mockRefresh=jest.fn(),mockMore=jest.fn();
const page=FusionPersonPhotosPage.parse({person:{id:51,name:"同一人物",face_url:null,face_photo_url:null,face_count:2,fusion_revision:"a".repeat(64),fusion_library:"测试图库"},results:[{id:"11111111-1111-4111-8111-111111111111",image_hash:"photo_one",aspectRatio:1.5},{id:"22222222-2222-4222-8222-222222222222",image_hash:"photo_two",aspectRatio:1.2}],photo_count:135,next_cursor:"signed.next",evaluated_at:1800000000});
const initial={page,items:page.results,online:true,cached:false,canMore:true,loading:false,moreLoading:false,error:"",savedAt:1800000000000,stale:false,total:135,refresh:mockRefresh,more:mockMore,client:makeMockClient(async()=>jsonResponse({},404))};
let mockFeed={...initial};
jest.mock("./usePersonPhotos",()=>({usePersonPhotos:()=>mockFeed}));
describe("native person photo screen",()=>{
  let database:TestDb;
  beforeEach(()=>{database=createTestDb();grantTestAccount(database.db, { upload:false,edit:true,delete:false,share:false });mockFeed={...initial};mockRefresh.mockClear();mockMore.mockClear();mockRouter().push.mockClear();mockRouter().replace.mockClear();});
  afterEach(async()=>{await act(async()=>{});cleanup();database.close();});
  it("shows the person's photos and paging without offering merging to a read-only account",()=>{
    grantTestAccount(database.db,{upload:true,edit:false,delete:true,share:true});
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,mockFeed.client);
    expect(screen.getByTestId("person-readonly")).toBeTruthy();
    expect(screen.getByTestId(`tile-${page.results[0].id}`)).toBeTruthy();
    expect(screen.queryByTestId("person-merge")).toBeNull();
    fireEvent.press(screen.getByTestId("person-more"));expect(mockMore).toHaveBeenCalled();
  });
  it.each(["during lookup","at confirmation"])("does not merge after edit rights are revoked %s",async moment=>{
    database.db.run(sql`INSERT INTO person(id,name,face_count) VALUES(71,'Target',3)`);
    let finish:(response:Response)=>void=()=>{throw new Error("lookup not started");};
    const lookup=jest.fn(),post=jest.fn();
    const api=makeMockClient(async(url)=>{
      if(url.endsWith("/persons/71/")){lookup();return new Promise<Response>(resolve=>{finish=resolve;});}
      if(url.endsWith("/persons/71/merge/")){post();return jsonResponse({moved:2,photo_count:2,write_queued:false});}
      return jsonResponse({},404);
    });mockFeed={...mockFeed,client:api};
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,api);
    fireEvent.press(screen.getByTestId("person-merge"));fireEvent.press(screen.getByTestId("assign-person-71"));
    await waitFor(()=>expect(lookup).toHaveBeenCalled());
    const revoke=()=>rememberAccountPermissions(database.db,JSON.stringify(["https://test.local",1]),{upload:true,edit:false,delete:true,share:true});
    await act(async()=>{if(moment==="during lookup")revoke();finish(jsonResponse({...page.person,id:71,name:"Target"}));});
    if(moment==="at confirmation"){
      await waitFor(()=>expect(screen.getByTestId("person-merge-confirm")).toBeTruthy());
      revoke();fireEvent.press(screen.getByTestId("person-merge-confirm"));
    }else expect(screen.queryByTestId("person-merge-confirm")).toBeNull();
    expect(post).not.toHaveBeenCalled();expect(mockRouter().replace).not.toHaveBeenCalled();
  });
  it("opens the viewer with only this person's loaded membership and returns to people on a cold route",()=>{
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,mockFeed.client);
    expect(screen.getByTestId("person-title")).toHaveTextContent("同一人物");
    fireEvent.press(screen.getByTestId(`tile-${page.results[0].id}`));
    const route=mockRouter().push.mock.calls.at(-1)?.[0];
    if(!isRecord(route)||!isRecord(route.params)||typeof route.params.vc!=="string"||typeof route.params.id!=="string")throw new Error("Expected a bounded photo viewer route");
    expect(viewerContext(route.params.vc,route.params.id)?.map(slide=>slide.remote_id)).toEqual(page.results.map(photo=>photo.id));
    globalThis.__mockCanGoBack=false;fireEvent.press(screen.getByTestId("person-back"));expect(mockRouter().replace).toHaveBeenCalledWith("/albums/people/all");globalThis.__mockCanGoBack=true;
    fireEvent.press(screen.getByTestId("person-more"));expect(mockMore).toHaveBeenCalledTimes(1);
  });
  it("labels saved offline membership in Chinese and disables live refresh and merging",async()=>{
    await i18n.changeLanguage("zh-Hans");mockFeed={...mockFeed,online:false,cached:true,canMore:false};
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,mockFeed.client);
    expect(screen.getByTestId("person-offline")).toHaveTextContent("当前离线，显示已保存的人物照片。联网刷新后查看最新归属。");expect(screen.getByTestId("person-cached")).toBeTruthy();
    fireEvent.press(screen.getByTestId("person-refresh"));expect(mockRefresh).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("person-merge"));expect(screen.queryByTestId("assign-name-sheet")).toBeNull();expect(screen.queryByTestId("person-more")).toBeNull();
  });
  it("shows an inaccessible-person error and keeps refresh available",()=>{
    mockFeed={...mockFeed,error:"fusion.smart.missing",canMore:false};
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,mockFeed.client);
    expect(screen.getByTestId("person-error")).toHaveTextContent("This person is missing or inaccessible. Saved results have been cleared.");fireEvent.press(screen.getByTestId("person-refresh"));expect(mockRefresh).toHaveBeenCalledTimes(1);
  });
  it("previews the selected person identity and merges with both displayed revisions",async()=>{
    database.db.run(sql`INSERT INTO person(id,name,face_count) VALUES(71,'保留人物',3)`);
    let body:unknown;
    const api=makeMockClient(async(url,init)=>{
      if(url.endsWith("/persons/71/"))return jsonResponse({...page.person,id:71,name:"保留人物",fusion_revision:"b".repeat(64)});
      if(url.endsWith("/persons/71/merge/")){body=JSON.parse(String(init?.body));return jsonResponse({moved:2,photo_count:2,write_queued:false});}
      return jsonResponse({},404);
    });mockFeed={...mockFeed,client:api};
    const screen=renderWithDb(<PersonPhotosScreen id={51}/>,database.db,api);
    fireEvent.press(screen.getByTestId("person-merge"));fireEvent.press(screen.getByTestId("assign-person-71"));
    await waitFor(()=>expect(screen.getByTestId("person-merge-preview")).toHaveTextContent("Move 同一人物 into 保留人物 (#71, 测试图库)."));
    expect(body).toBeUndefined();fireEvent.press(screen.getByTestId("person-merge-confirm"));
    await waitFor(()=>expect(body).toMatchObject({person:51,fusion_preconditions:{persons:{51:"a".repeat(64),71:"b".repeat(64)}}}));
    if(!isRecord(body)||typeof body.fusion_operation_id!=="string")throw new Error("Expected a durable merge identity");
    expect(body.fusion_operation_id.length).toBeGreaterThanOrEqual(20);
    await waitFor(()=>expect(mockRouter().replace).toHaveBeenCalledWith("/albums/people/71"));
  });
});
