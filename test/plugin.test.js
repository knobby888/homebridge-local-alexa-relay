'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const EventEmitter = require('node:events');
const {discover, toLevel, toPercent} = require('../lib/devices');
const hap = require('../lib/hap');
const {LocalAlexaRelay, validateConfig} = require('..');
const pin = '234-56-789';
const ch = (type,iid,value,perms=['pr','pw']) => ({type,iid,value,perms});
const service = (type,iid,characteristics) => ({type,iid,characteristics});
function fixtures() {
  return [{aid:2,services:[
    service('3E',1,[ch('23',2,'Kitchen Lamp',['pr']),ch('30',3,'SN-1',['pr'])]),
    service('00000043-0000-1000-8000-0026BB765291',8,[ch('25',9,false),ch('8',10,50)]),
    service('8A',11,[ch('11',12,20.25,['pr']),ch('23',13,'Room temperature',['pr'])]),
    service('82',14,[ch('10',15,51.34,['pr'])]),
    service('85',16,[ch('22',17,true,['pr'])]),
    service('80',18,[ch('6A',19,0,['pr'])]),
    service('49',20,[ch('25',21,1)]),
    service('47',22,[ch('25',23,false)]),
    service('45',24,[ch('25',25,true)]) // unsupported lock type
  ]}];
}
function context() {
  const events = new EventEmitter();
  const log = {info(){},warn(){},error(){}};
  const definitions = new Map();
  const updates = [];
  const removed = [];
  const state = new Map();
  const api = {
    on:events.on.bind(events), isMatterEnabled:()=>true,isHapEnabled:()=>true,
    hap:{uuid:{generate:x=>x}},
    matter:{
      deviceTypes:Object.fromEntries(['DimmableLight','OnOffOutlet','OnOffLight','TemperatureSensor','HumiditySensor','ContactSensor','MotionSensor'].map(x=>[x,x])),
      async registerPlatformAccessories(_p,_pl,items){items.forEach(x=>definitions.set(x.UUID,x));},
      async unregisterPlatformAccessories(_p,_pl,items){removed.push(...items);},
      async updateAccessoryState(uuid,name,attrs){updates.push({uuid,name,attrs});state.set(uuid+':'+name,attrs);}
    }
  };
  return {api,log,events,definitions,updates,removed,state};
}

