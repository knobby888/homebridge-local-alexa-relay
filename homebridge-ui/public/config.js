/* Shared selection logic, also exercised by node tests. */
(function (root) {
  'use strict';
  const norm = id => String(id || '').replace(/[:-]/g, '').toUpperCase();
  const hostOf = item => item.host || '';
  function sameSource(s,item) {
    return hostOf(s) === hostOf(item) && (s.bridgeId
      ? !!item.bridgeId && norm(s.bridgeId) === norm(item.bridgeId)
      : s.port === item.port);
  }
  function findSource(config, item) {
    const sources = config.sources || [];
    return sources.find(s => !s.bridgeId && sameSource(s,item)) || sources.find(s => sameSource(s,item));
  }
  function isSelected(config, item) {
    return (config.sources || []).some(s => sameSource(s,item) &&
      (s.devices || []).some(d => d.deviceId === item.deviceId));
  }
  function ensureSource(config, item) {
    config.sources ||= [];
    let source = findSource(config, item);
    if (!source) {
      const base = 'hb-' + (hostOf(item) ? hostOf(item).replace(/\./g,'-') + '-' : '') + (norm(item.bridgeId).toLowerCase() || item.port);
      let id = base, n = 1;
      while (config.sources.some(s => s.id === id)) id = base + '-' + n++;
      source = {id, ...(item.host ? {host:item.host} : {}), ...(item.bridgeId && !item.manual ? {bridgeId:norm(item.bridgeId)} : {port:item.port}), devices:[]};
      config.sources.push(source);
    }
    return source;
  }
  function usesSource(config,id) {return (config.tiles||[]).some(t=>t.temperature?.sourceId===id||t.humidity?.sourceId===id);}
  function addDevice(config, item, name = '') {
    if (isSelected(config, item)) return false;
    const source=ensureSource(config,item);
    (source.devices ||= []).push({deviceId:item.deviceId, expectedName:item.name, name:name.trim(), ...(item.lightProfile==='color'?{lightProfile:'color'}:{})});
    return true;
  }
  function matches(item, query) {
    const text = [item.name, item.bridgeName, item.host, item.hostName, item.kind, item.type, item.deviceId].join(' ').toLowerCase();
    return query.toLowerCase().trim().split(/\s+/).every(word => text.includes(word));
  }
  const api = {sameSource,findSource, isSelected, addDevice, matches, ensureSource, usesSource};
  if (typeof module !== 'undefined') module.exports = api;
  else root.relayConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
