'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const dir = path.join(__dirname,'../homebridge-ui/public');
const tick = () => new Promise(resolve => setImmediate(resolve));
test('settings UI searches, adds, renames, refreshes and removes without losing legacy settings',async t=>{
  const dom = new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w = dom.window, $ = id=>w.document.getElementById(id);
  const old = [{platform:'LocalAlexaRelay',name:'Relay',_bridge:{username:'AA:BB:CC:00:00:03'},pollSeconds:10,
    sources:[{id:'legacy',port:12345,pin:'234-56-789',devices:[{deviceId:'2.8',expectedName:'Lamp'}]}],
    relays:[{id:'native',name:'Existing relay'}]}];
  const lamp = {bridgeId:'AABBCC000001',bridgeName:'Main',port:12345,deviceId:'2.8',name:'Lamp',kind:'DimmableLight'};
  const dummy = {bridgeId:'AABBCC000002',bridgeName:'Child',port:12346,deviceId:'2.8',name:'Dummy switch',kind:'OnOffOutlet',type:'Switch'};
  let response = {items:[lamp,dummy],errors:[],bridgeCount:2}, saved, calls=0;
  w.homebridge = {
    getPluginConfig:async()=>JSON.parse(JSON.stringify(old)), request:async route=>{if(route==='/discover-cache')return null;calls++;return response;},
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.equal($('device').querySelectorAll('input[type=checkbox]').length,1);
  assert.match($('device').textContent,/Dummy switch.*Child.*Switch/);
  $('search').value='missing';$('search').dispatchEvent(new w.Event('input'));
  assert.equal($('device').querySelectorAll('input[type=checkbox]').length,0);
  $('search').value='dummy';$('search').dispatchEvent(new w.Event('input'));
  $('device').querySelector('input').click();$('add').click();await tick();
  assert.equal(saved[0].sources[0].id,'legacy');
  assert.equal(saved[0].sources[1].devices[0].name,'');
  assert.equal(saved[0].sources[1].devices[0].expectedName,'Dummy switch');
  assert.equal(saved[0].relays,undefined);
  assert.equal($('add-relay'),null);
  assert.equal(saved[0]._bridge.username,old[0]._bridge.username);
  assert.equal($('device').querySelectorAll('input[type=checkbox]').length,0);
  const alias=$('selected').querySelectorAll('input')[1];
  alias.value='New name';alias.dispatchEvent(new w.Event('change'));await tick();
  assert.equal(saved[0].sources[1].devices[0].name,'New name');
  response={items:[lamp],errors:[{bridgeName:'Child',message:'Offline'}],bridgeCount:2};
  $('refresh').click();await tick();
  assert.equal(calls,2);
  assert.match($('selected').textContent,/Not found in latest scan/);
  assert.equal(saved[0].sources.length,2);
  $('selected').querySelectorAll('button')[1].click();await tick();
  assert.equal(saved[0].sources.length,1);
  assert.equal(saved[0].sources[0].pin,old[0].sources[0].pin);
});
test('UI approves a discovered Pi, searches remote devices and configures a manual PIN override',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  const host='192.168.10.20',pin='234-56-789';
  const candidate={host,bridgeId:'AABBCC100001',port:12345,name:'Dummy child'};
  const item={host,hostName:'Main Pi',bridgeId:candidate.bridgeId,bridgeName:candidate.name,port:12345,deviceId:'2.8',name:'Dummy switch',type:'Switch',kind:'OnOffOutlet'};
  let saved,requests=[];
  w.homebridge={
    getPluginConfig:async()=>[{platform:'LocalAlexaRelay',name:'Relay'}],
    request:async(_path,payload)=>{if(_path==='/discover-cache')return null;requests.push(JSON.parse(JSON.stringify(payload)));return {items:payload.remoteHosts.length?[item]:[],candidates:[candidate],errors:[],bridgeCount:payload.remoteHosts.length};},
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.equal(requests[0].remoteHosts.length,0);
  $('host-candidate').value=host;$('host-candidate').dispatchEvent(new w.Event('change'));
  assert.equal($('host-ip').value,host);
  $('host-name').value='Main Pi';$('host-pin').value=pin;$('approve-host').click();await tick();
  assert.equal(saved[0].remoteHosts[0].host,host);
  assert.equal(requests.at(-1).remoteHosts[0].pin,pin);
  assert.equal($('host-pin').value,'');
  assert.match($('approved-hosts').textContent,/1 compatible accessory found/);
  $('search').value='main pi dummy';$('search').dispatchEvent(new w.Event('input'));
  assert.match($('device').textContent,/Main Pi/);
  $('device').querySelector('input').click();$('add').click();await tick();
  assert.equal(saved[0].sources[0].host,host);
  assert.equal(saved[0].sources[0].bridgeId,candidate.bridgeId);
  const section=$('approved-hosts');
  section.querySelector('input[type=number]').value=12345;
  section.querySelector('input[type=password]').value='111-22-333';
  [...section.querySelectorAll('button')].find(b=>b.textContent.includes('manual port')).click();await tick();
  assert.equal(saved[0].remoteHosts[0].bridges[0].pin,'111-22-333');
  assert.equal(saved[0].remoteHosts[0].bridges[0].bridgeId,candidate.bridgeId);
  assert.match($('approved-hosts').textContent,/Refresh to check changes/);
  assert.equal(saved[0].sources.length,1);
});

test('bulk checklist preserves ticks across searches, drops stale ticks and adds original names in one config update',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  const local={bridgeId:'AABBCC000001',bridgeName:'Main',port:12345,deviceId:'2.8',name:'Lamp',kind:'DimmableLight'};
  const remote={host:'192.168.10.20',hostName:'Main Pi',bridgeId:'AABBCC100001',bridgeName:'Dummy child',port:12345,deviceId:'2.8',name:'Dummy switch',type:'Switch',kind:'OnOffOutlet'};
  const other={...remote,deviceId:'2.9',name:'Dummy upstairs'};
  const offline={...remote,bridgeName:'Other child',deviceId:'2.10',name:'Offline switch'};
  const already={...local,deviceId:'2.11',name:'Existing'};
  let response=[local,remote,other,offline,already],saved,updates=0;
  const initial={platform:'LocalAlexaRelay',remoteHosts:[{host:remote.host,pin:'234-56-789'}],sources:[{id:'legacy',port:local.port,pin:'234-56-789',devices:[{deviceId:already.deviceId,expectedName:already.name,name:'My existing alias'}]}]};
  w.homebridge={
    getPluginConfig:async()=>[JSON.parse(JSON.stringify(initial))],
    request:async route=>route==='/discover-cache'?null:({items:response,errors:[],bridgeCount:2,candidates:[]}),
    updatePluginConfig:async blocks=>{updates++;saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  const search=value=>{$('search').value=value;$('search').dispatchEvent(new w.Event('input'));};
  const choices=()=>[...$('device').querySelectorAll('input[type=checkbox]')];
  assert.equal(choices().length,4);
  search('lamp');choices()[0].click();
  search('dummy');$('select-visible').click();
  assert.equal($('pending-count').textContent,'3 checked');
  assert.equal(choices().filter(x=>x.checked).length,2);
  search('offline');choices()[0].click();
  assert.equal($('pending-count').textContent,'4 checked');
  response=[local,remote,other,already];$('refresh').click();await tick();
  assert.equal($('pending-count').textContent,'3 checked');
  search('dummy');assert.equal(choices().filter(x=>x.checked).length,2);
  $('clear-choices').click();assert.equal($('pending-count').textContent,'0 checked');
  assert.equal($('add').disabled,true);
  search('');$('select-visible').click();assert.equal($('pending-count').textContent,'3 checked');
  $('add').click();await tick();
  assert.equal(updates,1);
  assert.equal(saved[0].sources.length,2);
  assert.equal(saved[0].sources[0].id,'legacy');
  assert.equal(saved[0].sources[0].devices[0].name,'My existing alias');
  assert.deepEqual(saved[0].sources.flatMap(s=>s.devices.slice(s.id==='legacy'?1:0).map(d=>[d.expectedName,d.name])),[['Lamp',''],['Dummy switch',''],['Dummy upstairs','']]);
  assert.equal(choices().length,0);
  assert.equal($('pending-count').textContent,'0 checked');
  $('add').click();await tick();assert.equal(updates,1);
});

test('settings remove only obsolete integrated tiles and relays while retaining all other fields',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window;
  const old={platform:'LocalAlexaRelay',name:'Relay',_bridge:{username:'AA:BB:CC:00:00:03'},pollSeconds:15,liveUpdates:false,startupDelay:5,remoteHosts:[{host:'192.168.10.20',pin:'234-56-789'}],sources:[{id:'legacy',port:12345,pin:'234-56-789',devices:[{deviceId:'2.8',expectedName:'Dummy',name:'Fake Light'}]}]};
  let saved;
  w.homebridge={
    getPluginConfig:async()=>[{...JSON.parse(JSON.stringify(old)),tiles:[{id:'old-tile',name:'Old tile'}],relays:[{id:'native',name:'Existing relay'}]}],
    request:async()=>({items:[],errors:[],bridgeCount:0}),
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  await tick();
  assert.deepEqual(saved,[old]);
  assert.equal(w.document.getElementById('tile-temp'),null);
  assert.equal(w.document.getElementById('add-relay'),null);
});

test('local health dashboard displays bridge state, counts and stale status',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());const w=dom.window,$=id=>w.document.getElementById(id);
  let snapshot={ready:true,stopped:false,updatedAt:Date.now(),sources:[{id:'main',host:'Local',selected:2,available:2,state:'online',events:'live',successful:20,failed:1,confirmed:18,unconfirmed:1,superseded:1,recoveries:2,lastCommandMs:3,lastVerification:'observed requested switch state'}]};
  w.homebridge={getPluginConfig:async()=>[{platform:'LocalAlexaRelay'}],request:async route=>route==='/health'?snapshot:{items:[],errors:[],bridgeCount:0},updatePluginConfig:async()=>{},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  $('refresh-health').click();await tick();assert.match($('health').textContent,/online.*20 accepted.*1 failed.*recoveries: 2/);
  snapshot={...snapshot,stopped:true};$('refresh-health').click();await tick();assert.match($('health').textContent,/Unknown \(stale\)/);
});

test('settings open while live discovery is pending; cached accessory preview cannot be added',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());const w=dom.window,$=id=>w.document.getElementById(id);
  const cached={bridgeId:'AABBCC000002',bridgeName:'Child',port:12346,deviceId:'2.8',name:'Cached Dummy',kind:'OnOffOutlet',type:'Switch'};
  const live={...cached,name:'Live Dummy'};
  let finish,saved;
  w.homebridge={
    getPluginConfig:async()=>[{platform:'LocalAlexaRelay',sources:[{id:'manual',port:12345,pin:'234-56-789',devices:[{deviceId:'2.8',expectedName:'Existing',name:'Existing alias'}]}]}],
    request:async route=>route==='/discover-cache'?{items:[cached],candidates:[],bridgeCount:1}:new Promise(r=>finish=r),
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.match($('selected').textContent,/Existing/);
  assert.match($('device').textContent,/Cached Dummy/);
  assert.equal($('device').querySelector('input').disabled,true);
  assert.equal($('add').disabled,true);
  const name=$('selected').querySelector('input');name.focus();name.value='Editing while scanning';
  finish({items:[live],errors:[],bridgeCount:1,candidates:[]});await tick();
  assert.match($('device').textContent,/Live Dummy/);
  assert.equal($('device').querySelector('input').disabled,false);
  assert.equal($('selected').querySelector('input').value,'Editing while scanning');
  $('device').querySelector('input').click();$('add').click();await tick();
  assert.equal(saved[0].sources[1].devices[0].expectedName,'Live Dummy');
});

