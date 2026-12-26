import { toQR } from 'toqr';

// The only serialized data is the LAN origin and the public five-group
// verification code. Never serialize host status (accounts, tokens, paths).
export function phoneQr({ enabled, url, tlsCode } = {}) {
  if (enabled !== true || typeof url !== 'string' || typeof tlsCode !== 'string') return null;
  const host = /^https:\/\/([0-9.]+):8000$/.exec(url)?.[1];
  if (!host || !/^[A-F0-9]{4}( [A-F0-9]{4}){4}$/.test(tlsCode)) return null;
  const octets = host.split('.');
  if (octets.length !== 4 || octets.some(n => !/^(0|[1-9]\d{0,2})$/.test(n) || +n > 255)) return null;
  const [a, b] = octets.map(Number);
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return null;
  const payload = 'PF1|' + url + '|' + tlsCode.replaceAll(' ', '');
  const modules = toQR(payload, 0); // M correction. Leave four white modules around every side.
  const width = Math.sqrt(modules.length);
  let path = '';
  for (let i = 0; i < modules.length; i++) {
    if (modules[i]) path += 'M' + (i % width + 4) + ' ' + (Math.floor(i / width) + 4) + 'h1v1h-1z';
  }
  return { payload, size: width + 8, path };
}
