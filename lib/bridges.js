'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const {Bonjour} = require('bonjour-service');
const hap = require('./hap');
const {discover} = require('./devices');

const {normalizeId, validPort, validPin, privateHost, validateHosts} = require('./lan');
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

// Advertisements only supply candidates; credentials are never sent until a host is approved.
function remoteCandidates(services, addresses = localAddresses(), excluded = new Set()) {
  const candidates = new Map(), conflicts = new Set();
  for (const s of services) {
    const bridgeId = normalizeId(s.txt?.id);
    if (!bridgeId || excluded.has(bridgeId) || !validPort(s.port) || !Array.isArray(s.addresses)) continue;
    // HAP category 2 is a bridge; Homebridge standalone accessories can advertise other
    // categories, so accept any HAP endpoint on a host the user explicitly approves.
    for (const host of s.addresses) {
      if (!privateHost(host) || addresses.has(host)) continue;
      const key = host + ':' + bridgeId;
      if (candidates.has(key) && candidates.get(key).port !== s.port) conflicts.add(key);
      candidates.set(key,{host,bridgeId,port:s.port,name:String(s.name || 'HAP bridge').slice(0,100)});
    }
  }
  for (const key of conflicts) candidates.delete(key);
  // A single host/port cannot represent two bridge IDs.
  const counts = new Map();
  for (const c of candidates.values()) {
    const key = c.host + ':' + c.port;
    counts.set(key,(counts.get(key) || 0)+1);
  }
  return [...candidates.values()].filter(c => counts.get(c.host+':'+c.port) === 1).slice(0,256);
}

function approvedBridges(candidates, hosts, addresses = localAddresses(), excluded = new Set()) {
  const result = [];
  for (const h of hosts) {
    if (addresses.has(h.host)) continue;
    const discovered = candidates.filter(c => c.host === h.host);
    for (const c of discovered) {
      const explicit = h.bridges.find(b => b.bridgeId === c.bridgeId) ||
        h.bridges.find(b => !b.bridgeId && b.port === c.port);
      // A manual entry with another ID at this port is not a trusted match.
      if (h.bridges.some(b => b.port === c.port && b.bridgeId && b.bridgeId !== c.bridgeId)) continue;
      result.push({...c,hostName:h.name || h.host,pin:explicit?.pin || h.pin,
        name:explicit?.name || c.name,approved:true,
        manual:!!explicit && !explicit.bridgeId, fixedPort:!!explicit && explicit.port===c.port});
    }
    for (const b of h.bridges) {
      if (b.bridgeId && excluded.has(b.bridgeId)) continue;
      if (discovered.some(c => c.port === b.port || (b.bridgeId && c.bridgeId === b.bridgeId))) continue;
      result.push({...b,host:h.host,hostName:h.name || h.host,name:b.name || 'HAP port '+b.port,approved:true,manual:!b.bridgeId,fixedPort:true});
    }
  }
  // Reject cloned/ambiguous bridge IDs across approved hosts, not just duplicate IP/port.
  const owners = new Map();
  for (const b of result) if (b.bridgeId) {
    if (!owners.has(b.bridgeId)) owners.set(b.bridgeId,new Set());
    owners.get(b.bridgeId).add(b.host);
  }
  return result.filter(b => !b.bridgeId || owners.get(b.bridgeId).size === 1);
}

async function resolveBridges(configPath, browse = browseHap, remoteHosts = [], discoverRemote = false) {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const bridges = configuredBridges(config);
  const hosts = validateHosts(remoteHosts);
  let services = [];
  if (bridges.some(b => !b.port) || hosts.length || discoverRemote) {
    try { services = await browse(); } catch { /* fixed ports still work */ }
    const ports = advertisedPorts(services, bridges);
    for (const b of bridges) if (!b.port) b.port = ports.get(b.bridgeId);
  }
  const counts = new Map();
  for (const b of bridges) if (b.port) counts.set(b.port, (counts.get(b.port) || 0) + 1);
  for (const b of bridges) if (counts.get(b.port) > 1) b.port = undefined;
  const relayNames = new Set((config.platforms || []).filter(b => own(b) && !b._bridge)
    .flatMap(b => (Array.isArray(b.relays) ? b.relays : []).map(r => r?.name)));
  const excluded = new Set([normalizeId(config.bridge?.username), ...[...(config.platforms || []), ...(config.accessories || [])].map(b => normalizeId(b?._bridge?.username))]);
  const candidates = remoteCandidates(services,localAddresses(),excluded);
  const remoteBridges = approvedBridges(candidates,hosts,localAddresses(),excluded);
  return {bridges, remoteBridges, candidates, mainId: normalizeId(config.bridge?.username), relayNames};
}

async function discoverAccessories(configPath, browse = browseHap, inventory = hap.inventory, remoteHosts = []) {
  const {bridges, remoteBridges, candidates, mainId, relayNames} = await resolveBridges(configPath,browse,remoteHosts,true);
  const items = [], errors = [];
  const all = [...bridges,...remoteBridges];
  for (const h of remoteHosts) if (!remoteBridges.some(b=>b.host===h.host)) errors.push({bridgeName:h.name || h.host,host:h.host,message:'No unambiguous HAP bridge found. Check mDNS or add a manual HAP port.'});
  const pending = all.slice();
  async function worker() {
    while (pending.length) {
      const b = pending.shift();
      try {
        if (!validPort(b.port) || !validPin(b.pin)) throw Error('HAP port or PIN unavailable');
        for (const d of discover(await inventory(b))) {
          if (!b.host && b.bridgeId === mainId && relayNames.has(d.name)) continue;
          items.push({bridgeId:b.bridgeId, bridgeName:b.name, port:b.port, ...(b.host ? {host:b.host,hostName:b.hostName,manual:b.manual} : {}),
            deviceId:d.id, name:d.name, kind:d.advanced?.kind || d.kind,...(d.advanced?{lightProfile:'color'}:{}), type:d.serviceType === '49' ? 'Switch' : d.serviceType === '47' ? 'Outlet' : d.kind === 'LeakSensor' ? 'Water leak sensor' : d.kind === 'SmokeSensor' ? d.alarmType + ' (experimental)' : d.serviceType === '86' ? 'Occupancy sensor' : d.kind === 'LightSensor' ? 'Light sensor' : d.kind === 'AirQualitySensor' ? 'Air quality sensor' : d.advanced?.kind === 'ExtendedColorLight' ? 'Colour light' : d.advanced?.kind === 'ColorTemperatureLight' ? 'Colour temperature light' : d.kind});
        }
      } catch (e) {
        errors.push({bridgeName:b.name,host:b.host,message:String(e.message)});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(8,pending.length)},worker));
  items.sort((a,b) => a.name.localeCompare(b.name) || a.bridgeName.localeCompare(b.bridgeName) || a.deviceId.localeCompare(b.deviceId));
  return {items,errors,bridgeCount:all.length,candidates};
}

module.exports = {normalizeId, configuredBridges, advertisedPorts, browseHap, resolveBridges, discoverAccessories,remoteCandidates,approvedBridges};