test('diagnostic command tracing is disabled by default and can be saved without changing selections',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  const config={platform:'LocalAlexaRelay',sources:[{id:'dummy',port:12345,devices:[{deviceId:'6.9',expectedName:'Bed boost'}]}]};
  let saved;
  w.homebridge={getPluginConfig:async()=>[JSON.parse(JSON.stringify(config))],request:async()=>({items:[],errors:[],bridgeCount:0}),updatePluginConfig:async x=>{saved=x;},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.equal($('command-trace').checked,false);
  $('command-trace').click();await tick();
  assert.equal(saved[0].commandTrace,true);
  assert.equal(JSON.stringify(saved[0].sources),JSON.stringify(config.sources));
  $('command-trace').click();await tick();
  assert.equal(saved[0].commandTrace,false);
});

test('tidy settings tabs, selected search, health on demand and collapsed host overrides preserve configuration',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  const initial={platform:'LocalAlexaRelay',name:'Custom relay',pollSeconds:15,sensorPollSeconds:8,commandTrace:true,liveUpdates:false,startupDelay:3,_bridge:{username:'AA:BB:CC:00:00:03'},remoteHosts:[{host:'192.168.10.20',pin:'234-56-789',bridges:[{port:12345,pin:'111-22-333'}]}],sources:[{id:'dummy',host:'192.168.10.20',port:12345,pin:'234-56-789',devices:[{deviceId:'6.9',expectedName:'Bed boost',name:'Daniel Bed'},{deviceId:'7.9',expectedName:'Other switch',name:''}]}]};
  let updates=0,healthRequests=0,discoveries=0;
  const snapshot={updatedAt:Date.now(),ready:true,sources:[]};
  w.homebridge={getPluginConfig:async()=>[JSON.parse(JSON.stringify(initial))],request:async route=>{
    if(route==='/health'){healthRequests++;return snapshot;}
    if(route==='/discover')discoveries++;
    return {items:[],errors:[],bridgeCount:0};
  },updatePluginConfig:async()=>{updates++;},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  const active=()=>[...w.document.querySelectorAll('[role=tabpanel]')].filter(p=>!p.hidden).map(p=>p.id);
  assert.deepEqual(active(),['panel-selected']);
  assert.equal($('nav-count').textContent,'(2)');
  assert.equal(healthRequests,0);
  assert.equal(discoveries,1);
  $('selected-search').value='Daniel';
  $('selected-search').dispatchEvent(new w.Event('input'));
  assert.equal($('selected').querySelectorAll('input').length,1);
  assert.match($('selected').textContent,/Bed boost.*Alexa name/);
  assert.equal($('count').textContent,'(2)');
  $('selected-search').value='absent';$('selected-search').dispatchEvent(new w.Event('input'));
  assert.match($('selected').textContent,/No selected accessories match/);
  $('tab-network').click();
  assert.deepEqual(active(),['panel-network']);
  assert.equal($('approved-hosts').querySelector('details').open,false);
  assert.match($('approved-hosts').textContent,/Manual ports \/ bridge PINs \(1\)/);
  $('refresh-hosts').click();await tick();assert.equal(discoveries,2);
  $('tab-health').click();await tick();
  assert.deepEqual(active(),['panel-health']);assert.equal(healthRequests,1);
  assert.match($('health').textContent,/Relay running/);
  $('tab-health').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  assert.deepEqual(active(),['panel-advanced']);
  assert.equal($('platform-name').value,'Custom relay');
  assert.equal($('poll').value,'15');
  assert.equal($('sensor-poll').value,'8');
  assert.equal($('command-trace').checked,true);
  assert.equal($('live-updates').checked,false);
  assert.equal($('startup-delay').value,'3');
  $('tab-add').click();$('open-selected').click();
  assert.deepEqual(active(),['panel-selected']);
  assert.equal(updates,0,'navigation and search must never save settings');
});

