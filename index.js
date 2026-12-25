'use strict';
const hap = require('./lib/hap');
const {normalizeId, resolveBridges} = require('./lib/bridges');
const {validateHosts, privateHost, validPin} = require('./lib/lan');
const {discover, toPercent, clamp} = require('./lib/devices');
const PLUGIN = 'homebridge-local-alexa-relay';
const PLATFORM = 'LocalAlexaRelay';
const clean = v => typeof v === 'string' ? v.trim() : '';
const validId = v => /^[a-zA-Z0-9_-]{1,48}$/.test(v);
const serviceId = v => /^\d+\.\d+$/.test(v);
const stateKey = x => JSON.stringify(x);

module.exports = api => api.registerPlatform(PLUGIN, PLATFORM, LocalAlexaRelay);

function validateConfig(config) {
  const c = config || {};
  const remoteHosts = validateHosts(c.remoteHosts);
  const ids = new Set(), ports = new Set(), bridgeIds = new Set(), relays = new Set();
  if (c.sources !== undefined && !Array.isArray(c.sources)) throw Error('sources must be an array');
  if (c.relays !== undefined && !Array.isArray(c.relays)) throw Error('relays must be an array');
  const sources = (c.sources || []).map(s => {
    const id = clean(s?.id);
    if (!validId(id) || ids.has(id)) throw Error('Each source needs a distinct ID (letters, numbers, - or _)');
    const host = s.host || '';
    if (host && (!privateHost(host) || !remoteHosts.some(h => h.host === host))) throw Error('Source ' + id + ' requires an approved private host');
    if (host && s.pin !== undefined && !validPin(s.pin)) throw Error('Invalid source PIN');
    const bridgeId = normalizeId(s.bridgeId);
    if (s.bridgeId !== undefined) {
      if (!bridgeId || bridgeIds.has(bridgeId)) throw Error('Source ' + id + ' needs a distinct valid bridge ID');
      bridgeIds.add(bridgeId);
    } else {
      if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535 || ports.has(host + ':' + s.port)) throw Error('Source ' + id + ' needs a distinct valid local HAP port');
      if (!host && !validPin(s.pin)) throw Error('Source ' + id + ' needs its Homebridge PIN');
      ports.add(host + ':' + s.port);
    }
    ids.add(id);
    if (s.devices !== undefined && !Array.isArray(s.devices)) throw Error('Source ' + id + ': devices must be an array');
    const devices = new Map();
    for (const d of s.devices || []) {
      const deviceId = clean(d?.deviceId);
      if (!serviceId(deviceId) || devices.has(deviceId) || !clean(d.expectedName)) throw Error('Source ' + id + ': each selected device requires a distinct ID and expected name');
      devices.set(deviceId, {expectedName: clean(d.expectedName), name: clean(d.name)});
    }
    return {id, bridgeId, host, port:bridgeId ? undefined : s.port, pin:host ? s.pin : bridgeId ? undefined : s.pin, devices, queue:Promise.resolve(), logged:null, lastError:'', last:new Map(), missing:new Set()};
  });
  const relayList = (c.relays || []).map(r => {
    const id = clean(r?.id), name = clean(r?.name);
    if (!validId(id) || relays.has(id) || !name) throw Error('Each relay needs a distinct ID and name');
    relays.add(id); return {id,name};
  });
  const pollSeconds = Number(c.pollSeconds ?? 10);
  if (!Number.isFinite(pollSeconds) || pollSeconds < 5 || pollSeconds > 120) throw Error('pollSeconds must be between 5 and 120');
  return {sources, remoteHosts, relays:relayList, pollMs:pollSeconds * 1000};
}
module.exports.validateConfig = validateConfig;

