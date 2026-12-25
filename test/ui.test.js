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
    getPluginConfig:async()=>JSON.parse(JSON.stringify(old)), request:async()=>{ calls++;return response; },
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));
  assert.equal($('device').options.length,2);
  assert.match($('device').options[1].textContent,/Dummy switch.*Child.*Switch/);
  $('search').value='missing';$('search').dispatchEvent(new w.Event('input'));
  assert.equal($('device').options.length,1);
  $('search').value='dummy';$('search').dispatchEvent(new w.Event('input'));
  $('device').value='0';$('device').dispatchEvent(new w.Event('change'));
  $('alias').value='Alexa dummy';$('add').click();await tick();
  assert.equal(saved[0].sources[0].id,'legacy');
  assert.equal(saved[0].sources[1].devices[0].name,'Alexa dummy');
  assert.equal(saved[0].relays[0].id,'native');
  assert.equal(saved[0]._bridge.username,old[0]._bridge.username);
  assert.equal($('device').options.length,1);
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
    request:async(_path,payload)=>{requests.push(JSON.parse(JSON.stringify(payload)));return {items:payload.remoteHosts.length?[item]:[],candidates:[candidate],errors:[],bridgeCount:payload.remoteHosts.length};},
    updatePluginConfig:async blocks=>{saved=JSON.parse(JSON.stringify(blocks));},
    disableSaveButton(){},enableSaveButton(){},toast:{error(msg){throw Error(msg);}}
  };
  w.eval(fs.readFileSync(path.join(dir,'config.js'),'utf8'));
  await w.eval(fs.readFileSync(path.join(dir,'settings.js'),'utf8'));
  assert.equal(requests[0].remoteHosts.length,0);
  $('host-candidate').value=host;$('host-candidate').dispatchEvent(new w.Event('change'));
  assert.equal($('host-ip').value,host);
  $('host-name').value='Main Pi';$('host-pin').value=pin;$('approve-host').click();await tick();
  assert.equal(saved[0].remoteHosts[0].host,host);
  assert.equal(requests.at(-1).remoteHosts[0].pin,pin);
  assert.equal($('host-pin').value,'');
  $('search').value='main pi dummy';$('search').dispatchEvent(new w.Event('input'));
  assert.match($('device').options[1].textContent,/Main Pi/);
  $('device').value='0';$('device').dispatchEvent(new w.Event('change'));$('add').click();await tick();
  assert.equal(saved[0].sources[0].host,host);
  assert.equal(saved[0].sources[0].bridgeId,candidate.bridgeId);
  const section=$('approved-hosts');
  section.querySelector('input[type=number]').value=12345;
  section.querySelector('input[type=password]').value='111-22-333';
  [...section.querySelectorAll('button')].find(b=>b.textContent.includes('manual port')).click();await tick();
  assert.equal(saved[0].remoteHosts[0].bridges[0].pin,'111-22-333');
  assert.equal(saved[0].remoteHosts[0].bridges[0].bridgeId,candidate.bridgeId);
  assert.equal(saved[0].sources.length,1);
});
