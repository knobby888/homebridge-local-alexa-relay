'use strict';
const {isIPv4} = require('node:net');
const privateHost = host => {
  if (typeof host !== 'string' || !isIPv4(host)) return false;
  const [a,b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
const validPort = p => Number.isInteger(p) && p > 0 && p <= 65535;
const validPin = p => typeof p === 'string' && /^\d{3}-\d{2}-\d{3}$/.test(p);
const normalizeId = value => {
  const id = typeof value === 'string' ? value.replace(/[:-]/g,'').toUpperCase() : '';
  return /^[0-9A-F]{12}$/.test(id) ? id : '';
};
function validateHosts(input = []) {
  if (!Array.isArray(input) || input.length > 32) throw Error('Approved hosts must be an array of at most 32 entries');
  const seen = new Set();
  return input.map(h => {
    if (!privateHost(h?.host) || seen.has(h.host)) throw Error('Each approved host needs a distinct private IPv4 address');
    if (!validPin(h.pin)) throw Error('Each approved host needs its Homebridge PIN');
    seen.add(h.host);
    const ports = new Set(), ids = new Set();
    if (h.bridges !== undefined && (!Array.isArray(h.bridges) || h.bridges.length > 64)) throw Error('Manual bridges must be an array of at most 64 entries');
    const bridges = (h.bridges || []).map(b => {
      if (!validPort(b?.port) || ports.has(b.port)) throw Error('Each manual bridge needs a distinct valid HAP port');
      const bridgeId = normalizeId(b.bridgeId);
      if (b.bridgeId && (!bridgeId || ids.has(bridgeId))) throw Error('Invalid or duplicate manual bridge ID');
      if (b.pin && !validPin(b.pin)) throw Error('Invalid manual bridge PIN');
      ports.add(b.port); if (bridgeId) ids.add(bridgeId);
      return {port:b.port,bridgeId,pin:b.pin || h.pin,name:typeof b.name === 'string' ? b.name.trim().slice(0,100) : ''};
    });
    return {host:h.host,pin:h.pin,name:typeof h.name === 'string' ? h.name.trim().slice(0,100) : '',bridges};
  });
}
module.exports = {privateHost, validPort, validPin, normalizeId, validateHosts};
