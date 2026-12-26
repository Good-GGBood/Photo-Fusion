import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneQr } from "../src/fusion/phoneQr.js";

const host = { enabled: true, url: 'https://192.168.137.1:8000', tlsCode: '0123 4567 89AB CDEF 1234' };
test('QR only encodes the active address and public comparison code', () => {
  const qr = phoneQr({ ...host, accounts: [{ username: 'private' }], token: 'secret' });
  assert.equal(qr.payload, 'PF1|https://192.168.137.1:8000|0123456789ABCDEF1234');
  assert.equal(qr.size, 41);
  assert.ok(qr.path.startsWith('M4 4'));
  assert.notEqual(qr.path, phoneQr({ ...host, url: 'https://10.0.2.2:8000' }).path);
});
test('hide stale, disabled, non-LAN and malformed connection codes', () => {
  for (const diff of [{ enabled: false }, { tlsCode: '' }, { tlsCode: host.tlsCode + '0' },
    ...['127.0.0.1', '8.8.8.8', '192.168.0.300', '172.32.1.5', '10.0.1.01'].map(ip =>
      ({ url: 'https://' + ip + ':8000' })),
    { url: 'http://10.1.1.1:8000' }, { url: 'https://10.1.1.1:8765' }, { url: host.url + '?x' }]) {
    assert.equal(phoneQr({ ...host, ...diff }), null);
  }
});
