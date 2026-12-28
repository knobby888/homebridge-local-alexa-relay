'use strict';
const http = require('node:http');
const {privateHost} = require('./lan');

// Loopback or an explicitly approved private IPv4 address; no DNS or redirects.
function request(source, method, path, body, timeoutMs = 10000, withStatus = false) {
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
          const error = new Error('HAP HTTP ' + res.statusCode + (res.statusCode === 470 || res.statusCode === 401 ? ' (check local UI accessory control and PIN)' : ''));
          error.httpStatus = res.statusCode;
          reject(error);
          return;
        }
        try {
          const payload=chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
          resolve(withStatus ? {statusCode:res.statusCode,payload} : payload);
        } catch { reject(new Error('Invalid HAP response')); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Local HAP request timed out')), timeoutMs);
    req.once('close', () => clearTimeout(timer));
    req.once('error', reject);
    req.end(data);
  });
}

async function inventory(source) {
  const payload = await request(source, 'GET', '/accessories');
  if (!Array.isArray(payload?.accessories)) throw new Error('Invalid accessory inventory');
  // HAP instance IDs are unique within an accessory. Refuse ambiguous
  // inventories before discovery or control can pick an arbitrary match.
  const aids=new Set();
  for(const a of payload.accessories){
    if(!Number.isSafeInteger(a?.aid)||a.aid<1||aids.has(a.aid)||!Array.isArray(a.services))throw Error('Invalid or duplicate HAP accessory ID');
    aids.add(a.aid);
    const iids=new Set();
    for(const svc of a.services){
      if(!Number.isSafeInteger(svc?.iid)||svc.iid<1||iids.has(svc.iid)||!Array.isArray(svc.characteristics))throw Error('Invalid or duplicate HAP service ID');
      iids.add(svc.iid);
      for(const ch of svc.characteristics){
        if(!Number.isSafeInteger(ch?.iid)||ch.iid<1||iids.has(ch.iid))throw Error('Invalid or duplicate HAP characteristic ID');
        iids.add(ch.iid);
      }
    }
  }
  return payload.accessories;
}

// Read exactly the selected live characteristics rather than assuming a
// discovery snapshot is identical to the accessory panel's current reading.
async function readCharacteristics(source, targets) {
  if (!targets.length || targets.length > 64 || targets.some(t => !Number.isSafeInteger(t.aid) || t.aid < 1 || !Number.isSafeInteger(t.iid) || t.iid < 1)) throw Error('Invalid HAP characteristic targets');
  const ids = targets.map(t => t.aid + '.' + t.iid).join(',');
  const payload = await request(source, 'GET', '/characteristics?id=' + ids, undefined, 2000);
  if (!Array.isArray(payload?.characteristics)) throw Error('Invalid HAP characteristic response');
  const result = new Map();
  for (const t of targets) {
    const matches = payload.characteristics.filter(c => c.aid === t.aid && c.iid === t.iid);
    const c = matches.length === 1 ? matches[0] : undefined;
    result.set(t.aid + '.' + t.iid, c && (c.status === undefined || c.status === 0) && Object.hasOwn(c, 'value') ? {value:c.value,status:0} : {status:c?.status || -70402});
  }
  return result;
}

async function write(source, values) {
  const {statusCode,payload} = await request(source, 'PUT', '/characteristics', {characteristics: values},10000,true);
  if (statusCode===204&&payload===null) return;
  if (!Array.isArray(payload?.characteristics) || payload.characteristics.length!==values.length) throw new Error('Invalid or incomplete HAP write response');
  // HAP returns 207 with one status per requested characteristic on partial failure.
  for (const value of values) {
    const matches=payload.characteristics.filter(x=>x?.aid===value.aid&&x.iid===value.iid);
    const result=matches.length===1?matches[0]:undefined;
    if (!result || result.status !== 0) throw new Error('HAP refused characteristic write (' + (result?.status ?? 'missing status') + ')');
  }
}
module.exports = {request, inventory, readCharacteristics, write};
