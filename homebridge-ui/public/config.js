/* Shared selection logic, also exercised by node tests. */
(function (root) {
  'use strict';
  const norm = id => String(id || '').replace(/[:-]/g, '').toUpperCase();
  function findSource(config, item) {
    const sources = config.sources || [];
    return sources.find(s => !s.bridgeId && s.port === item.port) ||
      sources.find(s => s.bridgeId && norm(s.bridgeId) === norm(item.bridgeId));
  }
  function isSelected(config, item) {
    return (config.sources || []).some(s =>
      (s.bridgeId ? norm(s.bridgeId) === norm(item.bridgeId) : s.port === item.port) &&
      (s.devices || []).some(d => d.deviceId === item.deviceId));
  }
  function addDevice(config, item, name = '') {
    if (isSelected(config, item)) return false;
    config.sources ||= [];
    let source = findSource(config, item);
    if (!source) {
      const base = 'hb-' + norm(item.bridgeId).toLowerCase();
      let id = base, n = 1;
      while (config.sources.some(s => s.id === id)) id = base + '-' + n++;
      source = {id, bridgeId:norm(item.bridgeId), devices:[]};
      config.sources.push(source);
    }
    (source.devices ||= []).push({deviceId:item.deviceId, expectedName:item.name, name:name.trim()});
    return true;
  }
  function matches(item, query) {
    const text = [item.name, item.bridgeName, item.kind, item.type, item.deviceId].join(' ').toLowerCase();
    return query.toLowerCase().trim().split(/\s+/).every(word => text.includes(word));
  }
  const api = {findSource, isSelected, addDevice, matches};
  if (typeof module !== 'undefined') module.exports = api;
  else root.relayConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