test('fresh settings open on Connections before finding devices',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  let updates=0;
  w.homebridge={getPluginConfig:async()=>[],request:async()=>({items:[],errors:[],bridgeCount:0}),updatePluginConfig:async()=>{updates++;},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.equal($('panel-network').hidden,false);
  assert.equal($('panel-add').hidden,true);
  assert.equal($('panel-selected').hidden,true);
  assert.match($('local-connection-status').textContent,/No compatible accessories found/);
  assert.match($('approved-hosts').textContent,/No remote hosts approved/);
  assert.equal(w.document.querySelector('[role=tab]').id,'tab-network');
  $('connections-next').click();
  assert.equal($('panel-add').hidden,false);
  assert.equal($('panel-network').hidden,true);
  $('open-network').click();
  assert.equal($('panel-network').hidden,false);
  assert.equal(updates,0);
});

test('HomeKit temperature setting is opt-in and Health distinguishes raw, sent and readback values',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,$=id=>w.document.getElementById(id);
  const initial={platform:'LocalAlexaRelay',sources:[{id:'test',port:12345,devices:[{deviceId:'2.11',expectedName:'Room temperature'}]}]};
  const snapshot={updatedAt:Date.now(),ready:true,sources:[{id:'test',host:'Local',state:'online',available:1,selected:1,events:'live',pollSeconds:5,sensors:[{kind:'TemperatureSensor',name:'Room temperature',value:20.3,rawValue:20.3,inventoryValue:20.3,sentValue:20.5,matterValue:20.5,readMode:'direct',available:true,lastAt:Date.now()}]}]};
  let saved;
  w.homebridge={getPluginConfig:async()=>[JSON.parse(JSON.stringify(initial))],request:async route=>route==='/health'?snapshot:{items:[],errors:[],bridgeCount:0},updatePluginConfig:async x=>{saved=x;},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  assert.equal($('match-homekit-temperature').checked,false);
  $('match-homekit-temperature').click();await tick();assert.equal(saved[0].matchHomeKitTemperature,true);assert.equal(JSON.stringify(saved[0].sources),JSON.stringify(initial.sources));
  $('tab-health').click();await tick();assert.match($('health').textContent,/Room temperature: 20\.30 °C/);assert.match($('health').textContent,/Sent to Matter: 20\.5 · Matter readback: 20\.5/);assert.doesNotMatch($('health').textContent,/Local Matter value differs/);
  $('match-homekit-temperature').click();await tick();assert.equal(saved[0].matchHomeKitTemperature,false);
});

