'use strict';
const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {discoverAccessories} = require('../lib/bridges');
class RelayUi extends HomebridgePluginUiServer {
  constructor() {
    super();
    let pending;
    this.onRequest('/discover', () => {
      if (!pending) pending = discoverAccessories(this.homebridgeConfigPath).finally(() => { pending = undefined; });
      return pending;
    });
    this.ready();
  }
}
new RelayUi();
