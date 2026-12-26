'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const MAX_AGE=24*60*60*1000;
const fileFor=storage=>storage&&path.join(storage,'local-alexa-relay-discovery.json');
// Only topology, never PINs. Cached candidates are informational and cannot
// be added until a live scan revalidates the current approval list.
const scope=hosts=>JSON.stringify(hosts.map(h=>[h.host,h.bridges.map(b=>[b.bridgeId||'',b.port]).sort()]).sort());
const fields=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
async function readCache(storage,hosts){
  try{
    const file=fileFor(storage);
    if(!file||(await fs.stat(file)).size>4*1024*1024)return null;
    const cached=JSON.parse(await fs.readFile(file,'utf8'));
    if(cached.scope!==scope(hosts)||!Number.isFinite(cached.at)||Date.now()-cached.at>MAX_AGE||cached.at>Date.now()||!Array.isArray(cached.items)||!Array.isArray(cached.candidates))return null;
    return {at:cached.at,items:cached.items.filter(i=>!i.host||hosts.some(h=>h.host===i.host)),candidates:cached.candidates,bridgeCount:cached.bridgeCount};
  }catch{return null;}
}
async function writeCache(storage,hosts,result){
  const file=fileFor(storage);if(!file)return;
  const tmp=file+'.'+process.pid+'.tmp';
  try{
    const data={at:Date.now(),scope:scope(hosts),bridgeCount:result.bridgeCount,
      items:result.items.map(i=>fields(i,['bridgeId','bridgeName','port','host','hostName','manual','deviceId','name','kind','lightProfile','type'])),
      candidates:result.candidates.map(c=>fields(c,['host','bridgeId','port','name']))};
    const json=JSON.stringify(data);if(Buffer.byteLength(json)>4*1024*1024)return;
    await fs.writeFile(tmp,json,{mode:0o600});await fs.rename(tmp,file);
  }catch{await fs.unlink(tmp).catch(()=>{});}
}
module.exports={readCache,writeCache};
