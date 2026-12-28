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
  let queue = Promise.resolve(), revision = 0, refreshAgain=false;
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
  const tabs=['network','add','selected','health','advanced'];
  const changedHosts=new Set();
  function showTab(name,focus=false) {
    for(const tab of tabs){
      const active=tab===name, control=$('tab-'+tab);
      $('panel-'+tab).hidden=!active;
      control.setAttribute('aria-selected',String(active));
      control.tabIndex=active?0:-1;
      control.classList.toggle('btn-primary',active);
      control.classList.toggle('btn-outline-secondary',!active);
      if(active&&focus)control.focus();
    }
    if(name==='health')void refreshHealth();
  }
  function discoveryStatus(text){
    $('status').textContent=text;
    $('network-status').textContent=text;
  }
  function updateConnectionSummary(){
    const status=host=>{
      if(!scanned)return busy?'Waiting for live discovery…':'Not checked — refresh to retry';
      if(changedHosts.has(host))return 'Refresh to check changes';
      const count=items.filter(i=>(i.host||'')===host).length;
      return count?count+' compatible '+(count===1?'accessory':'accessories')+' found':'No compatible accessories found';
    };
    $('local-connection-status').textContent=status('');
    for(const node of $('approved-hosts').querySelectorAll('[data-connection-host]'))node.textContent=status(node.dataset.connectionHost);
  }
  function discoveryBusy(value){
    $('refresh').disabled=value;
    $('refresh-hosts').disabled=value;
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
    $('add').disabled = busy || !scanned || !n;
    $('clear-choices').disabled = !n;
    $('select-visible').disabled = busy || !scanned || !shown.some(item=>!checked.has(keyOf(item)));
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
      box.type = 'checkbox'; box.disabled=busy||!scanned; box.checked = checked.has(key); box.style.flexShrink='0'; box.style.marginRight='0.75rem';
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
    const list = $('selected'); const active=document.activeElement;
    const editing=list.contains(active)&&active?.dataset?.selectionKey?{key:active.dataset.selectionKey,value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
    list.replaceChildren(); let n = 0,visible=0,restore;
    const query=$('selected-search').value.trim().toLowerCase().split(/\s+/);
    for (const source of config.sources || []) {
      for (const d of source.devices || []) {
        n++;
        const match = items.find(i => i.deviceId === d.deviceId && i.name === d.expectedName &&
          relayConfig.sameSource(source,i));
        const haystack=[d.expectedName,d.name,source.host,source.id,match?.hostName,match?.bridgeName,match?.type,d.deviceId].join(' ').toLowerCase();
        if(!query.every(word=>haystack.includes(word)))continue;
        visible++;
        const card = el('div', undefined, 'border rounded p-2 mb-2');
        const row = el('div', undefined, 'd-flex justify-content-between align-items-center mb-1');
        row.append(el('strong',d.expectedName),button('Remove',() => {
          source.devices = source.devices.filter(x => x !== d);
          if ((source.bridgeId || source.host) && !source.devices.length) config.sources = config.sources.filter(x => x !== source);
          change(); renderSelected(); renderChoices();
        }));
        card.append(row,el('div', (match?.hostName ? match.hostName + ' / ' : source.host ? source.host + ' / ' : '') + (match?.bridgeName || source.id) + ' · ' + d.deviceId +
          (scanned && !match ? ' · Not found in latest scan' : ''),'small text-muted mb-2'));
        const inp = el('input',undefined,'form-control form-control-sm');
        inp.dataset.selectionKey=JSON.stringify([source.id,d.deviceId]);
        inp.value = d.name || ''; if(editing?.key===inp.dataset.selectionKey){inp.value=editing.value;restore=inp;} inp.placeholder = d.expectedName; inp.setAttribute('aria-label','Alexa name for '+d.expectedName);
        inp.addEventListener('change',() => { d.name = inp.value.trim(); change(); });
        const aliasLabel=el('label',undefined,'small text-muted mb-0 d-block');
        aliasLabel.append(el('span','Alexa name (optional)'),inp);
        card.append(aliasLabel); list.append(card);
      }
    }
    $('count').textContent = '(' + n + ')';
    $('nav-count').textContent = '(' + n + ')';
    if (!n) list.append(el('p','No accessories selected. Use Add devices to get started.','text-muted small'));
    else if(!visible) list.append(el('p','No selected accessories match your search.','text-muted small'));
    if(restore){restore.focus();restore.setSelectionRange(editing.start,editing.end);}
  }
  function validIP(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p)>255)) return false;
    const [a,b] = parts.map(Number);
    return a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168);
  }
  const validPIN = pin => /^\d{3}-\d{2}-\d{3}$/.test(pin);
  function invalidateHost(host) {
    changedHosts.add(host);
    items = items.filter(i => i.host !== host);
    if(busy)refreshAgain=true;
    renderChoices(); renderSelected();
  }
  function renderHosts(refreshCards=true) {
    const picker = $('host-candidate');
    const previous=picker.value;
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
    if(groups.has(previous))picker.value=previous;
    if(!refreshCards){updateConnectionSummary();return;}
    const list=$('approved-hosts'); list.replaceChildren();
    if(!(config.remoteHosts||[]).length)list.append(el('p','No remote hosts approved.','small text-muted'));
    for (const h of config.remoteHosts || []) {
      const card=el('div',undefined,'border rounded p-2 mb-3');
      const row=el('div',undefined,'d-flex justify-content-between align-items-center');
      row.append(el('strong',(h.name ? h.name+' · ' : '')+h.host),button('Remove approval',()=>{
        if ((config.sources || []).some(s=>s.host===h.host && s.devices?.length)) {
          homebridge.toast.error('Remove this host’s selected accessories first.'); return;
        }
        config.sources=(config.sources || []).filter(s=>s.host!==h.host);
        config.remoteHosts=config.remoteHosts.filter(x=>x!==h);
        invalidateHost(h.host); change(); renderHosts();
      }));
      const manual=el('details',undefined,'mt-2');
      manual.append(el('summary','Manual ports / bridge PINs ('+(h.bridges||[]).length+')','small'));
      const connectionStatus=el('div',undefined,'small text-muted mt-1');
      connectionStatus.dataset.connectionHost=h.host;
      card.append(row,connectionStatus,manual);
      for (const b of h.bridges || []) {
        const part=el('div',undefined,'d-flex justify-content-between align-items-center mb-1');
        part.append(el('span',(b.name || 'Port')+' '+b.port+(b.pin?' · PIN override':''),'small'),button('Remove',()=>{
          h.bridges=h.bridges.filter(x=>x!==b);
          invalidateHost(h.host); change(); renderHosts();
        })); manual.append(part);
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
      manual.append(el('p','Use a fixed HAP port only if automatic discovery fails or a child bridge uses a different PIN.','small text-muted mt-2 mb-1'),port,pin,name,id,add);list.append(card);
    }
    updateConnectionSummary();
  }
  async function refreshHealth(){
    const list=$('health'),btn=$('refresh-health');if(btn.disabled)return;btn.disabled=true;
    try{
      const data=await homebridge.request('/health',{});
      list.replaceChildren();
      if(!data||!Array.isArray(data.sources)){list.textContent='Health data not available yet. Restart the plugin bridge.';return;}
      const stale=data.stopped||Date.now()-data.updatedAt>20000;
      list.append(el('div',stale?'Relay stopped or health data stale':data.ready?'Relay running':'Relay starting',stale?'text-warning font-weight-bold':'text-success font-weight-bold'));
      if(!data.sources.length)list.append(el('div','No configured sources.'));
      for(const src of data.sources){
        const card=el('div',undefined,'border rounded p-2 mt-2');
        card.append(el('strong',src.id+' · '+src.host));
        const status=stale?'Unknown (stale)':src.state;
        card.append(el('div',status+' · '+src.available+'/'+src.selected+' available · '+src.events+' events'));
        card.append(el('div','Last refresh: '+(src.lastScanAt?new Date(src.lastScanAt).toLocaleTimeString():'—')+' · '+(src.scanMs??'—')+' ms'));
        card.append(el('div','Commands: '+src.successful+' accepted · '+src.failed+' failed · last '+(src.lastCommandMs??'—')+' ms'));
        if(src.lastQueueMs!=null||src.expired||src.queueRejected)card.append(el('div','Queue wait: '+(src.lastQueueMs??'—')+' ms · '+(src.expired||0)+' expired before send · '+(src.queueRejected||0)+' queue full','small text-muted'));
        card.append(el('div','Switch readbacks: '+src.confirmed+' observed · '+src.unconfirmed+' not observed · '+(src.superseded||0)+' superseded · recoveries: '+src.recoveries));
        card.append(el('div','Last verification: '+src.lastVerification,'text-muted'));
        for(const alarm of src.alarms||[]){
          const age=alarm.lastAt?Math.max(0,Math.round((Date.now()-alarm.lastAt)/1000)):null;
          const fresh=!stale&&src.state==='online'&&alarm.available&&age!==null&&age<=15;
          const state=alarm.detected===true?'ALARM DETECTED':alarm.detected===false?'No alarm reported':'Unknown';
          card.append(el('div',alarm.name+' ('+alarm.kind+'): '+(fresh?state:'Unavailable — last known: '+state)+(age!==null?' · '+age+'s ago':''),fresh&&alarm.detected===false&&!alarm.fault?'small':'small text-warning font-weight-bold'));
          if(alarm.fault)card.append(el('div','Source health fault or inactive status.','small text-warning'));
          if(alarm.lowBattery===true)card.append(el('div','Source reports low battery.','small text-warning'));
          else if(alarm.lowBattery==null)card.append(el('div','Battery status not reported.','small text-muted'));
        }
        for(const sensor of src.sensors||[]){
          const age=sensor.lastAt?Math.max(0,Math.round((Date.now()-sensor.lastAt)/1000)):null;
          const value=Number.isFinite(sensor.value)?sensor.value.toFixed(2)+(sensor.kind==='TemperatureSensor'?' °C':'%'):'—';
          const fresh=!stale&&src.state==='online'&&sensor.available&&age!==null&&age<=Math.max(15,2*(src.pollSeconds||5)+5);
          card.append(el('div',sensor.name+': '+value+' · '+(fresh?'last read '+age+'s ago':'stale / unavailable'+(age!==null?' · last read '+age+'s ago':'')),fresh?'small':'small text-warning'));
          const raw=v=>Number.isFinite(v)?String(v):'—';
          const sent=sensor.sentValue??sensor.value;
          card.append(el('div','Source ('+(sensor.readMode||'unknown')+'): '+raw(sensor.rawValue)+' · Inventory: '+raw(sensor.inventoryValue)+' · Sent to Matter: '+raw(sent)+' · Matter readback: '+raw(sensor.matterValue),'small text-muted'));
          if(fresh&&Number.isFinite(sensor.matterValue)&&sensor.matterValue!==sent)card.append(el('div','Local Matter value differs; retrying publication on next refresh.','small text-warning'));
        }
        list.append(card);
      }
    }catch{list.textContent='Unable to read local health data.';}finally{btn.disabled=false;}
  }
  async function refresh(first=false) {
    if (busy) {refreshAgain=true;return;}
    busy = true; scanned=false; renderChoices(); discoveryBusy(true); discoveryStatus('Scanning local bridges in the background…');
    $('warnings').replaceChildren();$('network-warnings').replaceChildren();updateConnectionSummary();
    const approved=JSON.parse(JSON.stringify(config.remoteHosts||[]));
    const sameApprovals=()=>JSON.stringify(config.remoteHosts||[])===JSON.stringify(approved);
    let completed=false;
    if(first===true){
      // A stale cache is only a preview, never a basis for adding accessories.
      Promise.resolve().then(()=>homebridge.request('/discover-cache',{remoteHosts:approved})).then(cached=>{
        if(completed||!busy||!sameApprovals()||!cached||!Array.isArray(cached.items))return;
        items=cached.items.filter(i=>!i.host||approved.some(h=>h.host===i.host));
        candidates=cached.candidates||[];
        discoveryStatus('Last scan: '+items.length+' accessories · refreshing in background…');
        renderHosts(false);renderChoices();
      }).catch(()=>{});
    }
    try {
      const result = await homebridge.request('/discover',{remoteHosts:approved});
      completed=true;
      if(!sameApprovals()){refreshAgain=true;return;}
      items=result.items.filter(i=>!i.host||approved.some(h=>h.host===i.host));
      candidates=result.candidates||[];scanned=true;changedHosts.clear();
      discoveryStatus(items.length+' compatible accessories · '+result.bridgeCount+' configured bridges');
      for(const e of result.errors){const message=e.bridgeName+': '+e.message;$('warnings').append(el('div',message));$('network-warnings').append(el('div',message));}
      if(!items.length)$('warnings').append(el('p','Check that source Homebridge bridges are running with UI accessory control enabled.'));
      renderHosts(false);renderSelected();
    }catch(e){
      completed=true;
      discoveryStatus('Discovery failed. Existing selections have not changed. Refresh to retry.');
      const message=e?.message||'Check Homebridge logs and try Refresh again.';
      $('warnings').append(el('p',message));$('network-warnings').append(el('p',message));
    }finally{
      busy=false;discoveryBusy(false);updateConnectionSummary();
      renderChoices();
      if(refreshAgain){refreshAgain=false;void refresh();}
    }
  }
  try {
    blocks = await homebridge.getPluginConfig();
    if (!blocks.length) blocks.push({platform:'LocalAlexaRelay',name:'Local Alexa Relay'});
    config = blocks[0];
    // Remove only obsolete built-in tile/relay configuration. All normal
    // source selections, aliases, host approvals and child bridge settings stay intact.
    if(Object.hasOwn(config,'tiles')||Object.hasOwn(config,'relays')) {
      delete config.tiles; delete config.relays; change();
    }
    $('platform-name').value = config.name || 'Local Alexa Relay';
    $('poll').value = config.pollSeconds ?? 10;
    $('sensor-poll').value=config.sensorPollSeconds??5;
    $('sensor-poll').addEventListener('change',()=>{const n=Number($('sensor-poll').value);if(!Number.isInteger(n)||n<5||n>120){$('sensor-poll').value=config.sensorPollSeconds??5;return;}config.sensorPollSeconds=n;change();});
    $('live-updates').checked = config.liveUpdates !== false;
    $('match-homekit-temperature').checked = config.matchHomeKitTemperature === true;
    $('match-homekit-temperature').addEventListener('change',()=>{config.matchHomeKitTemperature=$('match-homekit-temperature').checked;change();});
    $('command-trace').checked = config.commandTrace === true;
    $('command-trace').addEventListener('change',()=>{config.commandTrace=$('command-trace').checked;change();});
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
    for(const [i,tab] of tabs.entries()){
      const control=$('tab-'+tab);
      control.addEventListener('click',()=>showTab(tab));
      control.addEventListener('keydown',e=>{
        const target=e.key==='ArrowRight'?(i+1)%tabs.length:e.key==='ArrowLeft'?(i+tabs.length-1)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:null;
        if(target!==null){e.preventDefault();showTab(tabs[target],true);}
      });
    }
    $('open-network').addEventListener('click',()=>showTab('network',true));
    $('connections-next').addEventListener('click',()=>showTab('add',true));
    $('open-selected').addEventListener('click',()=>showTab('selected',true));
    $('open-add').addEventListener('click',()=>showTab('add',true));
    $('refresh').addEventListener('click',()=>refresh());
    $('refresh-hosts').addEventListener('click',()=>refresh());
    $('selected-search').addEventListener('input',renderSelected);
    $('refresh-health').addEventListener('click',refreshHealth);
    $('search').addEventListener('input',renderChoices);
    $('select-visible').addEventListener('click',()=>{
      for (const item of shown) checked.add(keyOf(item));
      renderChoices();
    });
    $('clear-choices').addEventListener('click',()=>{ checked.clear(); renderChoices(); });
    $('add').addEventListener('click',()=>{
      if (busy||!scanned) return;
      let added = 0;
      for (const item of availableChoices()) {
        if (checked.has(keyOf(item)) && relayConfig.addDevice(config,item)) added++;
      }
      checked.clear();
      if (added) {change(); $('add-result').textContent=added+' '+(added===1?'accessory':'accessories')+' added. Save and restart to apply.';}
      renderChoices(); renderSelected();
    });
    renderHosts(); renderChoices(); renderSelected();
    showTab((config.sources||[]).some(s=>s.devices?.length)?'selected':'network');
    void refresh(true);
  } catch (e) {
    $('status').textContent = 'Unable to load settings: ' + (e?.message || 'unknown error');
  }
})();
