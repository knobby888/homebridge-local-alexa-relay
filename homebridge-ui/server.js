'use strict';
const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {discoverAccessories} = require('../lib/bridges');
const {readHealth}=require('../lib/health');
const {validateHosts} = require('../lib/lan');
class RelayUi extends HomebridgePluginUiServer {
  constructor() {
    super();
    let pending;
    this.onRequest('/discover', async payload => {
      const hosts = validateHosts(payload?.remoteHosts);
      // Serialize requests, but never return the result for a different approval list.
      if (pending) await pending.catch(() => {});
      pending = discoverAccessories(this.homebridgeConfigPath,undefined,undefined,hosts);
      try { return await pending; } finally { pending = undefined; }
    });
    this.onRequest('/health',()=>readHealth(this.homebridgeStoragePath));
    this.ready();
  }
}
new RelayUi();
