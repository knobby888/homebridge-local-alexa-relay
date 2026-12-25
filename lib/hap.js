'use strict';
const http = require('node:http');
const {privateHost} = require('./lan');

// Loopback or an explicitly approved private IPv4 address; no DNS or redirects.
function request(source, method, path, body) {
  const host = source.host || '127.0.0.1';
  if ((host !== '127.0.0.1' && (!privateHost(host) || source.approved !== true)) || !Number.isInteger(source.port) || source.port < 1 || source.port > 65535 ||
      !/^\d{3}-\d{2}-\d{3}$/.test(source.pin)) {
    return Promise.reject(new Error('Invalid local source port or PIN'));
  }
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      hostname: host, port: source.port, method, path,
      headers: {
        Authorization: source.pin,
        Accept: 'application/hap+json',
        ...(data ? {'Content-Type': 'application/hap+json', 'Content-Length': Buffer.byteLength(data)} : {})
      },
      agent: false
    }, res => {
      let size = 0;
      const chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          res.destroy(new Error('HAP response exceeds size limit'));
        } else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (![200, 204, 207].includes(res.statusCode)) {
          reject(new Error('HAP HTTP ' + res.statusCode + (res.statusCode === 470 || res.statusCode === 401 ? ' (check local UI accessory control and PIN)' : '')));
          return;
        }
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
        } catch { reject(new Error('Invalid HAP response')); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Local HAP request timed out')), 10000);
    req.once('close', () => clearTimeout(timer));
    req.once('error', reject);
    req.end(data);
  });
}

async function inventory(source) {
  const payload = await request(source, 'GET', '/accessories');
  if (!Array.isArray(payload?.accessories)) throw new Error('Invalid accessory inventory');
  return payload.accessories;
}

async function write(source, values) {
  const payload = await request(source, 'PUT', '/characteristics', {characteristics: values});
  if (payload === null) return;
  if (!Array.isArray(payload.characteristics)) throw new Error('Invalid HAP write response');
  // HAP returns 207 with one status per requested characteristic on partial failure.
  for (const value of values) {
    const result = payload.characteristics.find(x => x.aid === value.aid && x.iid === value.iid);
    if (!result || result.status !== 0) throw new Error('HAP refused characteristic write (' + (result?.status ?? 'missing status') + ')');
  }
}
module.exports = {request, inventory, write};
