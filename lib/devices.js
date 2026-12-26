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
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const toLevel = p => Math.max(1, Math.min(254, Math.round(p * 254 / 100)));
const toPercent = level => Math.max(1, Math.min(100, Math.round(level * 100 / 254)));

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
        }
      } else {
        const maps = {
          '8A': ['11', 'TemperatureSensor', 'temperatureMeasurement', v => isNum(v) && v >= -273.15 && v <= 327.67 ? {measuredValue: Math.round(v * 100)} : null],
          '82': ['10', 'HumiditySensor', 'relativeHumidityMeasurement', v => isNum(v) && v >= 0 && v <= 100 ? {measuredValue: Math.round(v * 100)} : null],
          '85': ['22', 'MotionSensor', 'occupancySensing', v => bool(v) === undefined ? null : {occupancy: {occupied: bool(v)}}],
          // HAP 0 = contact detected (closed); Matter true = closed/contact.
          '80': ['6A', 'ContactSensor', 'booleanState', v => v === 0 || v === 1 ? {stateValue: v === 0} : null],
          // LeakDetected is 0=dry, 1=water detected. Unlike contact, do not invert.
          '83': ['70', 'LeakSensor', 'booleanState', v => bool(v) === undefined ? null : {stateValue: bool(v)}]
        };
        const m = maps[t];
        if (m) {
          const c = find(s, m[0]), state = m[3](val(c));
          if (r(c) && state) {
            d.kind = m[1]; d.clusters[m[2]] = state;
          }
        }
      }
      if (d.kind) result.push(d);
    }
  }
  return result;
}
module.exports = {discover, type, toLevel, toPercent, clamp};
