/** @jest-environment node */
import { AppState } from "react-native";
import { foregroundSleep, runtimeYield } from "../runtime-yield";
import { resetActivityForTests } from "../activity";
jest.mock("react-native",()=>({AppState:{currentState:"active",addEventListener:jest.fn(()=>({remove:jest.fn()}))}}));
beforeEach(()=>{jest.useFakeTimers();jest.clearAllMocks();AppState.currentState="active";resetActivityForTests();});
afterEach(()=>jest.useRealTimers());
it("uses no JS timer while the app is backgrounded",async()=>{
 AppState.currentState="background";await runtimeYield();expect(jest.getTimerCount()).toBe(0);expect(AppState.addEventListener).not.toHaveBeenCalled();
});
it("releases a pending foreground yield immediately when Android suspends the app",async()=>{
 let completed=false;const waiting=foregroundSleep(5000).then(()=>{completed=true;});expect(jest.getTimerCount()).toBe(1);
 AppState.currentState="background";const listener=jest.mocked(AppState.addEventListener).mock.calls[0][1];listener("background");await waiting;
 expect(completed).toBe(true);expect(jest.getTimerCount()).toBe(0);expect(jest.mocked(AppState.addEventListener).mock.results[0].value.remove).toHaveBeenCalled();
});
it("still hands the UI a real macrotask while visible",async()=>{
 let completed=false;const waiting=foregroundSleep(0).then(()=>{completed=true;});expect(completed).toBe(false);jest.runOnlyPendingTimers();await waiting;expect(completed).toBe(true);expect(jest.getTimerCount()).toBe(0);
});
