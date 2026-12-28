'use strict';

const HAP_BASE = '-0000-1000-8000-0026BB765291';
const type = v => {
  const s = String(v || '').toUpperCase();
  if (s.endsWith(HAP_BASE)) return s.slice(0, -HAP_BASE.length).replace(/^0+/, '') || '0';
  return /^[0-9A-F]{1,8}$/.test(s) ? s.replace(/^0+/, '') || '0' : s;
};
const valid = c => c && Number.isInteger(c.iid) && c.iid > 0 && (!c.status) && !c.perms?.includes('hd');
const rw = c => valid(c) && c.perms?.includes('pr') && c.perms?.includes('pw');
const r = c => valid(c) && c.perms?.includes('pr');
const find = (svc, t) => svc?.characteristics?.find(c => type(c.type) === t);
const val = c => c?.value;
const text = s => typeof s === 'string' ? s.trim() : '';
const bool = v => v === true || v === 1 ? true : v === false || v === 0 ? false : undefined;
const alarmServices = {'87': {characteristic:'76', attribute:'smokeState', label:'Smoke alarm', expressed:1}, '7F': {characteristic:'69', attribute:'coState', label:'Carbon monoxide alarm', expressed:2}};
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const toLevel = p => Math.max(1, Math.min(254, Math.round(p * 254 / 100)));
const toPercent = level => Math.max(1, Math.min(100, Math.round(level * 100 / 254)));

// Include even a temporarily unavailable measurement so a direct read can
// restore it. Only inspect the configured service and its health flags.
function sensorTargets(accessories, selections) {
  const result = [];
  for (const a of accessories) {
    if (!Number.isSafeInteger(a.aid) || a.aid < 1 || !Array.isArray(a.services)) continue;
    const info = a.services.find(s => type(s.type) === '3E');
    const accessoryName = text(val(find(info, '23'))) || 'Accessory ' + a.aid;
    for (const s of a.services) {
      if (s.hidden || !Number.isSafeInteger(s.iid) || s.iid < 1) continue;
      const selection = selections.get(a.aid + '.' + s.iid);
      if (!selection || selection.expectedName !== (text(val(find(s, '23'))) || accessoryName)) continue;
      const t = type(s.type);
      const alarm=alarmServices[t];
      if (t !== '8A' && t !== '82' && !alarm) continue;
      const readable = c => c && Number.isSafeInteger(c.iid) && c.iid > 0 && c.perms?.includes('pr') && !c.perms.includes('hd');
      const measurement = find(s, alarm ? alarm.characteristic : t === '8A' ? '11' : '10');
      if (!readable(measurement)) continue;
      const health = [find(s, '77'),find(s, '75'),...(alarm?[find(s,'79')]:[])].filter(readable);
      result.push({aid:a.aid,id:a.aid+'.'+s.iid,measurement,health,alarm,t});
    }
  }
  return result;
}