test('experimental alarm health distinguishes current readings from retained unavailable alarm state',async t=>{
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'index.html'),'utf8'),{runScripts:'outside-only'});
  t.after(()=>dom.window.close());const w=dom.window,$=id=>w.document.getElementById(id);
  const now=Date.now(),snapshot={ready:true,updatedAt:now,sources:[{id:'alarms',host:'Local',state:'online',selected:2,available:1,events:'live',pollSeconds:5,alarms:[{name:'Smoke detector',kind:'Smoke alarm',detected:true,available:false,lastAt:now-2000,lowBattery:true},{name:'CO detector',kind:'Carbon monoxide alarm',detected:false,available:true,lastAt:now,lowBattery:null}]}]};
  w.homebridge={getPluginConfig:async()=>[{platform:'LocalAlexaRelay'}],request:async route=>route==='/health'?snapshot:{items:[],errors:[],bridgeCount:0},updatePluginConfig:async()=>{},disableSaveButton(){},enableSaveButton(){},toast:{error(){}}};
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));await tick();
  $('tab-health').click();await tick();
  assert.match($('health').textContent,/Smoke detector.*Unavailable — last known: ALARM DETECTED/);
  assert.match($('health').textContent,/Source reports low battery/);
  assert.match($('health').textContent,/CO detector.*No alarm reported/);
  assert.match($('health').textContent,/Battery status not reported/);
});
