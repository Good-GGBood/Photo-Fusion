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
it.each(["ready", "painted", "uncovered", "covered"])("accepts the lifecycle event %s without extra fields", type => {
  expect(parseMapMessage(JSON.stringify({ type, data: "ignore" }))).toEqual({ type });
});
it("keeps the bridge payload limit", () => {
  expect(parseMapMessage(JSON.stringify({ type: "select", key: "x".repeat(512) }))).toBeNull();
});

it("restricts local map reads to bounded XYZ tiles", () => {
  const valid = { type: "atlas", id: 7, z: 14, x: 1234, y: 12 };
  expect(parseMapMessage(JSON.stringify(valid))).toEqual(valid);
  for (const patch of [{ id: 0 }, { z: 15 }, { x: -1 }, { y: 16384 },
    { z: "https://example.org" }, { x: "../base" }, { y: 0.1 }]) {
    expect(parseMapMessage(JSON.stringify({ ...valid, ...patch }))).toBeNull();
  }
});

it("bounds transfers to the local OSM region file protocol", () => {
  const render = { type: "render", token: "12345", id: 1, lat: 30, lon: 120, size: 0, zoom: 15 };
  const block = { type: "pack", token: "12345", id: 2, bytes: "QUJD", offset: 0 };
  for (const value of [render, { ...render, type: "save", size: 15000 }, block]) {
    expect(parseMapMessage(JSON.stringify(value))).toEqual(value);
  }
  for (const value of [
    { ...render, lat: -91 }, { ...render, lon: 181 }, { ...render, zoom: -1 },
    { ...render, size: 96 * 1048576 + 1 }, { ...block, token: "../file" },
    { ...block, offset: -1 }, { ...block, bytes: "a".repeat(262145) }, { ...block, bytes: "$" },
  ]) expect(parseMapMessage(JSON.stringify(value))).toBeNull();
});

it("keeps document selection under native control", () => {
  expect(parseMapMessage('{"type":"pick","id":3,"path":"ignored"}')).toEqual({ type: "pick", id: 3 });
  expect(parseMapMessage('{"type":"pick","id":-1}')).toBeNull();
});

it("limits cover requests to a group index and a document revision", () => {
  const request = { type: "cover", index: 0, revision: 4 };
  expect(parseMapMessage(JSON.stringify({ ...request, uri: "file:///untrusted" }))).toEqual(request);
  for (const invalid of [-1, "0", 0.5, 2 ** 53, null]) {
    expect(parseMapMessage(JSON.stringify({ ...request, index: invalid }))).toBeNull();
    expect(parseMapMessage(JSON.stringify({ ...request, revision: invalid }))).toBeNull();
  }
});
