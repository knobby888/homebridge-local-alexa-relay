'use strict';
const net = require('node:net');
const {privateHost, validPort, validPin} = require('./lan');
const MAX_BODY = 1024 * 1024, MAX_HEADER = 16 * 1024;
const keyOf = x => x.aid + '.' + x.iid;

// A dedicated plaintext HAP event connection. Node's HTTP client cannot parse
// EVENT/1.0 frames, so use a bounded, incremental parser for this one socket.
function subscribe(source, targets, onEvent, onClose = () => {}, onReady = () => {}) {
  const host = source.host || '127.0.0.1';
  if ((host !== '127.0.0.1' && (!privateHost(host) || source.approved !== true)) ||
      !validPort(source.port) || !validPin(source.pin)) throw Error('Invalid approved HAP event source');
  if (!Array.isArray(targets) || !targets.length || targets.length > 2048 ||
      targets.some(x=>!Number.isSafeInteger(x?.aid)||x.aid<1||!Number.isSafeInteger(x.iid)||x.iid<1)) throw Error('Invalid HAP event targets');
  const unique = [...new Map(targets.map(x=>[keyOf(x),{aid:x.aid,iid:x.iid,ev:true}])).values()];
  const watched = new Set(unique.map(keyOf));
  const body = JSON.stringify({characteristics:unique});
  let buffer=Buffer.alloc(0), ready=false, closed=false, reason='connection closed';
  const socket=net.createConnection({host,port:source.port});
  socket.unref();
  socket.setKeepAlive(true,30000);
  const timeout=setTimeout(()=>fail('event subscription timed out'),5000);timeout.unref?.();
  function fail(message) { reason=message;socket.destroy(); }
  function stop() { reason='stopped';socket.destroy(); }
  socket.on('connect',()=>{
    socket.write('PUT /characteristics HTTP/1.1\r\nHost: '+host+':'+source.port+
      '\r\nAuthorization: '+source.pin+'\r\nContent-Type: application/hap+json\r\nAccept: application/hap+json\r\nConnection: keep-alive\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
  });
  socket.on('error',()=>{reason='event connection failed';});
  socket.once('close',()=>{closed=true;clearTimeout(timeout);onClose(reason);});
  socket.on('data',chunk=>{
    try {
      if(buffer.length+chunk.length>MAX_BODY+MAX_HEADER) throw Error('event frame too large');
      buffer=Buffer.concat([buffer,chunk]);
      while(buffer.length) {
        const end=buffer.indexOf('\r\n\r\n');
        if(end<0){if(buffer.length>MAX_HEADER)throw Error('event header too large');break;}
        if(end>MAX_HEADER)throw Error('event header too large');
        const lines=buffer.subarray(0,end).toString('ascii').split('\r\n');
        const first=lines.shift();
        const match=/^(HTTP\/1\.[01]|EVENT\/1\.0) (\d{3})(?: |$)/.exec(first);
        if(!match)throw Error('invalid HAP event frame');
        const headers=new Map();
        for(const line of lines){
          const i=line.indexOf(':');if(i<1)throw Error('invalid HAP event header');
          const k=line.slice(0,i).toLowerCase(),v=line.slice(i+1).trim();
          if(headers.has(k))throw Error('duplicate HAP event header');
          headers.set(k,v);
        }
        const code=Number(match[2]),length=headers.get('content-length');
        // A 204 has no body. Some servers use chunked 207 responses; fail
        // closed and retain polling rather than misparse an unknown frame.
        if(headers.has('transfer-encoding') || (length===undefined && code!==204) ||
          (length!==undefined&&!/^\d+$/.test(length)))throw Error('unsupported HAP event framing');
        const size=Number(length||0);
        if(!Number.isSafeInteger(size)||size>MAX_BODY||code===204&&size!==0)throw Error('invalid HAP event length');
        if(buffer.length<end+4+size)break;
        const payload=buffer.subarray(end+4,end+4+size);
        buffer=buffer.subarray(end+4+size);
        if(match[1].startsWith('HTTP')) {
          if(ready||![204,207].includes(code))throw Error('HAP events not accepted');
          if(code===207) {
            const result=JSON.parse(payload.toString('utf8'));
            if(!Array.isArray(result.characteristics))throw Error('invalid subscription response');
            // Track only explicitly accepted subscriptions.
            for(const target of unique) {
              const accepted=result.characteristics.find(x=>keyOf(x)===keyOf(target));
              if(accepted?.status!==0)watched.delete(keyOf(target));
            }
            if(!watched.size)throw Error('HAP events not accepted');
          }
          ready=true;clearTimeout(timeout);onReady();
        } else {
          if(!ready||code!==200)throw Error('unexpected HAP event');
          const result=JSON.parse(payload.toString('utf8'));
          if(!Array.isArray(result.characteristics))throw Error('invalid HAP event body');
          if(result.characteristics.some(x=>x && watched.has(keyOf(x))))onEvent();
        }
      }
    } catch(e) {fail(e.message);}
  });
  return {stop,get ready(){return ready;},get closed(){return closed;}};
}
module.exports={subscribe};
