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
  let blocks, config, items = [], shown = [], scanned = false, busy = false;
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
  function choice() {
    return shown[Number($('device').value)] || null;
  }
  function renderChoices() {
    shown = items.filter(item => !relayConfig.isSelected(config,item) && relayConfig.matches(item,$('search').value));
    $('device').replaceChildren();
    $('device').append(el('option', shown.length ? 'Select an accessory…' : 'No matching unselected accessories'));
    $('device').options[0].value = '';
    for (const [i,item] of shown.entries()) {
      const o = el('option', item.name + ' — ' + item.bridgeName + ' · ' + (item.type || item.kind) + ' (' + item.deviceId + ')');
      o.value = String(i); $('device').append(o);
    }
    $('add').disabled = true;
  }
  function renderSelected() {
    const list = $('selected'); list.replaceChildren(); let n = 0;
    for (const source of config.sources || []) {
      for (const d of source.devices || []) {
        n++;
        const match = items.find(i => i.deviceId === d.deviceId && i.name === d.expectedName &&
          (source.bridgeId ? i.bridgeId === String(source.bridgeId).replace(/[:-]/g,'').toUpperCase() : i.port === source.port));
        const card = el('div', undefined, 'border rounded p-2 mb-2');
        const row = el('div', undefined, 'd-flex justify-content-between align-items-center mb-1');
        row.append(el('strong',d.expectedName),button('Remove',() => {
          source.devices = source.devices.filter(x => x !== d);
          if (source.bridgeId && !source.devices.length) config.sources = config.sources.filter(x => x !== source);
          change(); renderSelected(); renderChoices();
        }));
        card.append(row,el('div', (match?.bridgeName || source.id) + ' · ' + d.deviceId +
          (scanned && !match ? ' · Not found in latest scan' : ''),'small text-muted mb-2'));
        const inp = el('input',undefined,'form-control form-control-sm');
        inp.value = d.name || ''; inp.placeholder = 'Alexa name (optional)'; inp.setAttribute('aria-label','Alexa name for '+d.expectedName);
        inp.addEventListener('change',() => { d.name = inp.value.trim(); change(); });
        card.append(inp); list.append(card);
      }
    }
    $('count').textContent = '(' + n + ')';
    if (!n) list.append(el('p','No accessories selected.','text-muted small'));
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
  async function refresh() {
    if (busy) return;
    busy = true; $('refresh').disabled = true; $('status').textContent = 'Scanning local bridges…';
    $('warnings').replaceChildren();
    try {
      const result = await homebridge.request('/discover');
      items = result.items; scanned = true;
      $('status').textContent = items.length + ' compatible accessories · ' + result.bridgeCount + ' configured bridges';
      for (const e of result.errors) $('warnings').append(el('div',e.bridgeName + ': ' + e.message));
      if (!items.length) $('warnings').append(el('p','Check that Homebridge and child bridges are running with UI accessory control enabled.'));
      renderChoices(); renderSelected();
    } catch (e) {
      $('status').textContent = 'Discovery failed. Existing selections have not changed.';
      $('warnings').append(el('p',e?.message || 'Check Homebridge logs and try Refresh again.'));
    } finally { busy = false; $('refresh').disabled = false; }
  }
  try {
    blocks = await homebridge.getPluginConfig();
    if (!blocks.length) blocks.push({platform:'LocalAlexaRelay',name:'Local Alexa Relay'});
    config = blocks[0];
    $('platform-name').value = config.name || 'Local Alexa Relay';
    $('poll').value = config.pollSeconds ?? 10;
    $('platform-name').addEventListener('change',() => { config.name = $('platform-name').value.trim() || 'Local Alexa Relay'; change(); });
    $('poll').addEventListener('change',() => {
      const n = Number($('poll').value);
      if (!Number.isInteger(n) || n < 5 || n > 120) { $('poll').value = config.pollSeconds ?? 10; return; }
      config.pollSeconds = n; change();
    });
    $('refresh').addEventListener('click',refresh);
    $('search').addEventListener('input',renderChoices);
    $('device').addEventListener('change',() => { $('add').disabled = $('device').value === ''; });
    $('add').addEventListener('click',() => {
      if ($('device').value === '' || !choice()) return;
      if (relayConfig.addDevice(config,choice(),$('alias').value)) {
        $('alias').value = ''; change(); renderChoices(); renderSelected();
      }
    });
    $('add-relay').addEventListener('click',() => {
      const name = $('relay-name').value.trim();
      if (!name) return;
      config.relays ||= [];
      let id; do { id = 'relay-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,8); } while (config.relays.some(r => r.id === id));
      config.relays.push({id,name}); $('relay-name').value = ''; change(); renderRelays();
    });
    renderChoices(); renderSelected(); renderRelays(); await refresh();
  } catch (e) {
    $('status').textContent = 'Unable to load settings: ' + (e?.message || 'unknown error');
  }
})();
