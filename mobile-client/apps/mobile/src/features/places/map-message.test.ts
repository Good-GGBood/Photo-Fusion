import { parseMapMessage } from "./map-message";

it.each(["null", "[]", "42", '"tileerror"', "{", '{"type":"select","key":42}', '{"type":"select","key":{}}', '{"type":"unknown"}'])(
  "ignores invalid map bridge data: %s", text => { expect(parseMapMessage(text)).toBeNull(); },
);
it("accepts only string selections and known map events", () => {
  expect(parseMapMessage('{"type":"select","key":"51.5,-0.1"}')).toEqual({ type: "select", key: "51.5,-0.1" });
  expect(parseMapMessage('{"type":"tileready"}')).toEqual({ type: "tileready" });
  expect(parseMapMessage('{"type":"tileerror"}')).toEqual({ type: "tileerror" });
  expect(parseMapMessage('{"type":"attribution","url":"https://untrusted.invalid"}')).toEqual({ type: "attribution" });
});
it("keeps the bridge payload limit", () => {
  expect(parseMapMessage(JSON.stringify({ type: "select", key: "x".repeat(512) }))).toBeNull();
});
