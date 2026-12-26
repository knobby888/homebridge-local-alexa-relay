'use strict';
const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {discoverAccessories} = require('../lib/bridges');
const {readHealth}=require('../lib/health');
const {readCache,writeCache}=require('../lib/discovery-cache');
const {validateHosts} = require('../lib/lan');
class RelayUi extends HomebridgePluginUiServer {
  constructor() {
    super();
    let queue=Promise.resolve();
    this.onRequest('/discover-cache',payload=>readCache(this.homebridgeStoragePath,validateHosts(payload?.remoteHosts)));
    this.onRequest('/discover',payload=>{
      const hosts=validateHosts(payload?.remoteHosts);
      // Different host approvals never share a response; queue every scan.
      const next=queue.catch(()=>{}).then(async()=>{
        const result=await discoverAccessories(this.homebridgeConfigPath,undefined,undefined,hosts);
        await writeCache(this.homebridgeStoragePath,hosts,result);
        return result;
      });
      queue=next.catch(()=>{});
      return next;
    });
    this.onRequest('/health',()=>readHealth(this.homebridgeStoragePath));
    this.ready();
  }
}
new RelayUi();