function discover(accessories) {
  const result = [];
  for (const a of accessories) {
    if (!Number.isInteger(a.aid) || a.aid < 1 || !Array.isArray(a.services)) continue;
    const info = a.services.find(s => type(s.type) === '3E');
    const accessoryName = text(val(find(info, '23'))) || 'Accessory ' + a.aid;
    for (const s of a.services) {
      if (s.hidden || !Number.isInteger(s.iid) || s.iid <= 0) continue;
      const t = type(s.type);
      const name = text(val(find(s, '23'))) || accessoryName;
      const identity = [accessoryName, text(val(find(info, '30'))), name, t].join('|');
      const d = {id: a.aid + '.' + s.iid, aid: a.aid, name, identity, serviceType:t, kind: '', clusters: {}, chars: {}};
      const on = find(s, '25'), level = find(s, '8');
      if (['43', '49', '47'].includes(t) && rw(on) && bool(val(on)) !== undefined) {
        d.kind = t === '43' ? 'OnOffLight' : 'OnOffOutlet';
        d.chars.on = on.iid;
        d.clusters.onOff = {onOff: bool(val(on))};
        if (t === '43' && rw(level) && isNum(val(level)) && val(level) >= 0 && val(level) <= 100) {
          d.kind = 'DimmableLight';
          d.chars.level = level.iid;
          d.clusters.levelControl = {currentLevel: toLevel(val(level)), minLevel: 1, maxLevel: 254};
          // Keep the basic profile as the default for existing selections. New
          // explicitly selected colour-capable lights may opt into this profile.
          const hue=find(s,'13'), sat=find(s,'2F'), temp=find(s,'CE');
          const hs=rw(hue)&&rw(sat)&&isNum(val(hue))&&val(hue)>=0&&val(hue)<=360&&isNum(val(sat))&&val(sat)>=0&&val(sat)<=100;
          const min=Number.isInteger(temp?.minValue)?temp.minValue:140, max=Number.isInteger(temp?.maxValue)?temp.maxValue:500;
          const ct=rw(temp)&&Number.isInteger(val(temp))&&min>=1&&max<=65279&&min<=max&&val(temp)>=min&&val(temp)<=max;
          if(hs||ct){
            const colorControl={colorMode:hs?0:2};
            const chars={...d.chars};
            if(hs){chars.hue=hue.iid;chars.saturation=sat.iid;colorControl.currentHue=Math.round(val(hue)*254/360);colorControl.currentSaturation=Math.round(val(sat)*254/100);}
            if(ct){chars.colorTemp=temp.iid;colorControl.colorTemperatureMireds=val(temp);colorControl.colorTempPhysicalMinMireds=min;colorControl.colorTempPhysicalMaxMireds=max;}
            d.advanced={...d,kind:hs?'ExtendedColorLight':'ColorTemperatureLight',chars,clusters:{...d.clusters,colorControl}};
          }

        }
      } else if (['40','B7'].includes(t)) {
        const active=find(s,t==='B7'?'B0':'25'), speed=find(s,'29');
        const isOn=bool(val(active));
        // Only advertise controllable fans when percent control is actually available.
        if (rw(active) && rw(speed) && isOn!==undefined && isNum(val(speed)) && val(speed)>=0 && val(speed)<=100) {
          const pct=isOn?Math.round(val(speed)):0;
          d.kind='Fan';d.chars.fanActive=active.iid;d.chars.fanSpeed=speed.iid;
          d.clusters.fanControl={fanMode:!isOn?0:pct<=33?1:pct<=66?2:3,fanModeSequence:0,percentSetting:pct,percentCurrent:pct};
          d.fanNumeric=t==='B7';
        }
      } else if (alarmServices[t]) {
        // Native Matter Smoke CO Alarm; advertise only the HAP service's real
        // capability. Never infer CO from smoke, or a clear state from null.
        const profile=alarmServices[t], c=find(s,profile.characteristic);
        const detected=bool(val(c));
        const fault=find(s,'77'), active=find(s,'75'), battery=find(s,'79');
        const flag=c=>c?.perms?.includes('pr')&&!c.perms.includes('hd');
        const flagValue=c=>flag(c)&&r(c)?bool(val(c)):undefined;
        const faultValue=flagValue(fault), activeValue=flagValue(active), lowBattery=flagValue(battery);
        const unhealthy=(flag(fault)&&faultValue!==false)||(flag(active)&&activeValue!==true);
        // A confirmed alarm must not be hidden by a simultaneous health fault.
        // An unhealthy or unreadable source cannot establish an all-clear.
        if(r(c)&&detected!==undefined&&(detected||!unhealthy)){
          const state={[profile.attribute]:detected?2:0,
            expressedState:detected?profile.expressed:lowBattery===true?3:0};
          if(faultValue!==undefined)state.hardwareFaultAlert=faultValue;
          if(lowBattery!==undefined)state.batteryAlert=lowBattery?1:0;
          d.kind='SmokeSensor';d.alarmType=profile.label;d.detected=detected;
          d.lowBattery=lowBattery;d.fault=unhealthy;
          d.clusters.smokeCoAlarm=state;
        }
      } else {
        const maps = {
          '8A': ['11', 'TemperatureSensor', 'temperatureMeasurement', v => isNum(v) && v >= -273.15 && v <= 327.67 ? {measuredValue: Math.round(v * 100)} : null],
          '82': ['10', 'HumiditySensor', 'relativeHumidityMeasurement', v => isNum(v) && v >= 0 && v <= 100 ? {measuredValue: Math.round(v * 100)} : null],
          '85': ['22', 'MotionSensor', 'occupancySensing', v => bool(v) === undefined ? null : {occupancy: {occupied: bool(v)}}],
          '86': ['71', 'MotionSensor', 'occupancySensing', v => bool(v) === undefined ? null : {occupancy:{occupied:bool(v)}}],
          // Matter illuminance is logarithmic: 10,000 log10(lux) + 1; zero is below range.
          '84': ['6B', 'LightSensor', 'illuminanceMeasurement', v => isNum(v) && v>=0 && v<=100000 ? {measuredValue:v<1?0:Math.min(65534,Math.round(10000*Math.log10(v)+1))} : null],
          // HAP's 5-level qualitative scale has no exact Matter equivalent.
          '8D': ['95', 'AirQualitySensor', 'airQuality', v => Number.isInteger(v)&&v>=0&&v<=5 ? {airQuality:[0,1,1,2,4,5][v]} : null],
          // HAP 0 = contact detected (closed); Matter true = closed/contact.
          '80': ['6A', 'ContactSensor', 'booleanState', v => v === 0 || v === 1 ? {stateValue: v === 0} : null],
          // LeakDetected is 0=dry, 1=water detected. Unlike contact, do not invert.
          '83': ['70', 'LeakSensor', 'booleanState', v => bool(v) === undefined ? null : {stateValue: bool(v)}]
        };
        const m = maps[t];
        if (m) {
          const c = find(s, m[0]), state = m[3](val(c));
          const fault=find(s,'77'),active=find(s,'75');
          const unhealthy=(r(fault)&&val(fault)!=null&&Number(val(fault))!==0)||(r(active)&&bool(val(active))===false);
          if (r(c) && state && !unhealthy) {
            d.kind = m[1]; d.clusters[m[2]] = state;
            if(t==='8A'||t==='82'){
              d.rawValue=val(c);d.inventoryValue=c.relayInventoryValue??null;
              d.readMode=c.relayReadMode||'inventory';
            }
          }
        }
      }
      if (d.kind) result.push(d);
    }
  }
  return result;
}
module.exports = {discover, sensorTargets, alarmServices, type, toLevel, toPercent, clamp};
