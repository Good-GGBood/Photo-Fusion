import { requestReceiverJson } from "./receiver-request";
import i18n from "@/i18n";

describe("receiver status transport", () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });
  it("recovers an empty successful GET without creating another job", async () => {
    const fetch = jest.fn().mockResolvedValueOnce({ ok: true, text: async () => "" })
      .mockResolvedValueOnce({ ok: true, text: async () => '{"state":"done"}' });
    global.fetch = fetch;
    await expect(requestReceiverJson("http://computer:8765", "test", "/v1/jobs/one")).resolves.toEqual({ state: "done" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, "http://computer:8765/v1/jobs/one", expect.objectContaining({ method: "GET" }));
    expect(fetch).toHaveBeenNthCalledWith(2, "http://computer:8765/v1/jobs/one", expect.objectContaining({ method: "GET" }));
  });
  it("does not repeat a POST whose response is empty", async () => {
    const fetch = jest.fn().mockResolvedValue({ ok: true, text: async () => "" });
    global.fetch = fetch;
    await expect(requestReceiverJson("http://computer:8765", "test", "/v1/jobs", "POST", {})).rejects.toThrow(i18n.t("fusion.statusIncomplete"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reports an authorization failure without retries", async () => {
    const fetch = jest.fn().mockResolvedValue({ ok: false, status: 401, text: async () => '{"error":"投递码无效"}' });
    global.fetch = fetch;
    await expect(requestReceiverJson("http://computer:8765", "test", "/v1/jobs/one")).rejects.toThrow("投递码无效");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
