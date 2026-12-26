(async function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (text, fn) => {
    const b = el('button', text, 'btn btn-outline-danger btn-sm');
    b.type = 'button'; b.addEventListener('click', fn); return b;
  };
  let blocks, config, items = [], candidates = [], shown = [], scanned = false, busy = false;
  let queue = Promise.resolve(), revision = 0;
  function change() {
    const snapshot = JSON.parse(JSON.stringify(blocks));
    const current = ++revision;
    homebridge.disableSaveButton();
    queue = queue.catch(() => {}).then(async () => {
      try {
        await homebridge.updatePluginConfig(snapshot);
        if (current === revision) homebridge.enableSaveButton();
      } catch {
        homebridge.toast.error('Unable to update settings. Try editing again before saving.');
      }
    });
  }
  const checked = new Set();
  // Stable across search and refresh, including equal HAP IDs on different Pis.
  // Include the original name so a renamed service requires a fresh selection.
  const keyOf = item => JSON.stringify([item.host || '',item.bridgeId && !item.manual ? item.bridgeId : item.port,item.deviceId,item.name]);
  function availableChoices() {
    const unique = new Map();
    for (const item of items) {
      if (!relayConfig.isSelected(config,item)) unique.set(keyOf(item),item);
    }
    return [...unique.values()];
  }
  function updateChoiceButtons() {
    const n = checked.size;
    $('pending-count').textContent = n + ' checked';
    $('add').textContent = n ? 'Add ' + n + (n===1?' accessory':' accessories') : 'Add selected accessories';
    $('add').disabled = busy || !n;
    $('clear-choices').disabled = !n;
    $('select-visible').disabled = busy || !shown.some(item=>!checked.has(keyOf(item)));
  }
  function renderChoices() {
    const available = availableChoices();
    const availableKeys = new Set(available.map(keyOf));
    for (const key of checked) if (!availableKeys.has(key)) checked.delete(key);
    shown = available.filter(item=>relayConfig.matches(item,$('search').value));
    const list = $('device'); list.replaceChildren();
    if (!shown.length) list.append(el('div','No matching unselected accessories','text-muted small p-2'));
    for (const item of shown) {
      const key = keyOf(item);
      const label = el('label',undefined,'d-flex align-items-center border-bottom py-2 px-1 mb-0');
      label.style.cursor = 'pointer';
      const box = el('input',undefined,'form-check-input mr-2');
      box.type = 'checkbox'; box.checked = checked.has(key); box.style.flexShrink='0'; box.style.marginRight='0.75rem';
      const details=el('span',undefined,'flex-grow-1');
      details.append(el('strong',item.name),el('span',(item.host ? (item.hostName || item.host) + ' / ' : '') + item.bridgeName + ' · ' + (item.type || item.kind) + ' (' + item.deviceId + ')','d-block small text-muted'));
      box.addEventListener('change',()=>{
        if (box.checked) checked.add(key); else checked.delete(key);
        updateChoiceButtons();
      });
      label.append(box,details);list.append(label);
    }
    updateChoiceButtons();
  }
  function renderSelected() {
    const list = $('selected'); list.replaceChildren(); let n = 0;
    for (const source of config.sources || []) {
      for (const d of source.devices || []) {
        n++;
        const match = items.find(i => i.deviceId === d.deviceId && i.name === d.expectedName &&
          relayConfig.sameSource(source,i));
        const card = el('div', undefined, 'border rounded p-2 mb-2');
        const row = el('div', undefined, 'd-flex justify-content-between align-items-center mb-1');
        row.append(el('strong',d.expectedName),button('Remove',() => {
          source.devices = source.devices.filter(x => x !== d);
          if ((source.bridgeId || source.host) && !source.devices.length && !relayConfig.usesSource(config,source.id)) config.sources = config.sources.filter(x => x !== source);
          change(); renderSelected(); renderChoices();
        }));
        card.append(row,el('div', (match?.hostName ? match.hostName + ' / ' : source.host ? source.host + ' / ' : '') + (match?.bridgeName || source.id) + ' · ' + d.deviceId +
          (scanned && !match ? ' · Not found in latest scan' : ''),'small text-muted mb-2'));
        const inp = el('input',undefined,'form-control form-control-sm');
        inp.value = d.name || ''; inp.placeholder = d.expectedName; inp.setAttribute('aria-label','Alexa name for '+d.expectedName);
        inp.addEventListener('change',() => { d.name = inp.value.trim(); change(); });
        card.append(inp); list.append(card);
      }
    }
    $('count').textContent = '(' + n + ')';
    if (!n) list.append(el('p','No accessories selected.','text-muted small'));
  }
  let tileStatus={};
  const tileRef=(source,item)=>({sourceId:source.id,deviceId:item.deviceId,expectedName:item.name});
  function renderTileChoices(){
    for(const [id,kind,placeholder] of [['tile-temp','TemperatureSensor','Select a temperature sensor'],['tile-humidity','HumiditySensor','No humidity sensor']]){
      const picker=$(id),old=picker.value;
      picker.replaceChildren();const blank=el('option',placeholder);blank.value='';picker.append(blank);
      const unique=new Map(items.filter(i=>i.kind===kind).map(i=>[keyOf(i),i]));
      for(const [key,item] of unique){
        const source=relayConfig.findSource(config,item);
        if(kind==='TemperatureSensor'&&(config.tiles||[]).some(t=>t.temperature.sourceId===source?.id&&t.temperature.deviceId===item.deviceId))continue;
        if(!relayConfig.matches(item,$('tile-search').value)&&old!==key)continue;
        const opt=el('option',item.name+' — '+[item.hostName||item.host,item.bridgeName].filter(Boolean).join(' / '));opt.value=key;picker.append(opt);
      }
      if([...picker.options].some(o=>o.value===old))picker.value=old;
    }
  }
  function addTile(){
    if(busy)return;
    const temp=items.find(i=>keyOf(i)===$('tile-temp').value&&i.kind==='TemperatureSensor');
    const hum=items.find(i=>keyOf(i)===$('tile-humidity').value&&i.kind==='HumiditySensor');
    if(!temp)return homebridge.toast.error('Select a temperature sensor first.');
    config.tiles ||= [];
    if(config.tiles.length>=100)return homebridge.toast.error('Maximum 100 temperature tiles.');
    const existing=relayConfig.findSource(config,temp);
    if(config.tiles.some(t=>t.temperature.sourceId===existing?.id&&t.temperature.deviceId===temp.deviceId))return;
    const temperature=tileRef(relayConfig.ensureSource(config,temp),temp);
    const humidity=hum?tileRef(relayConfig.ensureSource(config,hum),hum):null;
    let id;do{id='tile-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);}while(config.tiles.some(t=>t.id===id));
    config.tiles.push({id,name:$('tile-name').value.trim()||temp.name,temperature,...(humidity?{humidity}:{}),offset:0,units:'C'});
    $('tile-name').value='';$('tile-temp').value='';$('tile-humidity').value='';$('tile-search').value='';
    change();renderTileChoices();renderTiles();
  }
  function renderTiles(){
    const list=$('tiles');list.replaceChildren();
    if(!config.tiles?.length){list.append(el('p','No temperature tiles configured.','small text-muted'));return;}
    for(const tile of config.tiles){
      const card=el('div',undefined,'border rounded p-2 mb-2');
      const header=el('div',undefined,'d-flex justify-content-between align-items-center mb-1');
      header.append(el('strong',tile.name),button('Remove',()=>{
        config.tiles=config.tiles.filter(t=>t!==tile);
        config.sources=(config.sources||[]).filter(s=>!((s.bridgeId||s.host)&&!s.devices?.length&&!relayConfig.usesSource(config,s.id)&&[tile.temperature?.sourceId,tile.humidity?.sourceId].includes(s.id)));
        change();renderTiles();renderTileChoices();
      }));
      card.append(header,el('div','Temperature: '+tile.temperature.expectedName+' · '+tile.temperature.sourceId,'small text-muted'));
      if(tile.humidity)card.append(el('div','Humidity: '+tile.humidity.expectedName+' · '+tile.humidity.sourceId,'small text-muted'));
      const signature=JSON.stringify([tile.temperature,tile.humidity??null,tile.offset??0]);
      const state=tileStatus[tile.id]?.signature===signature?tileStatus[tile.id]:null;
      const format=v=>Number.isFinite(v)?(tile.units==='F'?v*1.8+32:v).toFixed(1)+' °'+(tile.units||'C'):'—';
      const fresh=state?.available&&Date.now()-state.tempAt<180000;
      const humidityFresh=state?.humidityAvailable&&Date.now()-state.humidityAt<180000;
      card.append(el('div',(fresh?'Current: ':state?.temperature!=null?'Last reading (stale): ':'Waiting for readings after Save & restart: ')+format(state?.temperature)+(tile.humidity?' · Humidity: '+(humidityFresh?state.humidity+'%':'Unavailable'):''),'font-weight-bold my-2'));
      const name=el('input',undefined,'form-control form-control-sm mb-1');name.value=tile.name;name.setAttribute('aria-label','Tile name '+tile.id);
      name.addEventListener('change',()=>{tile.name=name.value.trim()||tile.name;change();renderTiles();});
      const offset=el('input',undefined,'form-control form-control-sm mb-1');offset.type='number';offset.min=-20;offset.max=20;offset.step=0.1;offset.value=tile.offset??0;offset.setAttribute('aria-label','Temperature calibration in Celsius');
      offset.addEventListener('change',()=>{const v=Number(offset.value);if(!Number.isFinite(v)||Math.abs(v)>20){offset.value=tile.offset??0;return;}tile.offset=v;change();renderTiles();});
      const units=el('select',undefined,'form-control form-control-sm mb-2');for(const u of ['C','F']){const o=el('option',u==='C'?'Celsius':'Fahrenheit');o.value=u;units.append(o);}units.value=tile.units||'C';units.setAttribute('aria-label','Temperature display units');
      units.addEventListener('change',()=>{tile.units=units.value;change();renderTiles();});
      card.append(el('label','Tile name','small'),name,el('label','Calibration offset (°C)','small'),offset,el('label','Display units','small'),units);
      const samples=Array.isArray(state?.samples)?state.samples.filter(s=>s.at>=Date.now()-7*86400000):[];
      const recent=samples.filter(s=>s.at>=Date.now()-86400000);
      if(recent.length)card.append(el('div','24h low '+format(Math.min(...recent.map(s=>s.temperature)))+' · high '+format(Math.max(...recent.map(s=>s.temperature))),'small'));
      const details=el('details',undefined,'small mt-1');details.append(el('summary','Recent history (up to 7 days stored locally)'));
      if(!samples.length)details.append(el('p','No samples yet.'));
      else{
        const table=el('table',undefined,'table table-sm mb-0');const head=el('tr');for(const title of ['Time','Temperature','Humidity'])head.append(el('th',title));table.append(head);
        for(const sample of samples.slice().reverse()){const row=el('tr');row.append(el('td',new Date(sample.at).toLocaleString()),el('td',format(sample.temperature)),el('td',Number.isFinite(sample.humidity)?sample.humidity+'%':'—'));table.append(row);}
        details.append(table);
      }
      card.append(details);list.append(card);
    }
  }
  async function refreshTileStatus(){
    if(!config.tiles?.length)return;
    try{tileStatus=await homebridge.request('/tile-status',{})||{};}catch{tileStatus={};}
    renderTiles();
  }
  function renderRelays() {
    $('relays').replaceChildren();
    for (const r of config.relays || []) {
      const row = el('div',undefined,'input-group mb-2');
      const inp = el('input',undefined,'form-control'); inp.value = r.name; inp.setAttribute('aria-label','Relay name '+r.id);
      inp.addEventListener('change',() => {
        if (!inp.value.trim()) { inp.value = r.name; return; }
        r.name = inp.value.trim(); change();
      });
      row.append(inp,button('Remove',() => { config.relays = config.relays.filter(x => x !== r); change(); renderRelays(); }));
      $('relays').append(row);
    }
  }
  function validIP(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p)>255)) return false;
    const [a,b] = parts.map(Number);
    return a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168);
  }
  const validPIN = pin => /^\d{3}-\d{2}-\d{3}$/.test(pin);
  function invalidateHost(host) {
    items = items.filter(i => i.host !== host);
    renderChoices(); renderSelected(); renderTileChoices();
  }
  function renderHosts() {
    const picker = $('host-candidate');
    picker.replaceChildren();
    const placeholder = el('option','Pick a host or enter its IP below'); placeholder.value=''; picker.append(placeholder);
    const groups = new Map();
    for (const c of candidates) {
      if (!groups.has(c.host)) groups.set(c.host,[]);
      groups.get(c.host).push(c);
    }
    for (const [host,cs] of groups) {
      const o=el('option',host+' — '+cs.map(c=>c.name).join(', ')); o.value=host; picker.append(o);
    }
    const list=$('approved-hosts'); list.replaceChildren();
    for (const h of config.remoteHosts || []) {
      const card=el('div',undefined,'border rounded p-2 mb-3');
      const row=el('div',undefined,'d-flex justify-content-between align-items-center');
      row.append(el('strong',(h.name ? h.name+' · ' : '')+h.host),button('Remove approval',()=>{
        if ((config.sources || []).some(s=>s.host===h.host && (s.devices?.length||relayConfig.usesSource(config,s.id)))) {
          homebridge.toast.error('Remove this host’s selected accessories and temperature tiles first.'); return;
        }
        config.sources=(config.sources || []).filter(s=>s.host!==h.host);
        config.remoteHosts=config.remoteHosts.filter(x=>x!==h);
        invalidateHost(h.host); change(); renderHosts();
      }));
      card.append(row,el('p','Manual HAP ports / per-bridge PIN overrides','small text-muted mt-2 mb-1'));
      for (const b of h.bridges || []) {
        const part=el('div',undefined,'d-flex justify-content-between align-items-center mb-1');
        part.append(el('span',(b.name || 'Port')+' '+b.port+(b.pin?' · PIN override':''),'small'),button('Remove',()=>{
          h.bridges=h.bridges.filter(x=>x!==b);
          invalidateHost(h.host); change(); renderHosts();
        })); card.append(part);
      }
      const port=el('input',undefined,'form-control form-control-sm mb-1'); port.type='number';port.min=1;port.max=65535;port.placeholder='HAP port (not UI port)';port.setAttribute('aria-label','Manual HAP port for '+h.host);
      const pin=el('input',undefined,'form-control form-control-sm mb-1');pin.type='password';pin.placeholder='Optional bridge PIN override';pin.autocomplete='off';pin.setAttribute('aria-label','Bridge PIN override for '+h.host);
      const name=el('input',undefined,'form-control form-control-sm mb-1');name.placeholder='Bridge name (optional)';name.setAttribute('aria-label','Manual bridge name for '+h.host);
      const id=el('input',undefined,'form-control form-control-sm mb-1');id.placeholder='Bridge username / ID (optional)';id.setAttribute('aria-label','Manual bridge ID for '+h.host);
      const add=el('button','Add / update manual port','btn btn-outline-primary btn-sm');add.type='button';
      add.addEventListener('click',()=>{
        const n=Number(port.value),secret=pin.value.trim();
        if (!Number.isInteger(n)||n<1||n>65535||(secret&&!validPIN(secret))) {homebridge.toast.error('Enter a valid HAP port and optional PIN.');return;}
        h.bridges ||= [];
        const existing=h.bridges.find(b=>b.port===n);
        const announced=candidates.find(c=>c.host===h.host&&c.port===n);
        const entered=id.value.trim().replace(/[:-]/g,'').toUpperCase();
        if (entered && !/^[0-9A-F]{12}$/.test(entered)) {homebridge.toast.error('Bridge ID must contain 12 hexadecimal characters.');return;}
        if (entered && announced && entered!==announced.bridgeId) {homebridge.toast.error('Bridge ID conflicts with the latest advertisement.');return;}
        const bridgeId=entered || existing?.bridgeId || announced?.bridgeId;
        const entry={port:n,name:name.value.trim(),...(secret?{pin:secret}:{}),...(bridgeId?{bridgeId}:{})};
        h.bridges=h.bridges.filter(b=>b.port!==n && (!bridgeId||b.bridgeId!==bridgeId));h.bridges.push(entry);
        change(); invalidateHost(h.host); renderHosts();
      });
      card.append(port,pin,name,id,add);list.append(card);
    }
  }
  async function refresh() {
    if (busy) return;
    busy = true; updateChoiceButtons(); $('refresh').disabled = true; $('status').textContent = 'Scanning local bridges…';
    $('warnings').replaceChildren();
    try {
      const approved = JSON.parse(JSON.stringify(config.remoteHosts || []));
      const result = await homebridge.request('/discover',{remoteHosts:approved});
      items = result.items.filter(i=>!i.host || (config.remoteHosts || []).some(h=>h.host===i.host) && JSON.stringify(config.remoteHosts || [])===JSON.stringify(approved));
      candidates = result.candidates || []; scanned = true;
      $('status').textContent = items.length + ' compatible accessories · ' + result.bridgeCount + ' configured bridges';
      for (const e of result.errors) $('warnings').append(el('div',e.bridgeName + ': ' + e.message));
      if (!items.length) $('warnings').append(el('p','Check that Homebridge and child bridges are running with UI accessory control enabled.'));
      renderHosts(); renderChoices(); renderSelected(); renderTileChoices(); await refreshTileStatus();
    } catch (e) {
      $('status').textContent = 'Discovery failed. Existing selections have not changed.';
      $('warnings').append(el('p',e?.message || 'Check Homebridge logs and try Refresh again.'));
    } finally { busy = false; $('refresh').disabled = false; updateChoiceButtons(); }
  }
  try {
    blocks = await homebridge.getPluginConfig();
    if (!blocks.length) blocks.push({platform:'LocalAlexaRelay',name:'Local Alexa Relay'});
    config = blocks[0];
    $('platform-name').value = config.name || 'Local Alexa Relay';
    $('poll').value = config.pollSeconds ?? 10;
    $('live-updates').checked = config.liveUpdates !== false;
    $('startup-delay').value = config.startupDelay ?? 0;
    $('live-updates').addEventListener('change',()=>{config.liveUpdates=$('live-updates').checked;change();});
    $('startup-delay').addEventListener('change',()=>{const n=Number($('startup-delay').value);if(!Number.isInteger(n)||n<0||n>60){$('startup-delay').value=config.startupDelay??0;return;}config.startupDelay=n;change();});
    $('platform-name').addEventListener('change',() => { config.name = $('platform-name').value.trim() || 'Local Alexa Relay'; change(); });
    $('poll').addEventListener('change',() => {
      const n = Number($('poll').value);
      if (!Number.isInteger(n) || n < 5 || n > 120) { $('poll').value = config.pollSeconds ?? 10; return; }
      config.pollSeconds = n; change();
    });
    $('host-candidate').addEventListener('change',()=>{
      $('host-ip').value=$('host-candidate').value;
      const h=(config.remoteHosts || []).find(x=>x.host===$('host-ip').value);
      $('host-name').value=h?.name || ''; $('host-pin').value='';
    });
    $('approve-host').addEventListener('click',()=>{
      const host=$('host-ip').value.trim(), pin=$('host-pin').value.trim(), name=$('host-name').value.trim();
      if (!validIP(host)||!validPIN(pin)) {homebridge.toast.error('Use a private IPv4 address and Homebridge PIN (XXX-XX-XXX).');return;}
      config.remoteHosts ||= [];
      const current=config.remoteHosts.find(h=>h.host===host);
      if (current) {current.pin=pin;current.name=name;}
      else config.remoteHosts.push({host,pin,name,bridges:[]});
      $('host-pin').value=''; change(); invalidateHost(host); renderHosts(); refresh();
    });
    $('refresh').addEventListener('click',refresh);
    $('search').addEventListener('input',renderChoices);
    $('select-visible').addEventListener('click',()=>{
      for (const item of shown) checked.add(keyOf(item));
      renderChoices();
    });
    $('clear-choices').addEventListener('click',()=>{ checked.clear(); renderChoices(); });
    $('add').addEventListener('click',()=>{
      if (busy) return;
      let added = 0;
      for (const item of availableChoices()) {
        if (checked.has(keyOf(item)) && relayConfig.addDevice(config,item)) added++;
      }
      checked.clear();
      if (added) change();
      renderChoices(); renderSelected();
    });
    $('add-relay').addEventListener('click',() => {
      const name = $('relay-name').value.trim();
      if (!name) return;
      config.relays ||= [];
      let id; do { id = 'relay-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,8); } while (config.relays.some(r => r.id === id));
      config.relays.push({id,name}); $('relay-name').value = ''; change(); renderRelays();
    });
    $('tile-search').addEventListener('input',renderTileChoices);
    $('add-tile').addEventListener('click',addTile);
    $('refresh-tiles').addEventListener('click',refreshTileStatus);
    renderHosts(); renderChoices(); renderSelected(); renderRelays(); renderTileChoices(); renderTiles(); await refresh();
  } catch (e) {
    $('status').textContent = 'Unable to load settings: ' + (e?.message || 'unknown error');
  }
})();
