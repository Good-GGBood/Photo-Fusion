/** @jest-environment node */
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { tokenStorage } from "@/lib/tokenStorage";
import { useSettingsStore } from "@/stores/settings";
import { runSync } from "../run";
import { runBackgroundPass } from "../background/tasks";
jest.mock("expo-task-manager",()=>({defineTask:jest.fn()}));
jest.mock("expo-background-task",()=>({BackgroundTaskResult:{Success:1,Failed:2}}));
jest.mock("@librephotos/api-client",()=>({userIdFromAccessToken:jest.fn(()=>7)}));
const mockOpenDbHandle=jest.fn<Pick<TestDb,"db"|"sqlite">,[]>();
jest.mock("@/db/client",()=>({openDb:()=>mockOpenDbHandle()}));
jest.mock("@/db/migrate",()=>({runMigrations:jest.fn(async()=>({ok:true,wiped:false}))}));
jest.mock("@/lib/tokenStorage",()=>({tokenStorage:{getRefreshToken:jest.fn(async()=>"refresh"),getAccessToken:jest.fn(async()=>"access")}}));
jest.mock("@/stores/settings",()=>({useSettingsStore:{getState:jest.fn()}}));
jest.mock("../run",()=>({runSync:jest.fn(async()=>null)}));
function settings(hydrateServerUrl:()=>Promise<string|null>):ReturnType<typeof useSettingsStore.getState>{
 const value:ReturnType<typeof useSettingsStore.getState>={serverUrl:null,theme:"system",themeReady:false,hydrateTheme:async()=>{},locale:"zh-Hans",thumbCapBytes:1024,
 setServerUrl:()=>{},hydrateServerUrl:async()=>{const server=await hydrateServerUrl();value.serverUrl=server;return server;},setTheme:()=>{},setLocale:async()=>{},hydrateLocale:async()=>{},setThumbCapBytes:()=>{}};
 return value;
}
let t:TestDb;
beforeEach(()=>{jest.clearAllMocks();t=createTestDb();mockOpenDbHandle.mockReturnValue({db:t.db,sqlite:t.sqlite});});
afterEach(()=>t.close());
it("restores the persisted server address before a cold headless sync",async()=>{
 const order:string[]=[];const hydrate=jest.fn(async()=>{order.push("hydrate");return "http://computer:8000";});
 jest.mocked(useSettingsStore.getState).mockReturnValue(settings(hydrate));
 jest.mocked(runSync).mockImplementationOnce(async()=>{order.push("sync");return null;});await runBackgroundPass();
 expect(order).toEqual(["hydrate","sync"]);expect(runSync).toHaveBeenCalledWith(t.db,expect.objectContaining({userId:7,maxJobs:30}));
});
it("records a missing computer address instead of reporting false success",async()=>{
 jest.mocked(useSettingsStore.getState).mockReturnValue(settings(async()=>null));
 await expect(runBackgroundPass()).rejects.toThrow("电脑地址");expect(runSync).not.toHaveBeenCalled();
 expect(t.db.get(sql`SELECT COUNT(*) AS n FROM sync_log WHERE op='background' AND level='warn'`)).toEqual({n:1});
});
it("does not load settings or run a backup when signed out",async()=>{
 jest.mocked(tokenStorage.getRefreshToken).mockResolvedValueOnce(null);await runBackgroundPass();expect(useSettingsStore.getState).not.toHaveBeenCalled();expect(runSync).not.toHaveBeenCalled();
});
