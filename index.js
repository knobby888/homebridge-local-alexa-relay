'use strict';
const hap = require('./lib/hap');
const {Health,initHealth}=require('./lib/health');
const {subscribe} = require('./lib/events');
const {normalizeId, resolveBridges} = require('./lib/bridges');
const {validateHosts, privateHost, validPin} = require('./lib/lan');
const {discover, sensorTargets, alarmServices, toPercent, clamp} = require('./lib/devices');
const PLUGIN = 'homebridge-local-alexa-relay';
const PLATFORM = 'LocalAlexaRelay';
const clean = v => typeof v === 'string' ? v.trim() : '';
const validId = v => /^[a-zA-Z0-9_-]{1,48}$/.test(v);
const serviceId = v => /^\d+\.\d+$/.test(v);
const stateKey = x => JSON.stringify(x);
const ROUTE_TTL_MS = 30000;
const COMMAND_DEADLINE_MS = 5000;
const MAX_PENDING_COMMANDS = 64;
const sameRoute=(a,b)=>a&&b&&(a.host||'')===(b.host||'')&&a.port===b.port&&a.pin===b.pin;

module.exports = api => api.registerPlatform(PLUGIN, PLATFORM, LocalAlexaRelay);

function validateConfig(config) {
  const c = config || {};
  const remoteHosts = validateHosts(c.remoteHosts);
  const ids = new Set(), ports = new Set(), bridgeIds = new Set();
  if (c.sources !== undefined && !Array.isArray(c.sources)) throw Error('sources must be an array');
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
      if(d.lightProfile !== undefined && d.lightProfile !== 'color') throw Error('Invalid light profile');
      devices.set(deviceId, {expectedName: clean(d.expectedName), name: clean(d.name), lightProfile:d.lightProfile});
    }
    return {id, bridgeId, host, port:bridgeId ? undefined : s.port, pin:host ? s.pin : bridgeId ? undefined : s.pin, devices, queue:Promise.resolve(), logged:null, lastError:'', last:new Map(), missing:new Set()};
  });
  const pollSeconds = Number(c.pollSeconds ?? 10);
  if (!Number.isFinite(pollSeconds) || pollSeconds < 5 || pollSeconds > 120) throw Error('pollSeconds must be between 5 and 120');
  const sensorPollSeconds=Number(c.sensorPollSeconds??5);
  if(!Number.isInteger(sensorPollSeconds)||sensorPollSeconds<5||sensorPollSeconds>120)throw Error('sensorPollSeconds must be between 5 and 120');
  const startupDelay = Number(c.startupDelay ?? 0);
  if (!Number.isInteger(startupDelay) || startupDelay < 0 || startupDelay > 60) throw Error('startupDelay must be 0–60 seconds');
  return {sources, remoteHosts, pollMs:pollSeconds * 1000, sensorPollMs:sensorPollSeconds*1000, liveUpdates:c.liveUpdates !== false, startupDelay, matchHomeKitTemperature:c.matchHomeKitTemperature === true, commandTrace:c.commandTrace === true};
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
    this.availabilityTransitions = new Map();
    this.commandDeadlineMs=COMMAND_DEADLINE_MS;
    this.stopped = false;
    this.timer = undefined;
    this.hap = api.hap;
    this.ready = false;
    try { this.config = validateConfig(config); }
    catch (e) { log.error('Configuration error: ' + e.message); return; }
    for(const source of this.config.sources){initHealth(source);source.sensorReadings=new Map();source.alarmReadings=new Map();}
    this.health=new Health(this);
    if (Array.isArray(config?.tiles) && config.tiles.length) log.info('Temperature Tiles integration has been removed. Standalone Temperature Tile is unaffected.');
    if (Array.isArray(config?.relays) && config.relays.length) log.warn('Built-in Apple Home automation relays have been removed. External Homebridge Dummy switches are unaffected.');
    api.on('didFinishLaunching', () => {
      this.start().catch(e => log.error('Startup failed: ' + e.message));
    });
    api.on('shutdown', () => { this.stopped = true; clearTimeout(this.timer); for (const s of this.config.sources) {this.stopEvents(s);clearTimeout(s.recoveryTimer);clearTimeout(s.verifyTimer);} this.health.stop(); });
  }
  configureAccessory(accessory) { this.hapCache.set(accessory.UUID, accessory); }
  configureMatterAccessory(accessory) { this.matterCache.set(accessory.UUID, accessory); }
  uuid(key) { return this.hap.uuid.generate(PLUGIN + ':' + key); }
  async start() {
    if (!this.matter || !this.api.isMatterEnabled?.()) {
      this.log.error('Matter is disabled. Enable Matter for this plugin bridge and restart. No devices were changed.');
      return;
    }
    // Existing selected source IDs are unchanged. Former built-in relays are
    // obsolete; their cached endpoints belong to this platform only.
    const wanted = new Set();
    for (const src of this.config.sources) {
      for (const id of src.devices.keys()) wanted.add(this.uuid('source:' + src.id + ':' + id));
    }
    const oldMatter = [...this.matterCache.values()].filter(a => !wanted.has(a.UUID));
    if (oldMatter.length) await this.matter.unregisterPlatformAccessories(PLUGIN, PLATFORM, oldMatter);
    const oldHap = [...this.hapCache.values()];
    if (oldHap.length && this.api.isHapEnabled?.() !== false) this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, oldHap);
    // Restored alarm state is not a new alarm observation. Fail closed until
    // a validated source read, without replacing the cached alarm state.
    for(const a of this.matterCache.values())if(wanted.has(a.UUID)&&a.context?.kind==='SmokeSensor'){
      try{await this.markAvailable(a.UUID,false);}catch(e){this.log.warn('Unable to mark restored alarm unavailable: '+e.message);}
    }
    this.ready = true;
    this.startupUntil=Date.now()+this.config.startupDelay*1000;
    this.health.start();
    if (this.config.startupDelay) {
      this.timer=setTimeout(()=>this.cycle(),this.config.startupDelay*1000);this.timer.unref?.();
    } else await this.cycle();
  }
  pollPeriod(source) {
    const hasAlarm=[...source.devices.keys()].some(id=>source.alarmReadings.has(id)||this.matterCache.get(this.uuid('source:'+source.id+':'+id))?.context?.kind==='SmokeSensor');
    if(hasAlarm)return 5000;
    const sensorKinds=['TemperatureSensor','HumiditySensor'];
    const hasSensor=[...source.devices.keys()].some(id=>source.sensorReadings.has(id)||sensorKinds.includes(this.matterCache.get(this.uuid('source:'+source.id+':'+id))?.context?.kind));
    return hasSensor?Math.min(this.config.pollMs,this.config.sensorPollMs):this.config.pollMs;
  }
  async cycle(force=true) {
    if(this.stopped)return;
    // A faster sensor cadence is independent of ordinary sources; no duplicate
    // scans for a source already scanning or recovering.
    clearTimeout(this.timer);
    if(this.config.sources.length){
      this.timer=setTimeout(()=>this.cycle(false),1000);
      this.timer.unref?.();
    }
    const now=performance.now();
    const pending=this.config.sources.filter(s=>!s.pollQueued&&!s.recoverQueued&&(force||s.lastPollStartedAt===undefined||now-s.lastPollStartedAt>=this.pollPeriod(s)-10));
    const launch=(s,resolved,connection)=>{
      if(this.stopped||s.pollQueued||s.recoverQueued)return Promise.resolve();
      s.pollQueued=true;s.lastPollStartedAt=now;
      if(!connection)s.lastFullPollStartedAt=now;
      return this.enqueue(s,()=>this.scan(s,resolved,connection)).catch(e=>{
        if(!this.stopped)this.log.warn('Source '+s.id+' refresh failed: '+e.message);
      }).finally(()=>{s.pollQueued=false;});
    };
    // Fixed local manual sources need no mDNS and can start immediately.
    const manual=pending.filter(s=>!s.bridgeId&&!s.host).map(s=>launch(s));
    const automatic=pending.filter(s=>s.bridgeId||s.host);
    // Intermediate sensor-only polls may reuse a still-verified route without
    // extending its TTL. A normal full poll continues resolving bridge identity.
    const quick=automatic.filter(s=>!force&&s.route?.expires>now&&s.lastFullPollStartedAt!==undefined&&now-s.lastFullPollStartedAt<this.config.pollMs-10);
    const quickScans=quick.map(s=>launch(s,undefined,s.route.connection));
    const full=automatic.filter(s=>!quick.includes(s));
    let auto=[];
    if(full.length&&!this.resolvingCycle){
      this.resolvingCycle=true;
      let resolved;
      try{resolved=await this.resolveSources();}
      catch{resolved={bridges:[],remoteBridges:[]};}
      finally{this.resolvingCycle=false;}
      auto=full.map(s=>launch(s,resolved));
    }
    await Promise.all([...manual,...quickScans,...auto]);
  }
  clustersForPublication(device) {
    // Apply the optional display rounding only at the Matter boundary. Keep
    // discovery, source identity, original readings and all other devices intact.
    if(!this.config.matchHomeKitTemperature||device.kind!=='TemperatureSensor')return device.clusters;
    const measurement=device.clusters.temperatureMeasurement;
    // Round the original source value, not its already-rounded hundredths.
    // Math.round ties toward +Infinity; the result is in integer centi-degrees.
    const measuredValue=Math.round(device.rawValue*2)*50 || 0;
    return {...device.clusters,temperatureMeasurement:{...measurement,measuredValue}};
  }
  recordSensors(source,fresh) {
    for(const [id,selection] of source.devices){
      const d=fresh.get(id);
      const old=source.sensorReadings.get(id);
      const cached=this.matterCache.get(this.uuid('source:'+source.id+':'+id));
      const kind=d?.kind||old?.kind||cached?.context?.kind;
      if(kind!=='TemperatureSensor'&&kind!=='HumiditySensor')continue;
      const reading=d?.clusters[kind==='TemperatureSensor'?'temperatureMeasurement':'relativeHumidityMeasurement']?.measuredValue;
      const identity=this.registered.get(this.uuid('source:'+source.id+':'+id))?.identity||cached?.context?.identity;
      if(Number.isFinite(reading)&&(!identity||identity===d.identity)){
        const published=this.clustersForPublication(d)[kind==='TemperatureSensor'?'temperatureMeasurement':'relativeHumidityMeasurement'].measuredValue/100;
        const snapshot={name:selection.name||selection.expectedName,kind,value:reading/100,sentValue:published,rawValue:d.rawValue,inventoryValue:d.inventoryValue,readMode:d.readMode,lastAt:Date.now(),available:true};
        if((old?.sentValue??old?.value)===snapshot.sentValue){snapshot.matterValue=old.matterValue;snapshot.matterCheckedAt=old.matterCheckedAt;}
        source.sensorReadings.set(id,snapshot);
        this.verifyMatterSensor(source,id,snapshot);
      }else source.sensorReadings.set(id,{...old,name:selection.name||selection.expectedName,kind,value:old?.value??null,lastAt:old?.lastAt||0,available:false});
    }
  }
  recordAlarms(source,fresh) {
    for(const [id,selection] of source.devices){
      const d=fresh.get(id),old=source.alarmReadings.get(id);
      const cached=this.matterCache.get(this.uuid('source:'+source.id+':'+id));
      const profile=alarmServices[cached?.context?.identity?.split('|').at(-1)];
      if(d?.kind!=='SmokeSensor'&&!old&&!profile)continue;
      if(d?.kind==='SmokeSensor'){
        const next={name:selection.name||selection.expectedName,kind:d.alarmType,detected:d.detected,lowBattery:d.lowBattery??null,fault:d.fault,lastAt:Date.now(),available:true};
        if(old?.detected!==next.detected)this.log.info('Alarm monitor: '+next.name+' — '+(next.detected?'ALARM DETECTED':'no alarm reported by source'));
        source.alarmReadings.set(id,next);
      }else source.alarmReadings.set(id,{...old,name:selection.name||selection.expectedName,kind:old?.kind||profile?.label,detected:old?.detected??null,lastAt:old?.lastAt||0,available:false});
    }
  }
  verifyMatterSensor(source,id,snapshot) {
    // Diagnostic readback from the local Matter endpoint. Never wait for this
    // on the source queue or interfere with dummy switch command forwarding.
    if(typeof this.matter.getAccessoryState!=='function')return;
    if(snapshot.matterValue===snapshot.sentValue&&Date.now()-snapshot.matterCheckedAt<30000)return;
    const pending=source.matterSensorChecks||=new Set();
    if(pending.has(id))return;
    pending.add(id);
    const uuid=this.uuid('source:'+source.id+':'+id);
    const cluster=snapshot.kind==='TemperatureSensor'?'temperatureMeasurement':'relativeHumidityMeasurement';
    Promise.resolve().then(()=>this.matter.getAccessoryState(uuid,cluster)).then(state=>{
      const current=source.sensorReadings.get(id);
      // A newer reading or failed source makes this readback ambiguous.
      if(this.stopped||current!==snapshot||!current.available)return;
      if(!Number.isInteger(state?.measuredValue))return;
      current.matterValue=state.measuredValue/100;
      current.matterCheckedAt=Date.now();
      if(current.matterValue!==current.sentValue){
        // Retry only the local state publication on the next validated scan;
        // never issue a command to the physical accessory.
        this.registered.get(uuid)?.states.delete(cluster);
      }
    }).catch(()=>{}).finally(()=>pending.delete(id));
  }
  scheduleRecovery(source) {
    if(this.stopped||source.recoveryTimer||source.recoverQueued)return;
    const delay=Math.min(30000,2000*2**Math.min(source.recoveryAttempts||0,4));
    source.recoveryTimer=setTimeout(()=>{
      source.recoveryTimer=undefined;
      if(this.stopped)return;
      if(source.pollQueued){this.scheduleRecovery(source);return;}
      source.recoverQueued=true;
      source.recoveryAttempts=(source.recoveryAttempts||0)+1;
      this.enqueue(source,()=>this.scan(source)).catch(()=>{}).finally(()=>{
        source.recoverQueued=false;
        if(!this.stopped&&source.health.state!=='online')this.scheduleRecovery(source);
      });
    },delay);
    source.recoveryTimer.unref?.();
  }
  watchdog(now=Date.now()) {
    if(this.stopped||now<(this.startupUntil||0))return;
    for(const s of this.config.sources){
      const limit=Math.max(45000,this.pollPeriod(s)+30000);
      if(now-(s.health.lastScanAt||this.health.startedAt)>limit){
        if(s.health.state!=='stale'&&s.health.state!=='offline'){
          s.health.state='stale';
          this.log.warn('Source '+s.id+' has not completed a refresh; checking connection.');
          this.recordSensors(s,new Map());
          this.recordAlarms(s,new Map());
          // A stalled source queue must not prevent the watchdog from marking
          // its last known endpoints unavailable. Coalesced reachability
          // transitions guarantee that recovery can restore the latest state.
          for(const id of s.devices.keys()){
            const uuid=this.uuid('source:'+s.id+':'+id);
            this.markAvailable(uuid,false).catch(e=>this.log.warn('Unable to mark stale device unavailable: '+e.message));
          }
        }
        // Never start concurrent writes or duplicate queued scans to recover a
        // stalled source. Other sources remain independently scheduled.
        if(!s.pollQueued&&!s.recoverQueued)this.scheduleRecovery(s);
      }
    }
  }
  verifyOnNextRead(source,device,values) {
    const on=values.find(v=>v.iid===device.chars.on);
    if(!on||typeof on.value!=='boolean')return;
    if(source.pendingChecks.has(device.id))source.health.superseded++;
    source.pendingChecks.set(device.id,{identity:device.identity,expected:on.value,at:Date.now()});
    source.health.lastVerification='awaiting readback';
    if(source.verifyTimer||source.verifyQueued)return;
    source.verifyTimer=setTimeout(()=>{
      source.verifyTimer=undefined;
      if(this.stopped||!source.pendingChecks.size)return;
      if(source.pollQueued||source.recoverQueued)return; // existing scan will verify
      source.verifyQueued=true;
      this.enqueue(source,async()=>{
        if(!source.pendingChecks.size)return;
        const connection=source.route?.expires>performance.now()?source.route.connection:(!source.bridgeId&&!source.host?source:undefined);
        await this.scan(source,undefined,connection);
      }).catch(()=>{}).finally(()=>{source.verifyQueued=false;});
    },250);
    source.verifyTimer.unref?.();
  }
  traceCommand(stage,details) {
    // Whitelist the diagnostic fields at the call sites. Never print PINs,
    // connection objects, credentials or entire inventories.
    this.log.info('Command trace '+stage+' '+JSON.stringify(details));
  }
  recordVerification(source,list) {
    for(const [id,pending] of source.pendingChecks){
      const seen=list.get(id);
      const matched=seen?.identity===pending.identity&&seen.clusters.onOff?.onOff===pending.expected;
      if(matched){source.health.confirmed++;source.health.lastVerification='observed requested switch state';}
      else{source.health.unconfirmed++;source.health.lastVerification='requested state not observed';}
      if(this.config.commandTrace)this.traceCommand('readback',{
        source:source.id,deviceId:id,uuid:this.uuid('source:'+source.id+':'+id),
        name:source.devices.get(id)?.expectedName,observedName:seen?.name??null,
        expected:pending.expected,actual:seen?.clusters.onOff?.onOff??null,
        identityMatched:seen?.identity===pending.identity,matched
      });
      source.pendingChecks.delete(id);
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
    if (!this.registered.has(uuid) && !this.matterCache.has(uuid)) return;
    // Watchdog and source recovery can race. Serialize reachability per UUID
    // and coalesce to the latest requested state rather than issuing opposing
    // Matter updates concurrently.
    const pending=this.availabilityTransitions.get(uuid);
    if(pending){pending.desired=available;return pending.promise;}
    const current=()=>this.registered.has(uuid)?this.registered.get(uuid).available:this.cachedAvailability.get(uuid);
    if(current()===available)return;
    const transition={desired:available};
    transition.promise=Promise.resolve().then(async()=>{
      try{while(current()!==transition.desired){
        const wanted=transition.desired;
        await this.matter.updateAccessoryState(uuid,'bridgedDeviceBasicInformation',{reachable:wanted});
        const entry=this.registered.get(uuid);
        if(entry)entry.available=wanted;
        else this.cachedAvailability.set(uuid,wanted);
      }}finally{this.availabilityTransitions.delete(uuid);}
    });
    this.availabilityTransitions.set(uuid,transition);
    return transition.promise;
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
  rememberRoute(source,connection) {
    // Only routes resolved using the normal approval/bridge checks are cached.
    // Event traffic and repeated writes through the cache do not extend its life.
    if(source.bridgeId||source.host)source.route={connection,expires:performance.now()+ROUTE_TTL_MS};
  }
  async commandInventory(source,checkFresh=()=>{}) {
    const cached=source.route && source.route.expires>performance.now()?source.route.connection:undefined;
    if(!cached)source.route=undefined;
    let connection=cached||await this.connection(source);
    checkFresh();
    let inventory;
    try {
      inventory=await hap.inventory(connection);
    } catch (error) {
      source.route=undefined;
      if(!cached)throw error;
      checkFresh();
      // Rediscover only after an unsuccessful read, before any write is sent.
      // If the route is unchanged, return the original failure instead of retrying.
      const next=await this.connection(source);
      checkFresh();
      if(sameRoute(connection,next))throw error;
      connection=next;
      inventory=await hap.inventory(connection);
    }
    return {connection,inventory,fromCache:connection===cached};
  }
  async refreshSensorCharacteristics(source,connection,inventory) {
    const groups=sensorTargets(inventory,source.devices);
    if(!groups.length)return;
    const fallback=source.directReadFallback;
    for(const g of groups){
      if(g.alarm&&!source.alarmReadings.has(g.id))source.alarmReadings.set(g.id,{name:source.devices.get(g.id).name||source.devices.get(g.id).expectedName,kind:g.alarm.label,detected:null,lastAt:0,available:false});
      g.measurement.relayInventoryValue=g.measurement.value;
      g.measurement.relayReadMode='inventory fallback';
    }
    if(fallback&&sameRoute(fallback.connection,connection)&&fallback.until>Date.now()){
      for(const g of groups)if(g.alarm)g.measurement.status=-70402;
      return;
    }
    const targets=[...new Map(groups.flatMap(g=>[g.measurement,...g.health].map(c=>[g.aid+'.'+c.iid,{aid:g.aid,iid:c.iid}]))).values()];
    try{
      const batches=[];
      for(let i=0;i<targets.length;i+=64)batches.push(hap.readCharacteristics(connection,targets.slice(i,i+64)));
      const reads=new Map((await Promise.all(batches)).flatMap(m=>[...m]));
      source.directReadFallback=undefined;
      source.directReadError=undefined;
      for(const g of groups){
        for(const c of [g.measurement,...g.health]){
          const r=reads.get(g.aid+'.'+c.iid);
          c.status=r?.status??-70402;
          c.value=r?.value;
        }
        // Do not publish a fresh measurement when a requested fault/active
        // flag could not be read or the measurement itself failed.
        if(!g.alarm&&g.health.some(c=>c.status||c.value==null))g.measurement.status=-70402;
        g.measurement.relayReadMode='direct';
      }
    }catch(e){
      if([404,405,501].includes(e.httpStatus)){
        source.directReadFallback={connection,until:Date.now()+60000};
        if(!fallback||!sameRoute(fallback.connection,connection))this.log.warn('Source '+source.id+': direct sensor reads unsupported; temperature/humidity use inventory fallback; alarms require direct reads');
        for(const g of groups)if(g.alarm)g.measurement.status=-70402;
        return;
      }
      if(source.directReadError!==e.message)this.log.warn('Source '+source.id+': direct sensor read failed; holding last valid reading: '+e.message);
      source.directReadError=e.message;
      for(const g of groups)g.measurement.status=-70402;
    }
  }
  async scan(source, resolved, eventConnection) {
    const begun=performance.now();source.health.lastAttemptAt=Date.now();
    try {
      const connection = eventConnection || await this.connection(source, resolved);
      const inventory = await hap.inventory(connection);
      await this.refreshSensorCharacteristics(source,connection,inventory);
      const list = discover(inventory);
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
        const selected=selection.lightProfile==='color'?d.advanced:d;
        if(selected?.kind==='SmokeSensor'&&!source.alarmReadings.has(d.id))continue;
        if(selected) {
          const color=selected.clusters.colorControl,previous=source.last.get(d.id)?.clusters.colorControl;
          if(color&&previous&&color.currentHue!==undefined&&color.colorTemperatureMireds!==undefined) {
            const hsChanged=color.currentHue!==previous.currentHue||color.currentSaturation!==previous.currentSaturation;
            const ctChanged=color.colorTemperatureMireds!==previous.colorTemperatureMireds;
            color.colorMode=source.colorModes?.get(d.id)??(hsChanged?0:ctChanged?2:previous.colorMode);
          }
          source.colorModes?.delete(d.id);
          fresh.set(d.id,selected);
        }
      }
      source.last = fresh;
      this.recordVerification(source,fresh);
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
          await this.register(uuid, selection.name || d.name, d.kind, this.clustersForPublication(d), this.handlersFor(source,d,uuid), d.identity);
        } catch (e) {
          this.log.error('Cannot expose ' + d.name + ': ' + e.message);
          fresh.delete(id);
          await this.markAvailable(uuid,false);
        }
      }
      this.recordSensors(source,fresh);
      this.recordAlarms(source,fresh);
      if(source.health.state==='offline'||source.health.state==='stale')source.health.recoveries++;
      source.health.state='online';source.health.lastScanAt=Date.now();source.health.scanMs=Math.round(performance.now()-begun);
      source.recoveryAttempts=0;clearTimeout(source.recoveryTimer);source.recoveryTimer=undefined;
      if (!eventConnection) {
        this.rememberRoute(source,connection);
        this.configureEvents(source,connection,inventory);
      }
    } catch (e) {
      source.route=undefined;
      source.health.state='offline';source.health.scanMs=Math.round(performance.now()-begun);
      this.recordVerification(source,new Map());
      this.recordSensors(source,new Map());
      this.recordAlarms(source,new Map());
      this.scheduleRecovery(source);
      this.stopEvents(source);
      if (source.lastError !== e.message) this.log.warn('Source ' + source.id + ' unavailable: ' + e.message);
      source.lastError = e.message;
      source.last.clear();
      for (const id of source.devices.keys()) {
        try { await this.markAvailable(this.uuid('source:' + source.id + ':' + id), false); } catch (err) { this.log.warn('Unable to update reachability: ' + err.message); }
      }
    }
  }
  stopEvents(source) {
    const monitor=source.monitor;
    source.monitor=undefined;
    clearTimeout(source.eventTimer);
    source.eventTimer=undefined;
    monitor?.session?.stop();
  }
  configureEvents(source,connection,inventory) {
    if (!this.config.liveUpdates || this.stopped) {this.stopEvents(source);return;}
    // Subscribe only to readable event-capable characteristics belonging to
    // selected, currently validated services, never to the entire bridge.
    const targets=[];
    for(const a of inventory) for(const svc of a.services || []) {
      const current=source.last.get(a.aid+'.'+svc.iid);
      if(!current) continue;
      for(const ch of svc.characteristics || []) if(ch.perms?.includes('ev') && ch.perms?.includes('pr') && Number.isSafeInteger(ch.iid) && ch.iid>0)
        targets.push({aid:a.aid,iid:ch.iid});
    }
    const key=JSON.stringify([connection.host||'',connection.port,connection.pin,targets.map(x=>x.aid+'.'+x.iid).sort()]);
    if(source.monitor?.key===key && !source.monitor.session?.closed)return;
    this.stopEvents(source);
    if(!targets.length || targets.length>2048 || (source.retryEventsAt||0)>Date.now())return;
    const monitor={key,connection,session:null,queued:false};
    source.monitor=monitor;
    try {
      const schedule=()=>{
        if(this.stopped || source.monitor!==monitor || source.eventTimer || monitor.queued)return;
        source.eventTimer=setTimeout(()=>{
          source.eventTimer=undefined;
          monitor.queued=true;
          this.enqueue(source,async()=>{
            if(source.monitor===monitor){monitor.dirty=false;await this.scan(source,undefined,connection);}
          }).catch(()=>{}).finally(()=>{monitor.queued=false;if(monitor.dirty)schedule();});
        },50);
        source.eventTimer.unref?.();
      };
      monitor.session=subscribe(connection,targets,()=>{
        monitor.dirty=true;schedule();
      },reason=>{
        if(source.monitor!==monitor)return;
        this.stopEvents(source);
        source.retryEventsAt=Date.now()+15000;
        if(source.eventStatus!==reason){source.eventStatus=reason;this.log.info('Source '+source.id+': live events unavailable; using polling');}
      },()=>{
        if(source.monitor!==monitor)return;
        if(source.eventStatus!=='ready'){source.eventStatus='ready';this.log.info('Source '+source.id+': live HAP updates active');}
      });
    } catch {
      this.stopEvents(source);
      source.retryEventsAt=Date.now()+15000;
    }
  }
  handlersFor(source, device, uuid) {
    if (!device.chars.on && !device.chars.fanActive) return {};
    const run = callback => {
      const received=performance.now();
      const trace=this.config.commandTrace;
      const traceTarget=trace?{source:source.id,deviceId:device.id,uuid,name:device.name,alias:source.devices.get(device.id)?.name||device.name}:null;
      // Cap outstanding commands, including expired requests still waiting
      // behind a stalled I/O operation. Never silently drop or replay commands.
      if((source.commandPending||0)>=MAX_PENDING_COMMANDS){
        source.health.failed++;source.health.queueRejected++;
        return Promise.reject(Error('Local source command queue is full; try again'));
      }
      source.commandPending=(source.commandPending||0)+1;
      let timer,expired=false,queueMs=null;
      const deadlineError=Error('Local command expired before sending; try again');
      const assertFresh=()=>{
        if(this.stopped)throw Error('Plugin is shutting down');
        if(expired||performance.now()-received>=this.commandDeadlineMs){expired=true;throw deadlineError;}
      };
      // The deadline applies before any physical write. Once a write has
      // started, its normal HAP timeout applies and it is never retried.
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{expired=true;reject(deadlineError);},this.commandDeadlineMs);
        timer.unref?.();
      });
      const operation=this.enqueue(source,async()=>{
        queueMs=performance.now()-received;
        assertFresh();
        if(trace)this.traceCommand('received',traceTarget);
        // Re-read immediately before a write. Never send a stale IID to an
        // accessory whose identity has changed since the last poll.
        const {connection,inventory,fromCache}=await this.commandInventory(source,assertFresh);
        assertFresh();
        const candidate=discover(inventory).find(d=>d.id===device.id);
        const fresh=source.devices.get(device.id)?.lightProfile==='color'?candidate?.advanced:candidate;
        if(!fresh||fresh.kind!==device.kind||fresh.identity!==device.identity||
            !this.registered.get(uuid)||source.devices.get(device.id)?.expectedName!==fresh.name){
          source.route=undefined;
          throw Error('Selected local device is unavailable or changed');
        }
        const values=callback(fresh).map(([iid,value])=>({aid:fresh.aid,iid,value}));
        if(!fromCache){
          if(source.monitor&&!sameRoute(source.monitor.connection,connection))this.stopEvents(source);
          this.rememberRoute(source,connection);
        }
        assertFresh();
        clearTimeout(timer); // no deadline race after physical write starts
        if(values.length){
          if(trace)this.traceCommand('write',{...traceTarget,host:connection.host||'127.0.0.1',port:connection.port,targets:values});
          try{await hap.write(connection,values);}
          catch(error){source.route=undefined;throw error;}
        }
        this.registered.get(uuid).states.clear();
        source.health.successful++;
        if(trace)this.traceCommand('accepted',traceTarget);
        this.verifyOnNextRead(source,fresh,values);
      });
      // Keep the bounded queue accounting until its actual operation settles,
      // even when the caller has already received a timeout.
      operation.then(()=>source.commandPending--,()=>source.commandPending--);
      return Promise.race([operation,deadline]).catch(error=>{
        source.health.failed++;
        if(expired)source.health.expired++;
        else if(!this.stopped)this.scheduleRecovery(source);
        if(trace)this.traceCommand('failed',traceTarget);
        throw error;
      }).finally(()=>{
        clearTimeout(timer);
        source.health.lastCommandAt=Date.now();
        source.health.lastCommandMs=Math.round((performance.now()-received)*10)/10;
        source.health.lastQueueMs=Math.round((queueMs??(performance.now()-received))*10)/10;
      });
    };
    if(device.chars.fanActive) {
      const setPercent=(d,pct)=>{
        if(!Number.isInteger(pct)||pct<0||pct>100)throw Error('Invalid fan speed');
        const active=d.fanNumeric?(pct>0?1:0):pct>0;
        return pct===0?[[d.chars.fanActive,active]]:[[d.chars.fanSpeed,pct],[d.chars.fanActive,active]];
      };
      return {fanControl:{
        percentSettingChange:args=>run(d=>setPercent(d,args?.percentSetting)),
        fanModeChange:args=>run(d=>{
          const mode=args?.fanMode;
          if(![0,1,2,3,4].includes(mode))throw Error('Unsupported fan mode');
          return setPercent(d,[0,33,66,100,d.clusters.fanControl.percentSetting||100][mode]);
        })
      }};
    }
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
    if(device.chars.hue || device.chars.colorTemp) {
      handlers.colorControl={};
      const colorRun=(mode,callback)=>run(d=>{
        const values=callback(d);
        if(!source.colorModes)source.colorModes=new Map();
        source.colorModes.set(d.id,mode);
        return values;
      }).catch(e=>{source.colorModes?.delete(device.id);throw e;});
      const hueValue=(n,enhanced=false)=>{
        const max=enhanced?65535:254;
        if(!Number.isInteger(n)||n<0||n>max)throw Error('Invalid hue');
        return Math.round(n*360/max);
      };
      const saturationValue=n=>{
        if(!Number.isInteger(n)||n<0||n>254)throw Error('Invalid saturation');
        return Math.round(n*100/254);
      };
      if(device.chars.hue){
        handlers.colorControl.moveToHueAndSaturationLogic=args=>colorRun(0,d=>[[d.chars.hue,hueValue(args?.hue)],[d.chars.saturation,saturationValue(args?.saturation)]]);
        handlers.colorControl.moveToHueLogic=args=>colorRun(0,d=>[[d.chars.hue,hueValue(args?.targetHue,args?.isEnhancedHue===true)]]);
        handlers.colorControl.moveToSaturationLogic=args=>colorRun(0,d=>[[d.chars.saturation,saturationValue(args?.targetSaturation)]]);
      }
      if(device.chars.colorTemp)handlers.colorControl.moveToColorTemperatureLogic=args=>colorRun(2,d=>{
        const mired=args?.colorTemperatureMireds,c=d.clusters.colorControl;
        if(!Number.isInteger(mired)||mired<c.colorTempPhysicalMinMireds||mired>c.colorTempPhysicalMaxMireds)throw Error('Colour temperature outside accessory bounds');
        return [[d.chars.colorTemp,mired]];
      });
    }
    return handlers;
  }

}

module.exports.LocalAlexaRelay = LocalAlexaRelay;
