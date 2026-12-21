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
