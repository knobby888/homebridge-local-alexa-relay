'use strict';
const fs = require('node:fs');
const path = require('node:path');
const HISTORY_MS=7*24*60*60*1000, SAMPLE_MS=5*60*1000;
const fileFor=storage=>storage && path.join(storage,'local-alexa-relay-tiles.json');
function readHistory(storage) {
  try {
    const file=fileFor(storage);
    if(!file || fs.statSync(file).size>16*1024*1024)return {};
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    return data && typeof data==='object' && !Array.isArray(data)?data:{};
  } catch {return {};}
}
function validateTiles(raw,sources) {
  if(raw===undefined)return [];
  if(!Array.isArray(raw)||raw.length>100)throw Error('tiles must be an array of at most 100 tiles');
  const ids=new Set(), sensors=new Set();
  const ref=r=>{
    if(!r || !sources.some(s=>s.id===r.sourceId) || typeof r.deviceId!=='string' || !/^\d+\.\d+$/.test(r.deviceId) || typeof r.expectedName!=='string' || !r.expectedName.trim())throw Error('Tile sensor must reference a configured source, device ID and exact name');
    return {sourceId:r.sourceId,deviceId:r.deviceId,expectedName:r.expectedName.trim()};
  };
  return raw.map(t=>{
    if(!t || typeof t.id!=='string'|| !/^[a-zA-Z0-9_-]{1,48}$/.test(t.id)||ids.has(t.id)||typeof t.name!=='string'||!t.name.trim())throw Error('Each tile needs a distinct ID and name');
    ids.add(t.id);
    const temperature=ref(t.temperature),humidity=t.humidity==null?null:ref(t.humidity);
    const key=temperature.sourceId+':'+temperature.deviceId;
    if(sensors.has(key))throw Error('Temperature sensor is already used by a tile');
    sensors.add(key);
    const offset=t.offset??0,units=t.units??'C';
    if(typeof offset!=='number'||!Number.isFinite(offset)||Math.abs(offset)>20||!['C','F'].includes(units))throw Error('Invalid tile calibration or units');
    return {id:t.id,name:t.name.trim(),temperature,humidity,offset,units};
  });
}
class TileManager {
  constructor(platform) {
    this.p=platform;this.entries=new Map();
    this.storage=platform.api.user?.storagePath?.();
    this.previous=readHistory(this.storage);
    this.lastSave=0;
  }
  setup(){
    const {p}=this,{Characteristic:C,Service:S}=p.hap;
    for(const tile of p.config.tiles){
      const uuid=p.uuid('hap-tile:'+tile.id);
      let accessory=p.hapCache.get(uuid);
      const isNew=!accessory;
      if(isNew)accessory=new p.api.platformAccessory(tile.name,uuid);
      accessory.displayName=tile.name;
      const svc=accessory.getService(S.Thermostat)||accessory.addService(S.Thermostat,tile.name);
      svc.setCharacteristic(C.Name,tile.name);
      // The reference signature prevents old samples or identities being reused
      // when a user changes the sensor or calibration.
      const signature=JSON.stringify([tile.temperature,tile.humidity,tile.offset]);
      const old=Object.hasOwn(this.previous,tile.id)?this.previous[tile.id]:null;
      accessory.context ||= {};
      if(accessory.context.tileSignature!==signature){
        accessory.context.tileSignature=signature;accessory.context.tileIdentities={};
      }
      accessory.context.tileIdentities ||= {};
      const e={tile,accessory,svc,signature,temperature:null,humidity:null,tempAt:0,humidityAt:0,available:false,humidityAvailable:false,
        samples:old?.signature===signature&&Array.isArray(old.samples)?old.samples.filter(s=>s&&Number.isFinite(s.at)&&Number.isFinite(s.temperature)).slice(-2016):[]};
      e.samples=e.samples.filter(s=>s.at>=Date.now()-HISTORY_MS);
      this.entries.set(tile.id,e);
      const unavailable=()=>{throw p.hap.HapStatusError?new p.hap.HapStatusError(-70402):Error('Sensor unavailable');};
      const read=role=>()=>e[role==='temperature'?'available':'humidityAvailable']?e[role]:unavailable();
      const reject=()=>{throw p.hap.HapStatusError?new p.hap.HapStatusError(-70404):Error('Read-only temperature tile');};
      svc.getCharacteristic(C.CurrentTemperature).setProps({minValue:-100,maxValue:100,minStep:0.1}).onGet(read('temperature'));
      svc.getCharacteristic(C.TargetTemperature).setProps({minValue:-100,maxValue:100,minStep:0.1}).onGet(read('temperature')).onSet(reject);
      svc.getCharacteristic(C.CurrentHeatingCoolingState).onGet(()=>0).updateValue(0);
      svc.getCharacteristic(C.TargetHeatingCoolingState).onGet(()=>0).onSet(reject).updateValue(0);
      svc.getCharacteristic(C.TemperatureDisplayUnits).onGet(()=>tile.units==='F'?1:0).onSet(reject).updateValue(tile.units==='F'?1:0);
      if(!svc.testCharacteristic(C.StatusFault))svc.addOptionalCharacteristic?.(C.StatusFault);
      svc.getCharacteristic(C.StatusFault).updateValue(1);
      if(tile.humidity)svc.getCharacteristic(C.CurrentRelativeHumidity).onGet(read('humidity'));
      else if(svc.testCharacteristic(C.CurrentRelativeHumidity))svc.removeCharacteristic(svc.getCharacteristic(C.CurrentRelativeHumidity));
      if(isNew)p.api.registerPlatformAccessories('homebridge-local-alexa-relay','LocalAlexaRelay',[accessory]);
      else p.api.updatePlatformAccessories?.([accessory]);
    }
    this.save(true);
  }
  watches(sourceId,deviceId,list){
    return [...this.entries.values()].some(e=>['temperature','humidity'].some(role=>{
      const r=e.tile[role];return r?.sourceId===sourceId&&r.deviceId===deviceId&&list.some(d=>d.id===deviceId&&d.name===r.expectedName&&d.kind===(role==='temperature'?'TemperatureSensor':'HumiditySensor'));
    }));
  }
  updateSource(sourceId,list,now=Date.now()){
    let changed=false;
    for(const e of this.entries.values()){
      let touched=false;
      for(const role of ['temperature','humidity']){
        const ref=e.tile[role];if(ref?.sourceId!==sourceId)continue;
        touched=true;
        const temperature=role==='temperature',key=temperature?'available':'humidityAvailable',time=temperature?'tempAt':'humidityAt';
        const d=list.find(d=>d.id===ref.deviceId&&d.name===ref.expectedName&&d.kind===(temperature?'TemperatureSensor':'HumiditySensor'));
        let v=d?.clusters[temperature?'temperatureMeasurement':'relativeHumidityMeasurement']?.measuredValue;
        const identity=e.accessory.context.tileIdentities[role];
        if(!d || (identity&&identity!==d.identity))v=undefined;
        if(Number.isFinite(v)){
          v=Math.round((v/100+(temperature?e.tile.offset:0))*10)/10;
          if(v<(temperature?-100:0)||v>100)v=undefined;
        }
        const ok=Number.isFinite(v);
        if(e[key]!==ok||ok&&e[role]!==v)changed=true;
        e[key]=ok;
        if(ok){
          if(!identity){e.accessory.context.tileIdentities[role]=d.identity;this.p.api.updatePlatformAccessories?.([e.accessory]);}
          e[role]=v;e[time]=now;
        }
      }
      if(!touched)continue;
      const C=this.p.hap.Characteristic,s=e.svc;
      if(e.available){s.updateCharacteristic(C.CurrentTemperature,e.temperature);s.updateCharacteristic(C.TargetTemperature,e.temperature);}
      if(e.tile.humidity&&e.humidityAvailable)s.updateCharacteristic(C.CurrentRelativeHumidity,e.humidity);
      s.updateCharacteristic(C.StatusFault,e.available&&(!e.tile.humidity||e.humidityAvailable)?0:1);
      e.samples=e.samples.filter(x=>x.at>=now-HISTORY_MS);
      if(e.available&&e.humidityAvailable&&e.samples.length&&now-e.samples.at(-1).at<30000&&e.samples.at(-1).humidity===null){e.samples.at(-1).humidity=e.humidity;changed=true;}
      if(e.available&&(!e.samples.length||now-e.samples.at(-1).at>=SAMPLE_MS)){
        e.samples.push({at:now,temperature:e.temperature,humidity:e.humidityAvailable?e.humidity:null});
        e.samples=e.samples.slice(-2016);changed=true;
      }
    }
    if(changed||now-this.lastSave>=30000)this.save(true,now);
  }
  save(force=false,now=Date.now()){
    if(!this.storage||!force)return;
    const data=Object.fromEntries([...this.entries].map(([id,e])=>[id,{signature:e.signature,temperature:e.temperature,humidity:e.humidity,
      available:e.available,humidityAvailable:e.humidityAvailable,tempAt:e.tempAt,humidityAt:e.humidityAt,updatedAt:now,samples:e.samples}]));
    const file=fileFor(this.storage),tmp=file+'.'+process.pid+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600});fs.renameSync(tmp,file);this.lastSave=now;this.saveError=false;}
    catch(err){if(!this.saveError)this.p.log.warn('Temperature tile history unavailable: '+err.message);this.saveError=true;try{fs.unlinkSync(tmp);}catch{}}
  }
  shutdown(){for(const e of this.entries.values()){e.available=false;e.humidityAvailable=false;}this.save(true);}
}
module.exports={TileManager,validateTiles,readHistory};