class LocalAlexaRelay {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.matter = api.matter;
    this.hapCache = new Map();
    this.matterCache = new Map();
    this.registered = new Map();
    this.cachedAvailability = new Map();
    this.stopped = false;
    this.timer = undefined;
    this.hap = api.hap;
    this.ready = false;
    try { this.config = validateConfig(config); }
    catch (e) { log.error('Configuration error: ' + e.message); return; }
    api.on('didFinishLaunching', () => {
      this.start().catch(e => log.error('Startup failed: ' + e.message));
    });
    api.on('shutdown', () => { this.stopped = true; clearTimeout(this.timer); });
  }
  configureAccessory(accessory) { this.hapCache.set(accessory.UUID, accessory); }
  configureMatterAccessory(accessory) { this.matterCache.set(accessory.UUID, accessory); }
  uuid(key) { return this.hap.uuid.generate(PLUGIN + ':' + key); }
  async start() {
    if (!this.matter || !this.api.isMatterEnabled?.()) {
      this.log.error('Matter is disabled. Enable Matter for this plugin bridge and restart. No devices were changed.');
      return;
    }
    if (this.config.relays.length && this.api.isHapEnabled?.() === false) {
      this.log.error('HomeKit/HAP is disabled for this bridge. Enable HAP to use Apple Home automation relays.');
      return;
    }
    // Only remove endpoints explicitly absent from configuration. A failed
    // source never causes deletion or re-pairing of an existing endpoint.
    const wanted = new Set(this.config.relays.map(r => this.uuid('relay:' + r.id)));
    for (const src of this.config.sources) {
      for (const id of src.devices.keys()) wanted.add(this.uuid('source:' + src.id + ':' + id));
    }
    const oldMatter = [...this.matterCache.values()].filter(a => !wanted.has(a.UUID));
    if (oldMatter.length) await this.matter.unregisterPlatformAccessories(PLUGIN, PLATFORM, oldMatter);
    const wantedRelays = new Set(this.config.relays.map(r => this.uuid('hap-relay:' + r.id)));
    const oldHap = [...this.hapCache.values()].filter(a => !wantedRelays.has(a.UUID));
    if (oldHap.length) this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, oldHap);
    for (const relay of this.config.relays) await this.makeRelay(relay);
    this.ready = true;
    await this.cycle();
  }
  async cycle() {
    if (this.stopped) return;
    try {
      // Share a single mDNS scan per cycle, without affecting manual sources on failure.
      let resolved;
      if (this.config.sources.some(s => s.bridgeId || s.host)) {
        try { resolved = await this.resolveSources(); }
        catch { resolved = {bridges:[],remoteBridges:[]}; }
      }
      await Promise.all(this.config.sources.map(s => this.enqueue(s, () => this.scan(s, resolved))));
    }
    catch (e) { this.log.error('Refresh failed: ' + e.message); }
    if (!this.stopped && this.config.sources.length) {
      this.timer = setTimeout(() => this.cycle(), this.config.pollMs);
      this.timer.unref?.();
    }
  }
  enqueue(source, action) {
    const next = source.queue.then(() => {
      if (this.stopped) throw Error('Plugin is shutting down');
      return action();
    });
    source.queue = next.catch(() => {});
    return next;
  }
  async markAvailable(uuid, available) {
    const entry = this.registered.get(uuid);
    if (!entry && !this.matterCache.has(uuid)) return;
    if ((entry ? entry.available : this.cachedAvailability.get(uuid)) === available) return;
    // Generic Matter cluster access is supported by Homebridge 2.6.
    await this.matter.updateAccessoryState(uuid, 'bridgedDeviceBasicInformation', {reachable: available});
    if (entry) entry.available = available;
    else this.cachedAvailability.set(uuid,available);
  }
  async sync(uuid, clusters, force = false) {
    const entry = this.registered.get(uuid);
    for (const [name, attributes] of Object.entries(clusters)) {
      const key = stateKey(attributes);
      if (force || entry.states.get(name) !== key) {
        await this.matter.updateAccessoryState(uuid, name, attributes);
        entry.states.set(name, key);
      }
    }
  }
  // Build once and re-register on every Homebridge start to restore handlers.
  async register(uuid, name, kind, clusters, handlers, identity) {
    const old = this.registered.get(uuid);
    if (old && (old.kind !== kind || old.identity !== identity)) {
      throw Error('Device identity or capabilities changed for ' + name + '; inspect configuration before re-exposing');
    }
    const cached = this.matterCache.get(uuid);
    if (cached?.context?.identity && cached.context.identity !== identity) {
      throw Error('Device identity changed for ' + name + '; remove it from the plugin configuration and restart before selecting the new device');
    }
    if (cached?.context?.kind && cached.context.kind !== kind) {
      throw Error('Device capabilities changed for ' + name + '; remove it from configuration and restart before re-adding');
    }
    if (!old) {
      const deviceType = this.matter.deviceTypes[kind];
      if (!deviceType) throw Error('Unsupported Matter device type ' + kind);
      const definition = {
        UUID: uuid, displayName:name, deviceType, manufacturer:'Local Alexa Relay',
        model:kind, serialNumber:uuid.replace(/-/g,''), clusters, handlers,
        context:{identity,kind}
      };
      await this.matter.registerPlatformAccessories(PLUGIN, PLATFORM, [definition]);
      this.registered.set(uuid,{kind,identity,states:new Map(),available:undefined});
      await this.sync(uuid, clusters, true);
      await this.markAvailable(uuid, true);
      this.log.info('Exposed to Matter: ' + name + ' (' + kind + ')');
    } else {
      await this.sync(uuid, clusters);
      await this.markAvailable(uuid, true);
    }
  }
  resolveSources() { return resolveBridges(this.api.user.configPath(), undefined, this.config.remoteHosts); }
  async connection(source, resolved) {
    if (!source.bridgeId && !source.host) return source;
    const {bridges,remoteBridges} = resolved || await this.resolveSources();
    const bridge = source.host
      ? remoteBridges?.find(b => b.host === source.host && (source.bridgeId ? b.bridgeId === source.bridgeId : b.port === source.port && b.fixedPort))
      : bridges.find(b => b.bridgeId === source.bridgeId);
    if (!bridge?.port || !bridge.pin) throw Error('Configured bridge is unavailable; check approved host, mDNS or manual HAP port');
    if (source.bridgeId && this.config.sources.some(s => !s.bridgeId && s.host === source.host && s.port === bridge.port)) {
      throw Error('Duplicate bridge: keep the original manual source and remove the automatic source');
    }
    return {...bridge,pin:source.host && source.pin ? source.pin : bridge.pin};
  }
  async scan(source, resolved) {
    try {
      const connection = await this.connection(source, resolved);
      const list = discover(await hap.inventory(connection));
      const summary = list.map(d => d.id + ' = ' + d.name + ' [' + d.kind + ']').join('; ');
      if (source.logged !== summary || source.lastError) {
        this.log.info('Local source ' + source.id + ': ' + (summary || '(no supported accessories)'));
        source.logged = summary;
      }
      source.lastError = '';
      const fresh = new Map();
      for (const d of list) {
        const selection = source.devices.get(d.id);
        if (!selection || selection.expectedName !== d.name) continue;
        fresh.set(d.id,d);
      }
      source.last = fresh;
      for (const [id, selection] of source.devices) {
        const uuid = this.uuid('source:' + source.id + ':' + id);
        const d = fresh.get(id);
        if (!d) {
          if (!source.missing.has(id)) this.log.warn('Source ' + source.id + ': selected device ' + id + ' (' + selection.expectedName + ') missing or name mismatch; not controlling it');
          source.missing.add(id);
          await this.markAvailable(uuid,false);
          continue;
        }
        source.missing.delete(id);
        try {
          await this.register(uuid, selection.name || d.name, d.kind, d.clusters, this.handlersFor(source,d,uuid), d.identity);
        } catch (e) {
          this.log.error('Cannot expose ' + d.name + ': ' + e.message);
          fresh.delete(id);
          await this.markAvailable(uuid,false);
        }
      }
    } catch (e) {
      if (source.lastError !== e.message) this.log.warn('Source ' + source.id + ' unavailable: ' + e.message);
      source.lastError = e.message;
      source.last.clear();
      for (const id of source.devices.keys()) {
        try { await this.markAvailable(this.uuid('source:' + source.id + ':' + id), false); } catch (err) { this.log.warn('Unable to update reachability: ' + err.message); }
      }
    }
  }
  handlersFor(source, device, uuid) {
    if (!device.chars.on) return {};
    const run = callback => this.enqueue(source, async () => {
      // Re-read immediately before a write. Never send a stale IID to an
      // accessory whose identity has changed since the last poll.
      const connection = await this.connection(source);
      const fresh = discover(await hap.inventory(connection)).find(d => d.id === device.id);
      if (!fresh || fresh.kind !== device.kind || fresh.identity !== device.identity ||
          !this.registered.get(uuid) || source.devices.get(device.id)?.expectedName !== fresh.name) {
        throw Error('Selected local device is unavailable or changed');
      }
      const values = callback(fresh).map(([iid,value]) => ({aid:fresh.aid,iid,value}));
      if (values.length) await hap.write(connection,values);
      // Matter handles command state; the next poll reconciles the real state.
      const entry = this.registered.get(uuid);
      entry.states.clear();
    });
    const onOff = {
      on: () => run(d => [[d.chars.on,true]]),
      off: () => run(d => [[d.chars.on,false]]),
      toggle: () => run(d => [[d.chars.on,!d.clusters.onOff.onOff]])
    };
    const handlers = {onOff};
    if (device.chars.level) {
      const setLevel = withOn => args => run(d => {
        if (!Number.isFinite(args?.level) || args.level < 0 || args.level > 254) throw Error('Invalid brightness');
        if (withOn && args.level === 0) return [[d.chars.on,false]];
        const changes = [[d.chars.level,toPercent(args.level)]];
        if (withOn) changes.push([d.chars.on,true]);
        return changes;
      });
      handlers.levelControl = {
        moveToLevel: setLevel(false),
        moveToLevelWithOnOff: setLevel(true),
        step: args => run(d => {
          if (![0,1].includes(args?.stepMode) || !Number.isFinite(args.stepSize)) throw Error('Invalid level step');
          const level = clamp(d.clusters.levelControl.currentLevel + (args.stepMode === 0 ? args.stepSize : -args.stepSize),1,254);
          return [[d.chars.level,toPercent(level)]];
        }),
      };
    }
    return handlers;
  }
  async makeRelay(relay) {
    const hapId = this.uuid('hap-relay:' + relay.id), uuid = this.uuid('relay:' + relay.id);
    let accessory = this.hapCache.get(hapId);
    if (!accessory) {
      accessory = new this.api.platformAccessory(relay.name,hapId);
      accessory.context = {relayId:relay.id,on:false};
      this.api.registerPlatformAccessories(PLUGIN,PLATFORM,[accessory]);
    }
    accessory.displayName = relay.name;
    const service = accessory.getService(this.hap.Service.Switch) || accessory.addService(this.hap.Service.Switch,relay.name);
    service.setCharacteristic(this.hap.Characteristic.Name,relay.name);
    const c = service.getCharacteristic(this.hap.Characteristic.On);
    let on = accessory.context.on === true;
    const save = next => {
      on = !!next;
      accessory.context.on = on;
      this.api.updatePlatformAccessories([accessory]);
      c.updateValue(on);
    };
    c.updateValue(on);
    c.onGet(() => on);
    c.onSet(async value => {
      save(value);
      if (this.registered.has(uuid)) await this.sync(uuid,{onOff:{onOff:on}},true);
    });
    await this.register(uuid,relay.name,'OnOffOutlet',{onOff:{onOff:on}},{
      onOff:{
        on:async () => {save(true); this.registered.get(uuid)?.states.clear();},
        off:async () => {save(false); this.registered.get(uuid)?.states.clear();},
        toggle:async () => {save(!on); this.registered.get(uuid)?.states.clear();}
      }
    },'relay:'+relay.id);
    this.log.info('Relay '+relay.name+': create Apple Home automations to link its on/off state to the native accessory.');
  }
}

module.exports.LocalAlexaRelay = LocalAlexaRelay;
