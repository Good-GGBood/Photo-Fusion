import { parseConnectionQr } from "./connection-qr";

const valid = "PF1|https://192.168.137.1:8000|0123456789ABCDEF1234";
it("reads the desktop format", () => {
  expect(parseConnectionQr(valid)).toEqual({
    origin: "https://192.168.137.1:8000", code: "0123456789ABCDEF1234",
  });
});
it.each([
  null, 1, "https://example.com", valid + " ", valid.slice(1), valid + "|password",
  valid.replace("https", "http"), valid.replace("8000", "8765"), valid.replace("8000", "8000/?x"),
  ...["localhost", "127.0.0.1", "8.8.8.8", "172.32.0.1", "10.1.1.256", "10.1.1.01",
    "10.2.3.4@192.168.0.1", "192.168.0.1.example.com"].map(host => valid.replace("192.168.137.1", host)),
])("rejects non-pairing input %#", input => expect(parseConnectionQr(input)).toBeNull());
