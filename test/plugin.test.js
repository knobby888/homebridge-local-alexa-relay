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
      deviceTypes:Object.fromEntries(['DimmableLight','OnOffOutlet','OnOffLight','TemperatureSensor','HumiditySensor','ContactSensor','MotionSensor','LeakSensor','Fan','LightSensor','AirQualitySensor','SmokeSensor','ColorTemperatureLight','ExtendedColorLight'].map(x=>[x,x])),
      async registerPlatformAccessories(_p,_pl,items){items.forEach(x=>definitions.set(x.UUID,x));},
      async unregisterPlatformAccessories(_p,_pl,items){removed.push(...items);},
      async updateAccessoryState(uuid,name,attrs){updates.push({uuid,name,attrs});state.set(uuid+':'+name,attrs);}
    }
  };
  return {api,log,events,definitions,updates,removed,state};
}

async function mockServer(t, live=false) {
  const eventSockets=new Set(), subscriptions=[], reads=[], directOverrides=new Map();
  let data = fixtures(), fail = false, writes = [], denied = false, directStatus=200, ack;
  const server = http.createServer((req,res)=>{
    if(req.headers.authorization!==pin){res.writeHead(470).end();return;}
    if(fail){res.writeHead(503).end();return;}
    if(req.method==='GET'&&req.url==='/accessories'){
      res.writeHead(200,{'content-type':'application/hap+json'}).end(JSON.stringify({accessories:data}));return;
    }
    if(req.method==='GET'&&req.url.startsWith('/characteristics?id=')){
      const ids=new URL(req.url,'http://127.0.0.1').searchParams.get('id').split(',');
      reads.push(ids);
      if(directStatus!==200){res.writeHead(directStatus).end();return;}
      const characteristics=ids.map(id=>{
        const [aid,iid]=id.split('.').map(Number);
        const c=data.find(a=>a.aid===aid)?.services.flatMap(s=>s.characteristics).find(c=>c.iid===iid);
        return {aid,iid,...(directOverrides.has(id)?directOverrides.get(id):c?{value:c.value,status:c.status||0}:{status:-70402})};
      });
      res.writeHead(characteristics.some(c=>c.status)?207:200).end(JSON.stringify({characteristics}));return;
    }
    if(req.method==='PUT'&&req.url==='/characteristics'){
      let body=''; req.on('data',x=>body+=x);req.on('end',()=>{
        const values=JSON.parse(body).characteristics;
        if(values.every(v=>v.ev===true && !Object.hasOwn(v,'value'))){
          subscriptions.push(...values);
          if(live){eventSockets.add(req.socket);req.socket.on('close',()=>eventSockets.delete(req.socket));res.writeHead(204,{'Connection':'keep-alive'}).end();}
          else res.writeHead(204,{'Connection':'close'}).end();
          return;
        }
        writes.push(...values);
        if(denied){res.writeHead(207).end(JSON.stringify({characteristics:values.map(v=>({...v,status:-70402}))}));return;}
        if(ack){res.writeHead(ack.status).end(ack.body===undefined?undefined:JSON.stringify(ack.body));return;}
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
  t.after(()=>new Promise(resolve=>{for(const socket of eventSockets)socket.destroy();server.close(resolve);}));
  return {port:server.address().port,pin,writes,subscriptions,eventSockets,reads,directOverrides,set directStatus(v){directStatus=v;},
    event(values){const body=JSON.stringify({characteristics:values});const packet='EVENT/1.0 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body;for(const socket of eventSockets){socket.write(packet.slice(0,17));socket.write(packet.slice(17));}},
    get data(){return data},set data(v){data=v},set fail(v){fail=v},set denied(v){denied=v},set ack(v){ack=v}};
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
  assert.equal(validateConfig({relays:[{id:'bad id',name:'X'}]}).relays,undefined);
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

test('obsolete built-in relays are removed while selected external dummy switches keep their IDs',async t=>{
  const c=context(),child=await mockServer(t);
  child.data=namedSwitch('Existing Dummy');
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'dummy',port:child.port,pin,devices:[{deviceId:'2.8',expectedName:'Existing Dummy',name:'Existing Alexa Lamp'}]}],relays:[{id:'lamp',name:'Obsolete built-in relay'}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  const selected={UUID:p.uuid('source:dummy:2.8'),context:{identity:discover(child.data)[0].identity,kind:'OnOffOutlet'}};
  const removedMatter={UUID:p.uuid('relay:lamp'),context:{identity:'relay:lamp',kind:'OnOffOutlet'}};
  const oldHap={UUID:p.uuid('hap-relay:lamp'),context:{relayId:'lamp',on:true}};
  const removedHap=[];
  c.api.unregisterPlatformAccessories=(_p,_pl,items)=>removedHap.push(...items);
  p.configureAccessory(oldHap);
  p.configureMatterAccessory(selected);p.configureMatterAccessory(removedMatter);
  await p.start();
  assert.deepEqual(c.removed,[removedMatter]);
  assert.deepEqual(removedHap,[oldHap]);
  assert.equal(c.definitions.size,1);
  const d=c.definitions.get(selected.UUID);
  assert.equal(d.displayName,'Existing Alexa Lamp');
  await d.handlers.onOff.on();
  assert.deepEqual(child.writes,[{aid:2,iid:9,value:true}]);
  assert.equal(p.config.relays,undefined);
});

test('Matter-only bridge works with legacy relay settings, without creating HAP accessories',async t=>{
  const s=await mockServer(t),c=context();
  c.api.isHapEnabled=()=>false;
  c.api.unregisterPlatformAccessories=()=>assert.fail('Must not unregister HAP when disabled');
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}],relays:[{id:'old',name:'Old Relay'}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  p.configureAccessory({UUID:p.uuid('hap-relay:old')});
  await p.start();
  assert.equal(c.definitions.size,1);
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

const {privateHost,validateHosts} = require('../lib/lan');
const {remoteCandidates,approvedBridges} = require('../lib/bridges');
const hostA='192.168.10.20',hostB='192.168.10.21',remoteId='AABBCC100001',remoteChild='AABBCC100002';
const announcement=(id,port,host,name='Remote')=>({txt:{id},port,addresses:[host],name});
test('remote hosts reject public, loopback, DNS and invalid PINs; unapproved HAP requests rejected',async()=>{
  for (const host of ['8.8.8.8','127.0.0.1','169.254.1.1','::1','localhost','192.168.1.01','192.168.1.1:1234','100.64.1.1']) {
    assert.equal(privateHost(host),false);
    assert.throws(()=>validateHosts([{host,pin}]),/private IPv4/);
  }
  for(const host of ['10.0.0.1','172.16.0.1','172.31.0.1',hostA]) assert.equal(privateHost(host),true);
  assert.throws(()=>validateHosts([{host:hostA,pin:'bad'}]),/PIN/);
  assert.throws(()=>validateConfig({sources:[{id:'remote',host:hostA,bridgeId:remoteId}]}),/approved/);
  await assert.rejects(hap.inventory({host:hostA,port:1234,pin}),/Invalid/);
  await assert.rejects(hap.inventory({host:'8.8.8.8',port:1234,pin,approved:true}),/Invalid/);
});
test('mDNS discovers remote main/child candidates but never probes unapproved IPs',async t=>{
  const file=await configFile(t,configFor(12345,12346));
  const ads=[announcement(remoteId,12345,hostA,'Main Pi'),announcement(remoteChild,23456,hostA,'Dummy child'),
    announcement('AABBCC100003',12345,hostB),announcement('AABBCC100004',12345,'8.8.8.8'),announcement(ownId,12345,hostA)];
  let calls=[];
  const inventory=async b=>{calls.push(b);return namedSwitch('Dummy switch');};
  const unapproved=await discoverAccessories(file,async()=>ads,inventory,[]);
  assert.equal(unapproved.candidates.length,3);
  assert.equal(calls.filter(b=>b.host).length,0);
  calls=[];
  const approved=await discoverAccessories(file,async()=>ads,inventory,[{host:hostA,pin,name:'Main Pi'}]);
  assert.equal(calls.filter(b=>b.host===hostA).length,2);
  assert.equal(calls.some(b=>b.host===hostB),false);
  assert.equal(approved.items.filter(i=>i.host===hostA).length,2);
  assert.ok(approved.items.some(i=>i.bridgeId===remoteChild&&i.type==='Switch'));
  assert.equal(JSON.stringify(approved).includes(pin),false);
});
test('manual IPv4 and port fallback works without mDNS; per-bridge PIN overrides host PIN',async t=>{
  const file=await configFile(t,configFor(12345,12346)),calls=[];
  const override='111-22-333';
  const hosts=[{host:hostA,pin,bridges:[{port:12345,pin:override,name:'Manual dummy'}]}];
  const result=await discoverAccessories(file,async()=>[],async b=>{calls.push(b);return namedSwitch('Dummy');},hosts);
  const remote=calls.find(b=>b.host===hostA);
  assert.equal(remote.pin,override);
  assert.equal(remote.approved,true);
  const item=result.items.find(i=>i.host===hostA);
  assert.equal(item.manual,true);
  const config={remoteHosts:hosts};
  assert.equal(selection.addDevice(config,item),true);
  assert.equal(config.sources[0].host,hostA);
  assert.equal(config.sources[0].port,12345);
  assert.equal(selection.addDevice(config,{...item,bridgeId:remoteId}),false);
  assert.equal(JSON.stringify(result).includes(override),false);
});
test('same ports and device IDs on different Pis remain separate; duplicate bridge IDs rejected',()=>{
  const base={bridgeId:remoteId,host:hostA,port:12345,deviceId:'2.8',name:'Dummy'};
  const config={sources:[]};
  assert.ok(selection.addDevice(config,base));
  assert.ok(selection.addDevice(config,{...base,host:hostB,bridgeId:remoteChild}));
  assert.ok(!selection.addDevice(config,{...base,port:23456}));
  assert.equal(config.sources.length,2);
  assert.ok(selection.matches({...base,hostName:'Main Pi'},'main pi dummy'));
  const cs=remoteCandidates([announcement(remoteId,12345,hostA),announcement(remoteId,12346,hostB)]);
  assert.equal(approvedBridges(cs,validateHosts([{host:hostA,pin},{host:hostB,pin}])).length,0);
  assert.equal(remoteCandidates([announcement(remoteId,12345,hostA),announcement(remoteId,12346,hostA)]).length,0);
});
test('remote command forwarding and dynamic port recovery use the approved numeric IP and correct PIN',async t=>{
  const child=await mockServer(t),next=await mockServer(t),c=context();
  child.data=namedSwitch('Dummy');next.data=namedSwitch('Dummy');
  const file=await configFile(t,configFor(12345,12346));
  c.api.user={configPath:()=>file};
  const hosts=[{host:hostA,pin}];
  const source={id:'remote-child',host:hostA,bridgeId:remoteChild,devices:[{deviceId:'2.8',expectedName:'Dummy'}]};
  const p=new LocalAlexaRelay(c.log,{remoteHosts:hosts,sources:[source]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  let port=child.port,offline=false;
  p.resolveSources=()=>resolveBridges(file,async()=>offline?[]:[announcement(remoteChild,port,hostA)],hosts);
  const original=http.request, captured=[];
  t.mock.method(http,'request',(options,callback)=>{
    captured.push({...options});
    assert.equal(options.hostname,hostA);
    assert.equal(options.headers.Authorization,pin);
    return original({...options,hostname:'127.0.0.1'},callback);
  });
  await p.start();
  assert.equal(c.definitions.size,1);
  const d=[...c.definitions.values()][0];
  await d.handlers.onOff.on();
  assert.deepEqual(child.writes,[{aid:2,iid:9,value:true}]);
  port=next.port;await p.scan(p.config.sources[0]);await d.handlers.onOff.on();
  assert.equal(next.writes.length,1);
  assert.equal(c.definitions.size,1);
  offline=true;await p.scan(p.config.sources[0]);
  assert.equal(c.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,false);
  await assert.rejects(d.handlers.onOff.off(),/unavailable/);
  assert.equal(c.removed.length,0);
  assert.ok(captured.length>0);
});

function leakFixture(value=0) {
  return [{aid:7,services:[
    service('3E',1,[ch('23',2,'Kitchen floor',['pr']),ch('30',3,'LEAK-1',['pr'])]),
    service('00000083-0000-1000-8000-0026BB765291',8,[
      ch('00000070-0000-1000-8000-0026BB765291',9,value,['pr','ev'])
    ])
  ]}];
}
test('native water leak detector maps wet and dry without confusing contact polarity',()=>{
  for (const [value,expected] of [[0,false],[1,true],[false,false],[true,true]]) {
    const [device]=discover(leakFixture(value));
    assert.equal(device.kind,'LeakSensor');
    assert.equal(device.id,'7.8');
    assert.deepEqual(device.clusters,{booleanState:{stateValue:expected}});
    assert.deepEqual(device.chars,{});
  }
  for(const value of [null,2,-1,'0','1','wet',NaN]) assert.deepEqual(discover(leakFixture(value)),[]);
  const missing=leakFixture();missing[0].services[1].characteristics=[];
  assert.deepEqual(discover(missing),[]);
  const denied=leakFixture();denied[0].services[1].characteristics[0].status=-70402;
  assert.deepEqual(discover(denied),[]);
  const hidden=leakFixture();hidden[0].services[1].hidden=true;
  assert.deepEqual(discover(hidden),[]);
});
test('leak sensor is discoverable on approved remote Pi and searchable by water leak',async t=>{
  const file=await configFile(t,configFor(12345,12346));
  const result=await discoverAccessories(file,async()=>[announcement(remoteChild,23456,hostA)],async b=>b.host===hostA?leakFixture():[],[{host:hostA,pin}]);
  assert.equal(result.items.length,1);
  const item=result.items[0];
  assert.equal(item.host,hostA);
  assert.equal(item.type,'Water leak sensor');
  assert.equal(item.kind,'LeakSensor');
  assert.equal(selection.matches(item,'water leak'),true);
  const config={remoteHosts:[{host:hostA,pin}]};
  assert.equal(selection.addDevice(config,item),true);
  assert.equal(config.sources[0].devices[0].expectedName,'Kitchen floor');
});
test('selected leak sensor syncs wet/dry, retains last state when unavailable, and never writes',async t=>{
  const s=await mockServer(t),c=context();
  s.data=leakFixture(0);
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'7.8',expectedName:'Kitchen floor'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  assert.equal(c.definitions.size,1);
  const d=[...c.definitions.values()][0];
  assert.equal(d.deviceType,'LeakSensor');
  assert.equal(d.displayName,'Kitchen floor');
  assert.deepEqual(d.handlers,{});
  assert.deepEqual(c.state.get(d.UUID+':booleanState'),{stateValue:false});
  s.data=leakFixture(1);await p.scan(p.config.sources[0]);
  assert.deepEqual(c.state.get(d.UUID+':booleanState'),{stateValue:true});
  s.data=leakFixture(null);await p.scan(p.config.sources[0]);
  assert.deepEqual(c.state.get(d.UUID+':booleanState'),{stateValue:true});
  assert.equal(c.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,false);
  s.data=leakFixture(0);await p.scan(p.config.sources[0]);
  assert.equal(c.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,true);
  assert.deepEqual(c.state.get(d.UUID+':booleanState'),{stateValue:false});
  assert.equal(s.writes.length,0);
  assert.equal(c.removed.length,0);
});

async function eventually(fn,ms=2000) {
  const end=Date.now()+ms;
  while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,15));}
  assert.ok(fn(),'condition did not become true before timeout');
}
test('real TCP HAP event stream triggers selected leak sensor updates before fallback poll',async t=>{
  const s=await mockServer(t,true),c=context();s.data=leakFixture(0);
  // An unrelated readable event characteristic must not be subscribed.
  s.data.push({aid:9,services:[service('49',8,[ch('25',9,false,['pr','pw','ev'])])]});
  const p=new LocalAlexaRelay(c.log,{pollSeconds:120,sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'7.8',expectedName:'Kitchen floor'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  await eventually(()=>p.config.sources[0].monitor?.session?.ready);
  assert.deepEqual(s.subscriptions,[{aid:7,iid:9,ev:true}]);
  const d=[...c.definitions.values()][0];
  s.data=leakFixture(1);
  s.event([{aid:9,iid:9,value:true}]);await new Promise(r=>setTimeout(r,120));
  assert.equal(c.state.get(d.UUID+':booleanState').stateValue,false);
  s.event([{aid:7,iid:9,value:1}]);
  await eventually(()=>c.state.get(d.UUID+':booleanState').stateValue===true);
  assert.equal(s.writes.length,0);
  for(const sock of s.eventSockets)sock.destroy();
  await eventually(()=>!p.config.sources[0].monitor);
  s.data=leakFixture(0);await p.scan(p.config.sources[0]);
  assert.equal(c.state.get(d.UUID+':booleanState').stateValue,false);
  assert.equal(c.definitions.size,1);
});
test('live update controls default on, allow opt out, and startup delay is bounded',async t=>{
  const s=await mockServer(t,true),c=context();s.data=leakFixture(0);
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'7.8',expectedName:'Kitchen floor'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();assert.equal(p.config.liveUpdates,false);assert.equal(s.subscriptions.length,0);
  assert.equal(validateConfig({}).liveUpdates,true);
  assert.equal(validateConfig({startupDelay:8}).startupDelay,8);
  assert.throws(()=>validateConfig({startupDelay:61}),/startupDelay/);
});
test('light, occupancy and air quality sensors map valid readings only',()=>{
  const data=[{aid:2,services:[
    service('84',8,[ch('6B',9,100,['pr','ev'])]),
    service('86',10,[ch('71',11,1,['pr','ev'])]),
    service('8D',12,[ch('95',13,3,['pr','ev'])])
  ]}];
  const [lux,occupancy,air]=discover(data);
  assert.equal(lux.kind,'LightSensor');assert.deepEqual(lux.clusters,{illuminanceMeasurement:{measuredValue:20001}});
  assert.equal(occupancy.kind,'MotionSensor');assert.deepEqual(occupancy.clusters,{occupancySensing:{occupancy:{occupied:true}}});
  assert.equal(air.kind,'AirQualitySensor');assert.deepEqual(air.clusters,{airQuality:{airQuality:2}});
  data[0].services[0].characteristics[0].value=-1;data[0].services[1].characteristics[0].value=2;data[0].services[2].characteristics[0].value=6;
  assert.deepEqual(discover(data),[]);
});
test('native Fan and Fanv2 use safe speed and active state writes, preserve identity',async t=>{
  const s=await mockServer(t),c=context();
  s.data=[{aid:3,services:[service('3E',1,[ch('23',2,'Bedroom fan',['pr']),ch('30',3,'FAN-1',['pr'])]),
    service('B7',8,[ch('B0',9,1),ch('29',10,40)])]}];
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'3.8',expectedName:'Bedroom fan'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();const d=[...c.definitions.values()][0];
  assert.equal(d.deviceType,'Fan');
  assert.equal(d.clusters.fanControl.percentSetting,40);
  await d.handlers.fanControl.percentSettingChange({percentSetting:75});
  assert.deepEqual(s.writes.slice(-2),[{aid:3,iid:10,value:75},{aid:3,iid:9,value:1}]);
  await d.handlers.fanControl.fanModeChange({fanMode:0});
  assert.deepEqual(s.writes.at(-1),{aid:3,iid:9,value:0});
  const count=s.writes.length;await assert.rejects(d.handlers.fanControl.percentSettingChange({percentSetting:101}),/Invalid/);
  assert.equal(s.writes.length,count);
  await p.scan(p.config.sources[0]);assert.equal(c.state.get(d.UUID+':fanControl').percentCurrent,0);
  const original=[{aid:4,services:[service('40',8,[ch('25',9,true),ch('29',10,25)])]}];
  assert.equal(discover(original)[0].fanNumeric,false);
  original[0].services[0].characteristics[1].perms=['pr'];assert.equal(discover(original).length,0);
});

test('new colour lights get an explicit advanced profile; existing dimmers retain old Matter kind',async t=>{
  const s=await mockServer(t),c=context();
  const colorData=[{aid:2,services:[
    service('3E',1,[ch('23',2,'Kitchen Lamp',['pr']),ch('30',3,'SN-1',['pr'])]),
    service('43',8,[ch('25',9,true),ch('8',10,50),ch('13',11,180),ch('2F',12,50),{...ch('CE',13,250),minValue:160,maxValue:450}])
  ]}];
  s.data=colorData;
  const [capable]=discover(colorData);
  assert.equal(capable.kind,'DimmableLight');
  assert.equal(capable.advanced.kind,'ExtendedColorLight');
  assert.equal(capable.advanced.clusters.colorControl.currentHue,127);
  const oldConfig={sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]};
  const legacy=new LocalAlexaRelay(c.log,oldConfig,c.api);
  t.after(()=>c.events.emit('shutdown'));
  await legacy.start();
  assert.equal([...c.definitions.values()][0].deviceType,'DimmableLight');
  const theConfig={sources:[{id:'main',port:s.port,pin,devices:[]}]};
  const item={port:s.port,bridgeId:mainId,deviceId:'2.8',name:'Kitchen Lamp',lightProfile:'color'};
  assert.equal(selection.addDevice(theConfig,item),true);
  assert.equal(theConfig.sources[0].devices[0].lightProfile,'color');
  const freshContext=context();
  const advanced=new LocalAlexaRelay(freshContext.log,theConfig,freshContext.api);
  t.after(()=>freshContext.events.emit('shutdown'));
  await advanced.start();const d=[...freshContext.definitions.values()][0];
  assert.equal(d.deviceType,'ExtendedColorLight');
  await d.handlers.colorControl.moveToHueAndSaturationLogic({hue:127,saturation:254});
  assert.deepEqual(s.writes.slice(-2),[{aid:2,iid:11,value:180},{aid:2,iid:12,value:100}]);
  await d.handlers.colorControl.moveToColorTemperatureLogic({colorTemperatureMireds:300});
  assert.deepEqual(s.writes.at(-1),{aid:2,iid:13,value:300});
  await advanced.scan(advanced.config.sources[0]);
  assert.equal(freshContext.state.get(d.UUID+':colorControl').colorMode,2);
  const count=s.writes.length;
  await assert.rejects(d.handlers.colorControl.moveToColorTemperatureLogic({colorTemperatureMireds:500}),/bounds/);
  assert.equal(s.writes.length,count);
  colorData[0].services[1].characteristics=colorData[0].services[1].characteristics.filter(x=>x.type!=='13'&&x.type!=='2F');
  assert.equal(discover(colorData)[0].advanced.kind,'ColorTemperatureLight');
  await advanced.scan(advanced.config.sources[0]);
  assert.equal(freshContext.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,false);
});

test('fast dummy-switch commands reuse verified routes and skip the 2.2-second discovery wait',async t=>{
  const child=await mockServer(t),c=context();
  child.data=namedSwitch('Fake Hall Light');
  const source={id:'dummy',bridgeId:childId,devices:[{deviceId:'2.8',expectedName:'Fake Hall Light'}]};
  const p=new LocalAlexaRelay(c.log,{sources:[source]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  let lookups=0,slow=false;
  p.resolveSources=async()=>{
    lookups++;
    if(slow)await new Promise(r=>setTimeout(r,2200));
    return {bridges:[{bridgeId:childId,port:child.port,pin}],remoteBridges:[]};
  };
  await p.start();
  slow=true;
  const endpoint=[...c.definitions.values()][0],route=p.config.sources[0];
  const expires=route.route.expires;
  let start=performance.now();
  await endpoint.handlers.onOff.on();
  const fast=performance.now()-start;
  assert.equal(lookups,1);
  assert.equal(route.route.expires,expires,'cache hits must not renew TTL');
  assert.deepEqual(child.writes,[{aid:2,iid:9,value:true}]);
  route.route.expires=0;
  start=performance.now();
  await endpoint.handlers.onOff.off();
  const cold=performance.now()-start;
  assert.equal(lookups,2);
  assert.deepEqual(child.writes,[{aid:2,iid:9,value:true},{aid:2,iid:9,value:false}]);
  t.diagnostic('Mock LAN dummy-switch command: warm '+fast.toFixed(1)+' ms; rediscovery '+cold.toFixed(1)+' ms (simulated 2200 ms mDNS window).');
  // Never reuse a route to bypass the fresh inventory/identity check.
  child.data=namedSwitch('Different device');
  await assert.rejects(endpoint.handlers.onOff.on(),/unavailable or changed/);
  assert.equal(child.writes.length,2);
  assert.equal(route.route,undefined);
});

test('fast route safely recovers a moved bridge before writing; write failures are never retried',async t=>{
  const old=await mockServer(t),next=await mockServer(t),c=context();
  old.data=namedSwitch('Dummy');next.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'dummy',bridgeId:childId,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  let port=old.port,lookups=0;
  p.resolveSources=async()=>{lookups++;return {bridges:[{bridgeId:childId,port,pin}],remoteBridges:[]};};
  await p.start();
  const endpoint=[...c.definitions.values()][0];
  old.fail=true;port=next.port;
  await endpoint.handlers.onOff.on();
  assert.equal(lookups,2);
  assert.equal(old.writes.length,0);
  assert.deepEqual(next.writes,[{aid:2,iid:9,value:true}]);
  next.denied=true;
  await assert.rejects(endpoint.handlers.onOff.toggle(),/refused/);
  assert.equal(next.writes.length,2);
  assert.equal(lookups,2);
  assert.equal(p.config.sources[0].route,undefined);
  assert.equal(c.definitions.size,1);
});

test('removed tile configuration is ignored and only obsolete relay-plugin tile is unregistered',async t=>{
  const c=context(),s=await mockServer(t);
  const oldConfig={sources:[{id:'original',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp',name:'Original alias'}]}],tiles:[{id:'tile-old',name:'Old tile',temperature:{sourceId:'original',deviceId:'2.11',expectedName:'Room temperature'}}],pollSeconds:15,liveUpdates:false,startupDelay:0};
  const p=new LocalAlexaRelay(c.log,oldConfig,c.api);
  t.after(()=>c.events.emit('shutdown'));
  const tile={UUID:p.uuid('hap-tile:tile-old'),context:{tileId:'tile-old'}};
  const removedHap=[];
  c.api.unregisterPlatformAccessories=(_p,_pl,items)=>removedHap.push(...items);
  p.configureAccessory(tile);
  await p.start();
  assert.deepEqual(removedHap,[tile]);
  assert.equal(c.definitions.size,1);
  assert.equal(c.definitions.get(p.uuid('source:original:2.8')).displayName,'Original alias');
  assert.equal(p.config.pollMs,15000);
  assert.equal(p.config.liveUpdates,false);
  assert.equal(p.config.tiles,undefined);
});

test('offline source self-heals without waiting for the configured 120-second poll',async t=>{
  const s=await mockServer(t),c=context();
  s.fail=true;
  const p=new LocalAlexaRelay(c.log,{pollSeconds:120,sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const src=p.config.sources[0];
  assert.equal(src.health.state,'offline');assert.ok(src.recoveryTimer);
  s.fail=false;
  const until=Date.now()+5000;
  while(src.health.state!=='online'&&Date.now()<until)await new Promise(r=>setTimeout(r,25));
  assert.equal(src.health.state,'online');assert.equal(src.health.recoveries,1);
  assert.equal(c.definitions.size,1);assert.equal(s.writes.length,0);
});

test('one stalled scan does not stop subsequent polls of another source; watchdog never duplicates a queued scan',async t=>{
  const one=await mockServer(t),two=await mockServer(t),c=context();
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'one',port:one.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]},{id:'two',port:two.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const original=p.scan.bind(p);let release,scans=0;
  p.scan=async source=>{if(source.id==='one')await new Promise(r=>release=r);else scans++;return original(source);};
  const first=p.cycle();
  try{
    await new Promise(r=>setImmediate(r));
    await p.config.sources[1].queue;await new Promise(r=>setImmediate(r));
    assert.equal(scans,1);
    await p.cycle();assert.equal(scans,2);
    p.watchdog(Date.now()+60000);
    assert.equal(p.config.sources[0].health.state,'stale');
    assert.equal(p.config.sources[0].recoveryTimer,undefined);
    assert.ok(p.config.sources[0].pollQueued);
  }finally{release();await first;}
});

test('command readback observes actual switch state without replaying momentary or failed writes',async t=>{
  const s=await mockServer(t),c=context();
  s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const src=p.config.sources[0],d=[...c.definitions.values()][0];
  await d.handlers.onOff.on();
  assert.equal(src.health.successful,1);
  await p.scan(src);
  assert.equal(src.health.confirmed,1);
  await d.handlers.onOff.off();
  // Simulate a reset or another controller changing a dummy before readback.
  s.data[0].services[1].characteristics[0].value=true;
  await p.scan(src);
  assert.equal(src.health.unconfirmed,1);
  assert.equal(s.writes.length,2);
  s.denied=true;
  await assert.rejects(d.handlers.onOff.on(),/refused/);
  assert.equal(src.health.failed,1);assert.equal(s.writes.length,3);
  assert.equal(src.health.confirmed,1);
});

test('local health snapshot is credential-free and marks stopped relay',async t=>{
  const storage=await fs.mkdtemp(path.join(os.tmpdir(),'relay-health-'));
  const s=await mockServer(t),c=context();c.api.user={storagePath:()=>storage};
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]},c.api);
  try{
    await p.start();
    await p.health.pending;p.health.publish();await p.health.pending;
    const {readHealth}=require('../lib/health');const data=await readHealth(storage);
    assert.equal(data.sources[0].state,'online');
    assert.equal(data.sources[0].selected,1);
    assert.equal(JSON.stringify(data).includes(pin),false);
    c.events.emit('shutdown');await p.health.pending;
    assert.equal((await readHealth(storage)).stopped,true);
  }finally{c.events.emit('shutdown');await p.health.pending;await fs.rm(storage,{recursive:true,force:true});}
});

test('2000 alternating dummy-switch commands preserve order, identity and exact write count',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Stress Dummy');
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Stress Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const d=[...c.definitions.values()][0],src=p.config.sources[0];
  const started=performance.now();
  for(let i=0;i<2000;i++)await (i%2?d.handlers.onOff.off():d.handlers.onOff.on());
  await p.scan(src);
  assert.equal(s.writes.length,2000);
  assert.ok(s.writes.every((v,i)=>v.iid===9&&v.value===(i%2===0)));
  assert.equal(src.health.successful,2000);
  assert.equal(src.health.failed,0);
  assert.equal(c.definitions.size,1);assert.equal(c.removed.length,0);
  t.diagnostic('2000 mock LAN commands in '+((performance.now()-started)/1000).toFixed(2)+' seconds.');
});

test('temperature and humidity fault flags suppress readings, never fabricate zero',()=>{
  const data=fixtures(),temp=data[0].services[2],hum=data[0].services[3];
  temp.characteristics.push(ch('77',40,1,['pr','ev']));
  hum.characteristics.push(ch('75',41,false,['pr','ev']));
  assert.equal(discover(data).some(d=>d.kind==='TemperatureSensor'||d.kind==='HumiditySensor'),false);
  temp.characteristics.at(-1).value=0;hum.characteristics.at(-1).value=true;
  const items=discover(data);
  assert.equal(items.find(d=>d.kind==='TemperatureSensor').clusters.temperatureMeasurement.measuredValue,2025);
  assert.equal(items.find(d=>d.kind==='HumiditySensor').clusters.relativeHumidityMeasurement.measuredValue,5134);
});

test('temperature sensor fast polls reuse a verified route; other bridges retain normal refresh cadence',async t=>{
  const sensor=await mockServer(t),dummy=await mockServer(t),c=context();
  dummy.data=namedSwitch('Light Dummy');
  const p=new LocalAlexaRelay(c.log,{pollSeconds:10,sensorPollSeconds:5,sources:[
    {id:'sensor',bridgeId:childId,devices:[{deviceId:'2.11',expectedName:'Room temperature'},{deviceId:'2.14',expectedName:'Kitchen Lamp'}]},
    {id:'switch',port:dummy.port,pin,devices:[{deviceId:'2.8',expectedName:'Light Dummy'}]}
  ]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  let resolves=0;
  p.resolveSources=async()=>{resolves++;return {bridges:[{bridgeId:childId,port:sensor.port,pin}],remoteBridges:[]};};
  await p.start();
  const [s,d]=p.config.sources;
  assert.equal(p.pollPeriod(s),5000);assert.equal(p.pollPeriod(d),10000);
  const oldRoute=s.route.expires,oldDummy=d.health.lastScanAt;
  // Simulate the five-second scheduler tick without waiting five seconds.
  s.lastPollStartedAt=performance.now()-5100;s.lastFullPollStartedAt=s.lastPollStartedAt;
  const tchar=sensor.data[0].services[2].characteristics[0];
  tchar.value=19.82;
  await p.cycle(false);
  assert.equal(resolves,1,'intermediate sensor polling must not redo mDNS');
  assert.equal(s.route.expires,oldRoute,'cached sensor read must not renew route TTL');
  assert.equal(d.health.lastScanAt,oldDummy,'ordinary source must not fast poll');
  assert.equal(c.state.get(p.uuid('source:sensor:2.11')+':temperatureMeasurement').measuredValue,1982);
  assert.equal(s.sensorReadings.get('2.11').value,19.82);
  sensor.data[0].services[2].characteristics.push(ch('77',50,1,['pr','ev']));
  await p.scan(s);
  assert.equal(s.sensorReadings.get('2.11').available,false);
  assert.equal(s.sensorReadings.get('2.11').value,19.82);
  assert.equal(c.state.get(p.uuid('source:sensor:2.11')+':bridgedDeviceBasicInformation').reachable,false);
  sensor.data[0].services[2].characteristics.at(-1).value=0;tchar.value=20.1;
  await p.scan(s);
  assert.equal(s.sensorReadings.get('2.11').available,true);
  assert.equal(c.state.get(p.uuid('source:sensor:2.11')+':temperatureMeasurement').measuredValue,2010);
  assert.equal(c.state.get(p.uuid('source:sensor:2.11')+':bridgedDeviceBasicInformation').reachable,true);
});

test('live temperature change synchronizes without waiting for fallback poll; loss preserves reading and marks unavailable',async t=>{
  const s=await mockServer(t,true),c=context();
  const temp=s.data[0].services[2].characteristics[0];temp.perms=['pr','ev'];
  const p=new LocalAlexaRelay(c.log,{pollSeconds:120,sensorPollSeconds:120,sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const wait=async pred=>{for(let i=0;i<100&&!pred();i++)await new Promise(r=>setTimeout(r,20));assert.ok(pred());};
  await wait(()=>s.subscriptions.some(x=>x.iid===12));
  temp.value=-3.47;s.event([{aid:2,iid:12,value:-3.47}]);
  const key=p.uuid('source:room:2.11')+':temperatureMeasurement';
  await wait(()=>c.state.get(key)?.measuredValue===-347);
  assert.equal(p.config.sources[0].sensorReadings.get('2.11').value,-3.47);
  s.fail=true;await p.scan(p.config.sources[0]);assert.equal(p.config.sources[0].sensorReadings.get('2.11').available,false);
  assert.equal(c.state.get(key).measuredValue,-347);
  assert.equal(s.writes.length,0);
});

test('discovery preview cache stores no credentials and isolates approval topology',async t=>{
  const storage=await fs.mkdtemp(path.join(os.tmpdir(),'relay-discovery-'));
  t.after(()=>fs.rm(storage,{recursive:true,force:true}));
  const {readCache,writeCache}=require('../lib/discovery-cache');
  const hosts=validateHosts([{host:hostA,pin}]);
  const response={bridgeCount:1,items:[{host:hostA,bridgeId:remoteId,port:1234,deviceId:'2.8',name:'Dummy',kind:'OnOffOutlet',pin}],candidates:[{host:hostA,bridgeId:remoteId,port:1234,name:'Pi',pin}],errors:[{message:pin}]};
  await writeCache(storage,hosts,response);
  const cache=await readCache(storage,hosts);
  assert.equal(cache.items[0].name,'Dummy');
  assert.equal(JSON.stringify(cache).includes(pin),false);
  assert.equal(await readCache(storage,[]),null);
  const raw=await fs.readFile(path.join(storage,'local-alexa-relay-discovery.json'),'utf8');
  assert.equal(raw.includes(pin),false);
});

test('fixed local sources start while unrelated automatic discovery is still pending',async t=>{
  const direct=await mockServer(t),auto=await mockServer(t),c=context();
  const p=new LocalAlexaRelay(c.log,{sources:[
    {id:'direct',port:direct.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]},
    {id:'auto',bridgeId:childId,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}
  ]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  let resolve;p.resolveSources=()=>new Promise(r=>resolve=r);
  const started=p.start();
  try{
    for(let i=0;i<100&&!c.definitions.has(p.uuid('source:direct:2.8'));i++)await new Promise(r=>setTimeout(r,10));
    assert.ok(c.definitions.has(p.uuid('source:direct:2.8')));
    assert.equal(c.definitions.has(p.uuid('source:auto:2.8')),false);
  }finally{resolve({bridges:[{bridgeId:childId,port:auto.port,pin}],remoteBridges:[]});await started;}
  assert.equal(c.definitions.size,2);
});
test('five-second temperature fallback really updates with live events disabled',async t=>{
  const s=await mockServer(t),c=context();
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,pollSeconds:120,sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const key=p.uuid('source:room:2.11')+':temperatureMeasurement';
  s.data[0].services[2].characteristics[0].value=24.36;
  const started=Date.now();
  while(c.state.get(key)?.measuredValue!==2436&&Date.now()-started<8000)await new Promise(r=>setTimeout(r,50));
  assert.equal(c.state.get(key)?.measuredValue,2436);
  assert.equal(s.writes.length,0);
  t.diagnostic('Temperature fallback updated after '+(Date.now()-started)+' ms with general refresh at 120 seconds.');
});

test('live direct sensor reading wins over differing inventory, preserving precision and IDs',async t=>{
  const s=await mockServer(t),c=context();
  s.directOverrides.set('2.12',{value:20.55});
  s.directOverrides.set('2.15',{value:51.04});
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'},{deviceId:'2.14',expectedName:'Kitchen Lamp'},{deviceId:'2.20',expectedName:'Kitchen Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const source=p.config.sources[0],uuid=p.uuid('source:room:2.11');
  assert.deepEqual(s.reads,[['2.12','2.15']]);
  assert.equal(c.state.get(uuid+':temperatureMeasurement').measuredValue,2055);
  assert.equal(source.sensorReadings.get('2.11').rawValue,20.55);
  assert.equal(source.sensorReadings.get('2.11').inventoryValue,20.25);
  assert.equal(source.sensorReadings.get('2.11').readMode,'direct');
  assert.equal(c.state.get(p.uuid('source:room:2.14')+':relativeHumidityMeasurement').measuredValue,5104);
  s.directOverrides.set('2.12',{value:-3.47});
  await p.scan(source);
  assert.equal(c.state.get(uuid+':temperatureMeasurement').measuredValue,-347);
  assert.equal(source.sensorReadings.get('2.11').value,-3.47);
  s.directOverrides.set('2.12',{status:-70402});
  await p.scan(source);
  assert.equal(source.sensorReadings.get('2.11').available,false);
  assert.equal(source.sensorReadings.get('2.11').value,-3.47);
  assert.equal(c.state.get(uuid+':bridgedDeviceBasicInformation').reachable,false);
  assert.equal(source.last.has('2.20'),true);
  assert.equal(source.health.state,'online');
  s.directOverrides.set('2.12',{value:19.876});
  await p.scan(source);
  assert.equal(c.state.get(uuid+':temperatureMeasurement').measuredValue,1988);
  assert.equal(source.sensorReadings.get('2.11').rawValue,19.876);
  assert.equal(source.sensorReadings.get('2.11').available,true);
  assert.equal(c.removed.length,0);
  assert.equal(s.writes.length,0);
});

test('direct read failure keeps sensor stale; explicitly unsupported route uses labelled inventory fallback',async t=>{
  const s=await mockServer(t),c=context();
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const source=p.config.sources[0];
  s.directStatus=503;s.data[0].services[2].characteristics[0].value=21.4;
  await p.scan(source);
  assert.equal(source.sensorReadings.get('2.11').available,false);
  assert.equal(source.sensorReadings.get('2.11').value,20.25);
  s.directStatus=404;
  await p.scan(source);
  assert.equal(source.sensorReadings.get('2.11').value,21.4);
  assert.equal(source.sensorReadings.get('2.11').readMode,'inventory fallback');
  const count=s.reads.length;
  await p.scan(source);
  assert.equal(s.reads.length,count);
  source.directReadFallback.until=0;
  s.directStatus=200;s.directOverrides.set('2.12',{value:21.1});
  await p.scan(source);
  assert.equal(source.sensorReadings.get('2.11').value,21.1);
  assert.equal(source.sensorReadings.get('2.11').readMode,'direct');
});

test('Matter readback is diagnostic, and a mismatch retries the local publish only',async t=>{
  const s=await mockServer(t),c=context();
  let wrong=true;
  c.api.matter.getAccessoryState=async(uuid,cluster)=>wrong?{measuredValue:1995}:c.state.get(uuid+':'+cluster);
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  await new Promise(resolve=>setImmediate(resolve));
  const source=p.config.sources[0];
  assert.equal(source.sensorReadings.get('2.11').matterValue,19.95);
  const updates=c.updates.filter(x=>x.name==='temperatureMeasurement').length;
  wrong=false;
  await p.scan(source);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(source.sensorReadings.get('2.11').matterValue,20.25);
  assert.equal(c.updates.filter(x=>x.name==='temperatureMeasurement').length,updates+1);
  assert.equal(s.writes.length,0);
});

test('command tracing disambiguates two bed boost switches without changing the route, and refuses swapped identities',async t=>{
  const s=await mockServer(t),c=context(),logs=[];
  c.log.info=message=>logs.push(message);
  const knobby=namedSwitch('Knobby’s bed boost 30 min')[0],sarah=namedSwitch('Sarah’s bed 30 min boost')[0];
  knobby.aid=6;sarah.aid=7;
  for(const a of [knobby,sarah]){a.services[1].iid=9;a.services[1].characteristics[0].iid=10;}
  s.data=[knobby,sarah];
  assert.equal(validateConfig({}).commandTrace,false);
  const p=new LocalAlexaRelay(c.log,{commandTrace:true,liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'6.9',expectedName:'Knobby’s bed boost 30 min'},{deviceId:'7.9',expectedName:'Sarah’s bed 30 min boost',name:'Sarah heating'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const k=c.definitions.get(p.uuid('source:dummy:6.9')),v=c.definitions.get(p.uuid('source:dummy:7.9'));
  assert.notEqual(k.UUID,v.UUID);
  const traces=stage=>logs.filter(m=>m.startsWith('Command trace '+stage+' ')).map(m=>JSON.parse(m.slice(('Command trace '+stage+' ').length)));
  await v.handlers.onOff.on();
  await k.handlers.onOff.on();
  await p.scan(p.config.sources[0]);
  assert.deepEqual(s.writes,[{aid:7,iid:10,value:true},{aid:6,iid:10,value:true}]);
  assert.deepEqual(traces('write').map(x=>[x.name,x.alias,x.deviceId,x.targets[0].aid,x.targets[0].iid]),[
    ['Sarah’s bed 30 min boost','Sarah heating','7.9',7,10],
    ['Knobby’s bed boost 30 min','Knobby’s bed boost 30 min','6.9',6,10]
  ]);
  assert.equal(traces('write')[0].uuid,v.UUID);
  assert.equal(traces('accepted').length,2);
  assert.equal(traces('readback').length,2);
  assert.ok(traces('readback').every(x=>x.matched&&x.actual===true));
  assert.ok(!logs.filter(m=>m.startsWith('Command trace')).some(m=>m.includes(pin)));
  [knobby.aid,sarah.aid]=[sarah.aid,knobby.aid];
  await assert.rejects(v.handlers.onOff.off(),/changed/);
  assert.equal(s.writes.length,2);
  assert.equal(traces('failed').at(-1).deviceId,'7.9');
  assert.equal(traces('write').length,2);
  [knobby.aid,sarah.aid]=[sarah.aid,knobby.aid];
  p.config.commandTrace=false;
  const before=logs.filter(m=>m.startsWith('Command trace')).length;
  await k.handlers.onOff.off();
  await p.scan(p.config.sources[0]);
  assert.deepEqual(s.writes.at(-1),{aid:6,iid:10,value:false});
  assert.equal(logs.filter(m=>m.startsWith('Command trace')).length,before);
});

test('optional HomeKit display mode rounds only Matter temperature, keeps truth and avoids redundant writes',async t=>{
  const s=await mockServer(t),c=context();
  c.api.matter.getAccessoryState=async(uuid,cluster)=>c.state.get(uuid+':'+cluster);
  assert.equal(validateConfig({}).matchHomeKitTemperature,false);
  assert.equal(validateConfig({matchHomeKitTemperature:true}).matchHomeKitTemperature,true);
  const p=new LocalAlexaRelay(c.log,{matchHomeKitTemperature:true,liveUpdates:false,sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'},{deviceId:'2.14',expectedName:'Kitchen Lamp'},{deviceId:'2.8',expectedName:'Kitchen Lamp'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  s.directOverrides.set('2.12',{value:20.1});
  await p.start();
  await new Promise(resolve=>setImmediate(resolve));
  const src=p.config.sources[0],uuid=p.uuid('source:room:2.11'),temp=()=>src.sensorReadings.get('2.11'),count=()=>c.updates.filter(x=>x.uuid===uuid&&x.name==='temperatureMeasurement').length;
  assert.equal(c.definitions.get(uuid).clusters.temperatureMeasurement.measuredValue,2000);
  assert.equal(temp().value,20.1);assert.equal(temp().rawValue,20.1);assert.equal(temp().sentValue,20);assert.equal(temp().matterValue,20);
  assert.equal(c.state.get(p.uuid('source:room:2.14')+':relativeHumidityMeasurement').measuredValue,5134);
  assert.equal(c.state.get(p.uuid('source:room:2.8')+':onOff').onOff,false);
  assert.equal(src.last.get('2.11').clusters.temperatureMeasurement.measuredValue,2010);
  const base=count();
  // Includes a value whose nearest-hundredth encoding would double-round up.
  for(const [input,sent] of [[20.2,2000],[20.249,2000],[20.25,2050],[20.7,2050],[20.75,2100],[20.24,2000],[-1.3,-150],[-1.25,-100],[-0.1,0]]){
    s.directOverrides.set('2.12',{value:input});await p.scan(src);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(temp().rawValue,input);assert.equal(temp().sentValue,sent/100);assert.equal(temp().matterValue,sent/100);
    assert.equal(c.state.get(uuid+':temperatureMeasurement').measuredValue,sent);
  }
  assert.equal(count(),base+6,'same rounded bucket should not republish, including local readback checks');
  assert.equal(c.definitions.size,3);assert.equal(c.removed.length,0);assert.equal(s.writes.length,0);
  // Disabling the option restores exact reporting without changing endpoint UUID.
  p.config.matchHomeKitTemperature=false;s.directOverrides.set('2.12',{value:20.3});await p.scan(src);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(temp().value,20.3);assert.equal(temp().sentValue,20.3);assert.equal(temp().matterValue,20.3);
  assert.equal(c.state.get(uuid+':temperatureMeasurement').measuredValue,2030);
  assert.equal(c.definitions.size,3);assert.equal(c.removed.length,0);
});

test('rounding mode retries an incorrect local Matter readback against sent value, not source',async t=>{
  const s=await mockServer(t),c=context();let wrong=true;
  c.api.matter.getAccessoryState=async(uuid,cluster)=>wrong?{measuredValue:2025}:c.state.get(uuid+':'+cluster);
  const p=new LocalAlexaRelay(c.log,{matchHomeKitTemperature:true,liveUpdates:false,sources:[{id:'room',port:s.port,pin,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();await new Promise(resolve=>setImmediate(resolve));
  const src=p.config.sources[0],n=()=>c.updates.filter(x=>x.name==='temperatureMeasurement').length;
  const before=n();assert.equal(src.sensorReadings.get('2.11').matterValue,20.25);assert.equal(src.sensorReadings.get('2.11').sentValue,20.5);
  wrong=false;await p.scan(src);await new Promise(resolve=>setImmediate(resolve));assert.equal(n(),before+1);assert.equal(src.sensorReadings.get('2.11').matterValue,20.5);
  await p.scan(src);assert.equal(n(),before+1);assert.equal(s.writes.length,0);
});

function alarmFixtures(){
  return [{aid:8,services:[
    service('3E',1,[ch('23',2,'X-Sense alarm',['pr']),ch('30',3,'alarm-serial',['pr'])]),
    service('87',10,[ch('76',11,0,['pr','ev']),ch('23',12,'Smoke detector',['pr']),ch('77',13,0,['pr','ev']),ch('75',14,1,['pr','ev']),ch('79',15,0,['pr','ev'])]),
    service('7F',20,[ch('69',21,0,['pr','ev']),ch('23',22,'CO detector',['pr'])])
  ]}];
}
test('native alarm discovery reports distinct smoke-only and CO-only features and strict values',()=>{
  const data=alarmFixtures();
  const [smoke,co]=discover(data);
  assert.equal(smoke.kind,'SmokeSensor');assert.equal(co.kind,'SmokeSensor');
  assert.deepEqual(smoke.clusters.smokeCoAlarm,{smokeState:0,expressedState:0,hardwareFaultAlert:false,batteryAlert:0});
  assert.deepEqual(co.clusters.smokeCoAlarm,{coState:0,expressedState:0});
  assert.deepEqual(smoke.chars,{});assert.deepEqual(co.chars,{});
  const chars=data[0].services[1].characteristics;
  chars[0].value=1;chars[2].value=1;chars[4].value=1;
  assert.deepEqual(discover(data)[0].clusters.smokeCoAlarm,{smokeState:2,expressedState:1,hardwareFaultAlert:true,batteryAlert:1});
  chars[0].value=0;assert.equal(discover(data).length,1,'fault cannot establish all-clear');
  chars[2].value=0;assert.equal(discover(data)[0].clusters.smokeCoAlarm.expressedState,3);
  for(const v of [null,undefined,2,'0',-1]){chars[0].value=v;assert.equal(discover(data).length,1);}
  chars[0].value=0;chars[0].perms=['pw'];assert.equal(discover(data).length,1);
  data[0].services[2].characteristics[0].value=1;assert.deepEqual(discover(data)[0].clusters.smokeCoAlarm,{coState:2,expressedState:2});
});

test('alarm direct reads are authoritative, fallback is five seconds, critical state retained on failure, no writes',async t=>{
  const s=await mockServer(t),c=context();s.data=alarmFixtures();
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,pollSeconds:120,sensorPollSeconds:120,sources:[{id:'alarms',port:s.port,pin,devices:[{deviceId:'8.10',expectedName:'Smoke detector'},{deviceId:'8.20',expectedName:'CO detector'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  const src=p.config.sources[0],smoke=p.uuid('source:alarms:8.10'),co=p.uuid('source:alarms:8.20');
  s.directOverrides.set('8.11',{value:1});
  await p.start();
  assert.equal(p.pollPeriod(src),5000);
  assert.equal(c.definitions.get(smoke).deviceType,'SmokeSensor');
  assert.deepEqual(c.definitions.get(smoke).handlers,{});
  assert.deepEqual(c.definitions.get(co).handlers,{});
  const state=(uuid)=>c.state.get(uuid+':smokeCoAlarm');
  const reachable=(uuid)=>c.state.get(uuid+':bridgedDeviceBasicInformation').reachable;
  assert.equal(state(smoke).smokeState,2);assert.equal(state(co).coState,0);
  assert.ok(s.reads.flat().includes('8.11'));assert.ok(s.reads.flat().includes('8.13'));
  const count=c.updates.filter(u=>u.name==='smokeCoAlarm').length;
  await p.scan(src);assert.equal(c.updates.filter(u=>u.name==='smokeCoAlarm').length,count);
  s.directOverrides.set('8.11',{status:-70402});await p.scan(src);
  assert.equal(state(smoke).smokeState,2);assert.equal(reachable(smoke),false);assert.equal(src.alarmReadings.get('8.10').detected,true);assert.equal(src.alarmReadings.get('8.10').available,false);
  s.directOverrides.set('8.11',{value:0});s.directOverrides.set('8.13',{status:-70402});await p.scan(src);
  assert.equal(state(smoke).smokeState,2);assert.equal(reachable(smoke),false);
  s.directOverrides.delete('8.13');s.directStatus=404;await p.scan(src);
  assert.equal(state(smoke).smokeState,2);assert.equal(reachable(smoke),false);
  await p.scan(src);assert.equal(reachable(smoke),false);
  src.directReadFallback=undefined;s.directStatus=200;
  await p.scan(src);assert.equal(state(smoke).smokeState,0);assert.equal(reachable(smoke),true);
  s.directOverrides.set('8.21',{value:1});await p.scan(src);
  assert.equal(state(co).coState,2);assert.equal(state(smoke).smokeState,0);
  s.fail=true;await p.scan(src);assert.equal(state(co).coState,2);assert.equal(reachable(co),false);
  assert.equal(p.health.snapshot().sources[0].alarms.find(a=>a.kind==='Carbon monoxide alarm').detected,true);
  assert.equal(s.writes.length,0);assert.equal(c.removed.length,0);
});

test('native alarm updates via HAP events, no physical alarm commands',async t=>{
  const s=await mockServer(t,true),c=context();s.data=alarmFixtures();
  const p=new LocalAlexaRelay(c.log,{sources:[{id:'alarm',port:s.port,pin,devices:[{deviceId:'8.10',expectedName:'Smoke detector'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));
  await p.start();
  const wait=async(fn)=>{for(let i=0;i<100&&!fn();i++)await new Promise(r=>setTimeout(r,20));assert.ok(fn());};
  await wait(()=>s.eventSockets.size>0);
  const uuid=p.uuid('source:alarm:8.10');
  s.data[0].services[1].characteristics[0].value=1;s.event([{aid:8,iid:11,value:1}]);
  await wait(()=>c.state.get(uuid+':smokeCoAlarm')?.smokeState===2);
  assert.equal(s.writes.length,0);
  assert.ok(s.subscriptions.some(x=>x.aid===8&&x.iid===11));
  assert.ok(!s.subscriptions.some(x=>x.aid===8&&x.iid===21));
});

test('restored alarm unreachable before first valid read and no registration when API unsupported',async t=>{
  const s=await mockServer(t),c=context();s.data=alarmFixtures();
  const cfg={liveUpdates:false,sources:[{id:'alarms',port:s.port,pin,devices:[{deviceId:'8.10',expectedName:'Smoke detector'}]}]};
  const p=new LocalAlexaRelay(c.log,cfg,c.api);t.after(()=>c.events.emit('shutdown'));
  const uuid=p.uuid('source:alarms:8.10'),d=discover(s.data)[0];
  p.configureMatterAccessory({UUID:uuid,context:{kind:'SmokeSensor',identity:d.identity}});
  s.fail=true;await p.start();
  assert.equal(c.updates[0].attrs.reachable,false);
  assert.equal(c.definitions.size,0);
  assert.equal(p.config.sources[0].alarmReadings.get('8.10').detected,null);
  s.fail=false;delete c.api.matter.deviceTypes.SmokeSensor;await p.scan(p.config.sources[0]);
  assert.equal(c.definitions.size,0);assert.equal(p.config.sources[0].alarmReadings.get('8.10').available,false);
});

test('ambiguous HAP inventory is refused before any physical write; recovery preserves endpoint',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const original=structuredClone(s.data),src=p.config.sources[0],d=[...c.definitions.values()][0];
  const duplicateAid=[...structuredClone(original),...structuredClone(original)];
  const duplicateService=structuredClone(original);duplicateService[0].services.push(structuredClone(duplicateService[0].services[1]));
  const duplicateChar=structuredClone(original);duplicateChar[0].services[1].characteristics.push({...duplicateChar[0].services[1].characteristics[0]});
  for(const bad of [duplicateAid,duplicateService,duplicateChar]){
    s.data=bad;
    await assert.rejects(d.handlers.onOff.on(),/duplicate HAP/);
    assert.equal(s.writes.length,0);
    await p.scan(src);
    assert.equal(c.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,false);
  }
  s.data=original;await p.scan(src);assert.equal(c.state.get(d.UUID+':bridgedDeviceBasicInformation').reachable,true);
  await d.handlers.onOff.on();assert.equal(s.writes.length,1);assert.equal(c.definitions.size,1);
});

test('only a 204 or complete unambiguous successful HAP acknowledgement counts as accepted',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const src=p.config.sources[0],d=[...c.definitions.values()][0];
  for(const ack of [{status:207},{status:200},{status:207,body:{characteristics:[]}},{status:207,body:{characteristics:[{aid:2,iid:99,status:0}]}},{status:207,body:{characteristics:[{aid:2,iid:9,status:0},{aid:2,iid:9,status:0}]}}]){
    s.ack=ack;await assert.rejects(d.handlers.onOff.on(),/HAP write response|refused/);
  }
  assert.equal(src.health.successful,0);assert.equal(src.health.failed,5);assert.equal(s.writes.length,5,'no automatic retry');
  s.ack={status:207,body:{characteristics:[{aid:2,iid:9,status:0}]}};
  await d.handlers.onOff.on();assert.equal(src.health.successful,1);
  s.ack=undefined;await d.handlers.onOff.off();assert.equal(src.health.successful,2);
});

test('expired queued commands fail promptly and cannot execute later; bounded queue rejects overflow',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  assert.equal(p.commandDeadlineMs,5000);
  p.commandDeadlineMs=50;
  const src=p.config.sources[0],d=[...c.definitions.values()][0];let release;
  const blocker=p.enqueue(src,()=>new Promise(r=>release=r));
  await new Promise(r=>setImmediate(r));
  try{
    const commands=Array.from({length:64},()=>assert.rejects(d.handlers.onOff.on(),/expired before sending/));
    await assert.rejects(d.handlers.onOff.on(),/queue is full/);
    await Promise.all(commands);
    assert.equal(src.commandPending,64);assert.equal(src.health.expired,64);assert.equal(src.health.queueRejected,1);
    assert.equal(src.health.failed,65);assert.equal(s.writes.length,0);
  }finally{release();await blocker;await src.queue;}
  assert.equal(src.commandPending,0);assert.equal(s.writes.length,0);
  p.commandDeadlineMs=5000;
  await d.handlers.onOff.on();assert.equal(s.writes.length,1);
});

test('command expiring during inventory read cannot write after connection recovers',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();const src=p.config.sources[0],d=[...c.definitions.values()][0];
  const real=p.commandInventory.bind(p);let release;
  p.commandInventory=async(...args)=>{await new Promise(r=>release=r);return real(...args);};
  p.commandDeadlineMs=40;
  try{
    await assert.rejects(d.handlers.onOff.on(),/expired before sending/);
    assert.equal(s.writes.length,0);assert.equal(src.health.expired,1);
  }finally{release();await src.queue;p.commandInventory=real;}
  assert.equal(s.writes.length,0);
  p.commandDeadlineMs=5000;await d.handlers.onOff.on();assert.equal(s.writes.length,1);
});

test('command timing includes queue wait, and a write already sent is not expired or retried',async t=>{
  const s=await mockServer(t),c=context();s.data=namedSwitch('Dummy');
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'dummy',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Dummy'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();const src=p.config.sources[0],d=[...c.definitions.values()][0];
  const blocker=p.enqueue(src,()=>new Promise(r=>setTimeout(r,65))); const pending=d.handlers.onOff.on();
  await blocker;await pending;assert.ok(src.health.lastQueueMs>=50);assert.ok(src.health.lastCommandMs>=src.health.lastQueueMs);
  const original=hap.write;
  hap.write=async(...args)=>{await new Promise(r=>setTimeout(r,100));return original(...args);};
  p.commandDeadlineMs=60;
  try{await d.handlers.onOff.off();assert.equal(src.health.expired,0);assert.equal(s.writes.length,2);}
  finally{hap.write=original;}
});

test('watchdog marks stale devices unavailable and coalesces recovery reachability without racing',async t=>{
  const s=await mockServer(t),c=context();
  const p=new LocalAlexaRelay(c.log,{liveUpdates:false,sources:[{id:'main',port:s.port,pin,devices:[{deviceId:'2.8',expectedName:'Kitchen Lamp'},{deviceId:'2.11',expectedName:'Room temperature'}]}]},c.api);
  t.after(()=>c.events.emit('shutdown'));await p.start();
  const src=p.config.sources[0],uuid=p.uuid('source:main:2.8'),u=c.api.matter.updateAccessoryState;let release,calls=[],inFlight=0,max=0;
  c.api.matter.updateAccessoryState=async(id,cluster,attrs)=>{
    if(id===uuid&&cluster==='bridgedDeviceBasicInformation'){
      calls.push(attrs.reachable);inFlight++;max=Math.max(max,inFlight);
      if(!attrs.reachable)await new Promise(r=>release=r);
      await u(id,cluster,attrs);inFlight--;return;
    }
    return u(id,cluster,attrs);
  };
  src.pollQueued=true;
  p.watchdog(Date.now()+60000);await new Promise(r=>setImmediate(r));
  assert.equal(src.health.state,'stale');assert.equal(src.sensorReadings.get('2.11').available,false);
  assert.equal(p.health.snapshot().sources[0].available,0);
  assert.deepEqual(calls,[false]);
  const recovery=p.scan(src);
  try{
    for(let i=0;i<100&&p.availabilityTransitions.get(uuid)?.desired!==true;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(p.availabilityTransitions.get(uuid)?.desired,true);
  }finally{release();await recovery;src.pollQueued=false;}
  assert.deepEqual(calls,[false,true]);assert.equal(max,1);
  assert.equal(src.health.state,'online');assert.equal(src.sensorReadings.get('2.11').available,true);
  assert.equal(c.state.get(uuid+':bridgedDeviceBasicInformation').reachable,true);
});
