'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const {Bonjour} = require('bonjour-service');
const hap = require('./hap');
const {discover} = require('./devices');

const normalizeId = value => {
  const id = typeof value === 'string' ? value.replace(/[:-]/g, '').toUpperCase() : '';
  return /^[0-9A-F]{12}$/.test(id) ? id : '';
};
const validPort = p => Number.isInteger(p) && p > 0 && p <= 65535;
const validPin = p => /^\d{3}-\d{2}-\d{3}$/.test(p || '');
const own = block => block?.platform === 'LocalAlexaRelay';

function configuredBridges(config) {
  const main = config.bridge || {};
  const result = new Map();
  const excluded = new Set();
  const blocks = [...(config.platforms || []), ...(config.accessories || [])];
  for (const block of blocks) {
    if (own(block) && block._bridge) excluded.add(normalizeId(block._bridge.username));
  }
  function add(bridge, name, pin) {
    const id = normalizeId(bridge?.username);
    if (!id || excluded.has(id) || bridge?.disabled === true) return;
    if (!result.has(id)) result.set(id, {
      bridgeId: id, name, port: validPort(bridge.port) ? bridge.port : undefined,
      pin: validPin(bridge.pin) ? bridge.pin : pin
    });
  }
  add(main, main.name || 'Main Homebridge', main.pin);
  for (const block of blocks) {
    if (block?._bridge) add(block._bridge, block._bridge.name || block.name || block.platform || block.accessory || 'Child bridge', main.pin);
  }
  return [...result.values()];
}

function localAddresses() {
  const addresses = new Set(['127.0.0.1','::1']);
  try {
    for (const a of Object.values(os.networkInterfaces()).flat().filter(Boolean)) addresses.add(a.address.split('%')[0]);
  } catch { /* restricted containers: accept only loopback advertisements */ }
  return addresses;
}

function advertisedPorts(services, bridges, addresses = localAddresses()) {
  const allowed = new Set(bridges.map(b => b.bridgeId));
  const ports = new Map(), conflicts = new Set();
  for (const s of services) {
    const id = normalizeId(s.txt?.id);
    if (!allowed.has(id) || !validPort(s.port) || !s.addresses?.some(a => addresses.has(a.split('%')[0]))) continue;
    if (ports.has(id) && ports.get(id) !== s.port) conflicts.add(id);
    ports.set(id, s.port);
  }
  for (const id of conflicts) ports.delete(id);
  return ports;
}

async function browseHap(timeout = 2200) {
  const found = [];
  let bonjour, browser;
  try {
    bonjour = new Bonjour({}, () => {});
    browser = bonjour.find({type:'hap'}, service => found.push(service));
    await new Promise(resolve => setTimeout(resolve, timeout));
    return found;
  } finally {
    browser?.stop();
    bonjour?.destroy();
  }
}

async function resolveBridges(configPath, browse = browseHap) {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const bridges = configuredBridges(config);
  if (bridges.some(b => !b.port)) {
    let ports = new Map();
    try { ports = advertisedPorts(await browse(), bridges); } catch { /* fixed ports still work */ }
    for (const b of bridges) if (!b.port) b.port = ports.get(b.bridgeId);
  }
  // An ambiguous local port must never be treated as two independent bridges.
  const counts = new Map();
  for (const b of bridges) if (b.port) counts.set(b.port, (counts.get(b.port) || 0) + 1);
  for (const b of bridges) if (counts.get(b.port) > 1) b.port = undefined;
  const relayNames = new Set((config.platforms || []).filter(b => own(b) && !b._bridge)
    .flatMap(b => (b.relays || []).map(r => r.name)));
  return {bridges, mainId: normalizeId(config.bridge?.username), relayNames};
}

async function discoverAccessories(configPath, browse = browseHap, inventory = hap.inventory) {
  const {bridges, mainId, relayNames} = await resolveBridges(configPath, browse);
  const items = [], errors = [];
  await Promise.all(bridges.map(async b => {
    try {
      if (!validPort(b.port) || !validPin(b.pin)) throw Error('HAP port or PIN unavailable');
      for (const d of discover(await inventory(b))) {
        // On the main bridge, conservatively exclude relay names belonging to this plugin.
        if (b.bridgeId === mainId && relayNames.has(d.name)) continue;
        items.push({bridgeId:b.bridgeId, bridgeName:b.name, port:b.port, deviceId:d.id, name:d.name, kind:d.kind, type:d.serviceType === '49' ? 'Switch' : d.serviceType === '47' ? 'Outlet' : d.kind});
      }
    } catch (e) {
      errors.push({bridgeName:b.name, message:String(e.message)});
    }
  }));
  items.sort((a,b) => a.name.localeCompare(b.name) || a.bridgeName.localeCompare(b.bridgeName) || a.deviceId.localeCompare(b.deviceId));
  return {items, errors, bridgeCount:bridges.length};
}

module.exports = {normalizeId, configuredBridges, advertisedPorts, browseHap, resolveBridges, discoverAccessories};
