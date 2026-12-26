import { probeReceiver, receiverAddress } from "./connection";
import i18n from "@/i18n";

describe("desktop receiver connection", () => {
  afterEach(() => jest.restoreAllMocks());
  it("rejects credential-bearing and non-root receiver addresses", () => {
    for (const value of ["file:///photo", "http://user:secret@host:8765", "http://host:8765/login", "http://host:8765/?token=secret", "host:8765"]) {
      expect(() => receiverAddress(value)).toThrow();
    }
    expect(receiverAddress(" http://192.168.1.10:8765/ ")).toBe("https://192.168.1.10:8765");
  });
  it("does not treat a different service as a usable receiver", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ service: "librephotos", version: "1.4.0" })));
    await expect(probeReceiver("http://192.168.1.10:8000")).rejects.toThrow(i18n.t("fusion.wrongService"));
  });
  it("verifies receiver identity and leaves authorization required", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ service: "photo-fusion-receiver", version: "0.6.0", authenticationRequired: true })));
    await expect(probeReceiver("http://192.168.1.10:8765")).resolves.toBe("0.6.0");
    expect(fetchMock.mock.calls[0][0]).toBe("https://192.168.1.10:8765/health");
  });
});