async function mockServer(t) {
  let data = fixtures(), fail = false, writes = [], denied = false;
  const server = http.createServer((req,res)=>{
    if(req.headers.authorization!==pin){res.writeHead(470).end();return;}
    if(fail){res.writeHead(503).end();return;}
    if(req.method==='GET'&&req.url==='/accessories'){
      res.writeHead(200,{'content-type':'application/hap+json'}).end(JSON.stringify({accessories:data}));return;
    }
    if(req.method==='PUT'&&req.url==='/characteristics'){
      let body=''; req.on('data',x=>body+=x);req.on('end',()=>{
        const values=JSON.parse(body).characteristics;writes.push(...values);
        if(denied){res.writeHead(207).end(JSON.stringify({characteristics:values.map(v=>({...v,status:-70402}))}));return;}
        for(const v of values) {
          const c=data.find(a=>a.aid===v.aid)?.services.flatMap(s=>s.characteristics).find(c=>c.iid===v.iid);
          if(c)c.value=v.value;
        }
        res.writeHead(204).end();
      });return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {port:server.address().port,pin,writes,get data(){return data},set data(v){data=v},set fail(v){fail=v},set denied(v){denied=v}};
}

test('maps only supported service types and conversions',()=>{
  const devices=discover(fixtures());
  assert.equal(devices.length,7);
  assert.equal(devices[0].kind,'DimmableLight');
  assert.equal(devices[0].name,'Kitchen Lamp');
  assert.equal(devices[0].clusters.levelControl.currentLevel,127);
  assert.deepEqual(devices[1].clusters,{temperatureMeasurement:{measuredValue:2025}});
  assert.deepEqual(devices[2].clusters,{relativeHumidityMeasurement:{measuredValue:5134}});
  assert.deepEqual(devices[3].clusters,{occupancySensing:{occupancy:{occupied:true}}});
  assert.deepEqual(devices[4].clusters,{booleanState:{stateValue:true}});
  assert.equal(toLevel(100),254);assert.equal(toPercent(127),50);
});

test('rejects invalid values, hidden services and read-only on/off',()=>{
  const data=fixtures();
  data[0].services[1].characteristics[0].perms=['pr'];
  data[0].services[2].characteristics[0].value=null;
  data[0].services[3].hidden=true;
  assert.equal(discover(data).length,4);
});

test('empty source is opt-in and malformed settings fail safely',()=>{
  assert.equal(validateConfig({sources:[{id:'main',port:1234,pin}]}).sources[0].devices.size,0);
  assert.throws(()=>validateConfig({sources:[{id:'main',port:-1,pin}]}));
  assert.throws(()=>validateConfig({sources:[{id:'main',port:1234,pin,devices:[{deviceId:'2.8'}]}]}));
  assert.throws(()=>validateConfig({relays:[{id:'bad id',name:'X'}]}));
});

test('local HAP requests and write failure handling',async t=>{
  const s=await mockServer(t);
  assert.equal((await hap.inventory(s)).length,1);
  await hap.write(s,[{aid:2,iid:9,value:true}]);
  assert.equal(discover(await hap.inventory(s))[0].clusters.onOff.onOff,true);
  s.denied=true;
  await assert.rejects(hap.write(s,[{aid:2,iid:9,value:false}]),/refused/);
  await assert.rejects(hap.inventory({...s,pin:'111-11-111'}),/470/);
});

test('discovery, allowlist, forwarding, real-state polling and recovery',async t=>{
  const s=await mockServer(t), c=context();
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp',name:'Alexa Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  assert.equal(c.definitions.size,1);
  const d=[...c.definitions.values()][0];assert.equal(d.displayName,'Alexa Lamp');
  await d.handlers.onOff.on();
  assert.deepEqual(s.writes.at(-1),{aid:2,iid:9,value:true});
  await d.handlers.levelControl.moveToLevelWithOnOff({level:127});
  assert.deepEqual(s.writes.slice(-2),[{aid:2,iid:10,value:50},{aid:2,iid:9,value:true}]);
  await p.scan(p.config.sources[0]);
  assert.deepEqual(c.state.get(d.UUID+':onOff'),{onOff:true});
  s.fail=true;await p.scan(p.config.sources[0]);
  assert.deepEqual(c.state.get(d.UUID+':bridgedDeviceBasicInformation'),{reachable:false});
  assert.equal(c.removed.length,0);
  await assert.rejects(d.handlers.onOff.off(),/503/);
  s.fail=false;await p.scan(p.config.sources[0]);
  assert.deepEqual(c.state.get(d.UUID+':bridgedDeviceBasicInformation'),{reachable:true});
  s.data[0].services[0].characteristics[1].value='SN-2';
  const count=s.writes.length;
  await assert.rejects(d.handlers.onOff.off(),/changed/);
  assert.equal(s.writes.length,count);
});

test('failed source retains cached selection, explicit removal cleans only stale endpoint',async t=>{
  const s=await mockServer(t), c=context();
  s.fail=true;
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  const uuid=p.uuid('source:main:2.8');
  p.configureMatterAccessory({UUID:uuid,context:{identity:'old',kind:'DimmableLight'}});
  p.configureMatterAccessory({UUID:'stale'});
  await p.start();
  assert.deepEqual(c.removed,[{UUID:'stale'}]);
  assert.equal(c.definitions.size,0);
});

test('native relay synchronizes HomeKit switch, Matter commands, and persisted context',async t=>{
  const c=context(), chars={On:'On',Name:'Name'}, access=[];
  class Switch {
    setCharacteristic(){return this}
    getCharacteristic(){return this.characteristic ||= {value:false,updateValue(v){this.value=v;return this},onGet(fn){this.get=fn;return this},onSet(fn){this.set=fn;return this}}}
  }
  class Accessory {
    constructor(name,UUID){this.displayName=name;this.UUID=UUID;this.context={}}
    getService(){return this.service}
    addService(){return this.service=new Switch()}
  }
  Object.assign(c.api.hap,{Service:{Switch},Characteristic:chars});
  Object.assign(c.api,{platformAccessory:Accessory,registerPlatformAccessories(_p,_pl,list){access.push(...list)},updatePlatformAccessories(){},unregisterPlatformAccessories(){}});
  const p=new LocalAlexaRelay(c.log,{relays:[{id:'lamp',name:'Lamp Relay'}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const d=[...c.definitions.values()][0], a=access[0], char=a.service.getCharacteristic();
  assert.equal(char.get(),false);
  await d.handlers.onOff.on();
  assert.equal(char.get(),true); assert.equal(char.value,true);assert.equal(a.context.on,true);
  await char.set(false);
  assert.deepEqual(c.state.get(d.UUID+':onOff'),{onOff:false});
  await char.set(true);
  assert.equal(a.context.on,true);
  const restart=new LocalAlexaRelay(c.log,{relays:[{id:'lamp',name:'Lamp Relay'}]},c.api);
  restart.configureAccessory(a);
  restart.configureMatterAccessory(d);
  await restart.start();
  assert.equal(a.service.getCharacteristic().get(),true);
  assert.deepEqual(c.state.get(d.UUID+':onOff'),{onOff:true});
});

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {configuredBridges, advertisedPorts, resolveBridges, discoverAccessories} = require('../lib/bridges');
const selection = require('../homebridge-ui/public/config');
const mainId = 'AABBCC000001', childId = 'AABBCC000002', ownId = 'AABBCC000003';
const configFor = (mainPort, childPort) => ({
  bridge:{username:mainId, name:'Main',port:mainPort,pin},
  platforms:[
    {platform:'Dummy',name:'Dummy switches',_bridge:{username:childId,port:childPort}},
    {platform:'LocalAlexaRelay',_bridge:{username:ownId,port:56789}}
  ]
});
async function configFile(t,cfg) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'relay-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,'config.json');
  await fs.writeFile(file,JSON.stringify(cfg));
  return file;
}
function namedSwitch(name) {
  return [{aid:2,services:[
    service('3E',1,[ch('23',2,name,['pr']),ch('30',3,'Serial-'+name,['pr'])]),
    service('49',8,[ch('25',9,false)])
  ]}];
}
test('configured main, platform and accessory child bridges; own bridge excluded',()=>{
  const cfg = configFor(12345,undefined);
  cfg.accessories=[{accessory:'DummySwitch',name:'Accessory bridge',_bridge:{username:'AA:BB:CC:00:00:04',port:12346,pin:'111-22-333'}}];
  const bridges=configuredBridges(cfg);
  assert.deepEqual(bridges.map(b=>b.bridgeId),[mainId,childId,'AABBCC000004']);
  assert.equal(bridges[1].pin,pin);
  assert.equal(bridges[2].pin,'111-22-333');
});
test('mDNS only accepts configured IDs and local addresses, rejects conflicting advertisements',()=>{
  const bs=configuredBridges(configFor(12345,undefined));
  const service=(id,port,address)=>({txt:{id},port,addresses:[address]});
  const local=new Set(['127.0.0.1','192.168.1.2']);
  const list=[service('AA:BB:CC:00:00:02',34567,'192.168.1.2'),service(ownId,3333,'127.0.0.1'),service(mainId,12345,'192.168.1.99')];
  assert.deepEqual([...advertisedPorts(list,bs,local)],[[childId,34567]]);
  list.push(service(childId,34568,'127.0.0.1'));
  assert.equal(advertisedPorts(list,bs,local).has(childId),false);
});
test('discovery from main and dynamic child bridge; dummy switch, no PIN leakage, offline recovery',async t=>{
  const main=await mockServer(t),child=await mockServer(t);
  child.data=namedSwitch('Dummy Switch');
  const file=await configFile(t,configFor(main.port,undefined));
  let browse=async()=>[{txt:{id:childId},port:child.port,addresses:['127.0.0.1']}];
  const result=await discoverAccessories(file,browse);
  assert.equal(result.bridgeCount,2);
  assert.equal(result.items.length,8);
  const dummy=result.items.find(i=>i.name==='Dummy Switch');
  assert.equal(dummy.bridgeId,childId);
  assert.equal(dummy.type,'Switch');
  assert.equal(dummy.kind,'OnOffOutlet');
  assert.equal(JSON.stringify(result).includes(pin),false);
  child.fail=true;
  const offline=await discoverAccessories(file,browse);
  assert.equal(offline.items.length,7);
  assert.equal(offline.errors.length,1);
  child.fail=false;
  assert.equal((await discoverAccessories(file,browse)).items.length,8);
  assert.equal((await resolveBridges(file,async()=>[])).bridges[1].port,undefined);
});
test('selection logic preserves original records, prevents duplicates and retains unavailable entries',()=>{
  const legacy={id:'legacy',port:12345,pin,devices:[{deviceId:'2.8',expectedName:'Old',name:'Alias'}]};
  const config={sources:[legacy],relays:[{id:'one',name:'Existing'}],_bridge:{username:ownId}};
  const item={bridgeId:mainId,port:12345,deviceId:'2.8',name:'Old',kind:'OnOffOutlet',bridgeName:'Main'};
  assert.equal(selection.addDevice(config,item),false);
  assert.equal(selection.addDevice(config,{...item,deviceId:'2.9',name:'New'},' Custom '),true);
  assert.equal(config.sources[0].id,'legacy');
  assert.equal(legacy.devices[1].name,'Custom');
  const dummy={...item,bridgeId:childId,port:5678,name:'Dummy switch',bridgeName:'Child',type:'Switch'};
  assert.equal(selection.addDevice(config,dummy,'Alexa dummy'),true);
  assert.equal(selection.addDevice(config,{...dummy,port:5679}),false);
  assert.equal(selection.matches(dummy,'dummy child switch'),true);
  assert.equal(selection.matches(dummy,'kitchen'),false);
  assert.equal(config.sources.length,2);
  assert.equal(config.sources[1].bridgeId,childId);
  assert.equal(config.relays[0].name,'Existing');
  assert.equal(config._bridge.username,ownId);
});
test('automatic source forwards dummy switch commands, survives port change without changing UUID',async t=>{
  const main=await mockServer(t), child=await mockServer(t), next=await mockServer(t), c=context();
  child.data=namedSwitch('Dummy Switch'); next.data=namedSwitch('Dummy Switch');
  const file=await configFile(t,configFor(main.port,child.port));
  c.api.user={configPath:()=>file};
  const source={id:'hb-aabbcc000002',bridgeId:childId,devices:[{deviceId:'2.8',expectedName:'Dummy Switch',name:'Alexa Dummy'}]};
  const p=new LocalAlexaRelay(c.log,{sources:[source]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  assert.equal(c.definitions.size,1);
  const d=[...c.definitions.values()][0];
  assert.equal(d.displayName,'Alexa Dummy');
  await d.handlers.onOff.on();
  assert.deepEqual(child.writes,[{aid:2,iid:9,value:true}]);
  await fs.writeFile(file,JSON.stringify(configFor(main.port,next.port)));
  await p.scan(p.config.sources[0]);
  await d.handlers.onOff.on();
  assert.deepEqual(next.writes,[{aid:2,iid:9,value:true}]);
  assert.equal(c.definitions.size,1);
  assert.equal(c.removed.length,0);
  assert.throws(()=>validateConfig({sources:[source,{...source,id:'duplicate'}]}),/distinct valid bridge ID/);
});
test('automatic source cannot duplicate a configured manual source on the same port',async t=>{
  const main=await mockServer(t), child=await mockServer(t), c=context();
  const file=await configFile(t,configFor(main.port,child.port));
  c.api.user={configPath:()=>file};
  const devices=[{deviceId:'2.8',expectedName:'Kitchen Lamp'}];
  const p=new LocalAlexaRelay(c.log,{sources:[
    {id:'legacy',port:child.port,pin,devices},
    {id:'automatic',bridgeId:childId,devices}
  ]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  assert.equal(c.definitions.size,1);
  assert.ok(c.definitions.has(p.uuid('source:legacy:2.8')));
});
