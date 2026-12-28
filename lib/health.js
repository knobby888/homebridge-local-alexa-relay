'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const filename=storage=>storage&&path.join(storage,'local-alexa-relay-health.json');
function initHealth(source){
  source.health={state:'starting',lastScanAt:0,lastAttemptAt:0,scanMs:null,successful:0,failed:0,expired:0,queueRejected:0,confirmed:0,unconfirmed:0,superseded:0,lastCommandMs:null,lastQueueMs:null,lastCommandAt:0,lastVerification:'none',recoveries:0};
  source.pendingChecks=new Map();
}
async function readHealth(storage){
  try{
    const file=filename(storage);
    if(!file||(await fs.stat(file)).size>1024*1024)return null;
    return JSON.parse(await fs.readFile(file,'utf8'));
  }catch{return null;}
}
class Health {
  constructor(platform){
    this.p=platform;
    this.file=filename(platform.api.user?.storagePath?.());
    this.startedAt=Date.now();
    this.pending=Promise.resolve();
    this.writing=false;
    this.dirty=false;
  }
  snapshot(){
    const p=this.p,now=Date.now();
    return {updatedAt:now,startedAt:this.startedAt,stopped:p.stopped,ready:p.ready,sources:p.config.sources.map(s=>({
      id:s.id,host:s.host||'Local',selected:s.devices.size,available:s.health.state==='online'?s.last.size:0,
      events:!p.config.liveUpdates?'disabled':s.monitor?.session?.ready&&!s.monitor.session.closed?'live':'polling',
      sensors:[...s.sensorReadings.values()],alarms:[...s.alarmReadings.values()],pollSeconds:p.pollPeriod(s)/1000,
      ...s.health
    }))};
  }
  start(){
    this.publish();
    this.timer=setInterval(()=>{this.p.watchdog();this.publish();},5000);
    this.timer.unref?.();
  }
  publish(){
    if(!this.file)return;
    if(this.writing){this.dirty=true;return;}
    this.writing=true;
    const tmp=this.file+'.'+process.pid+'.tmp';
    const data=JSON.stringify(this.snapshot());
    this.pending=(async()=>{
      try{await fs.writeFile(tmp,data,{mode:0o600});await fs.rename(tmp,this.file);this.warned=false;}
      catch(e){if(!this.warned)this.p.log.warn('Local health dashboard storage unavailable');this.warned=true;await fs.unlink(tmp).catch(()=>{});}
      finally{this.writing=false;if(this.dirty){this.dirty=false;this.publish();}}
    })();
  }
  stop(){clearInterval(this.timer);this.publish();}
}
module.exports={Health,initHealth,readHealth};
