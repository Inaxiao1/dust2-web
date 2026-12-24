import {MotionInput,MOTION_KEY,normalizeMotion,browserQuaternion} from '../shared/motion-input.js';
import {AimAssist,smokeOccludes} from '../shared/aim-assist.js';
import {nativeHost} from './native-host.js';
const ZERO=()=>({yaw:0,pitch:0}),RAD=Math.PI/180;
const OFF_STATUS='陀螺仪已关闭',READY_STATUS='进入对局后启用';
function quarterTurn(value){
 if(!Number.isFinite(value)||value%90!==0)return null;
 return (value%360+360)%360;
}
function isAppleWebKitTouch(){
 const nav=globalThis.navigator;
 const ua=String(nav?.userAgent||'');
 return /(iPad|iPhone|iPod)/i.test(ua)||(/Macintosh/i.test(ua)&&Number(nav?.maxTouchPoints||0)>1);
}

export class MobileAim{
 constructor({storage,raycast,onStatus=()=>{}}){
  Object.assign(this,{storage,raycast,onStatus});this.settings=normalizeMotion(storage.readJSON(MOTION_KEY));this.motion=new MotionInput();this.assist=new AimAssist();this.manual=ZERO();this.active=false;this.source='none';this.lastInput='none';this.lastManualAt=-Infinity;this.lastSensorAt=-Infinity;this.authorized=false;this._permissionPrompted=false;this.status=this.settings.mode==='off'?OFF_STATUS:READY_STATUS;this.native=false;this.generation=0;
  this.landscapeSide=null;
  this.handleMotion=e=>{
   const r=e.rotationRate;
   if(!r||![r.beta,r.gamma,r.alpha].every(Number.isFinite)||this.source==='orientation')return;
   this.source='motion';
   const g=e.accelerationIncludingGravity;
   this.observeGravity(g&&isAppleWebKitTouch()?{x:-g.x,y:-g.y,z:Number.isFinite(g.z)?-g.z:g.z}:g);
   this.sample({rate:{x:r.beta*RAD,y:r.gamma*RAD,z:r.alpha*RAD},time:e.timeStamp,rotation:this.screenAngle()});
  };
  this.handleOrientation=e=>{
   if(this.source==='motion'||![e.alpha,e.beta,e.gamma].every(Number.isFinite))return;
   this.source='orientation';
   const beta=e.beta*RAD,gamma=e.gamma*RAD;
   this.observeGravity({x:-Math.cos(beta)*Math.sin(gamma),y:Math.sin(beta),z:Math.cos(beta)*Math.cos(gamma)});
   this.sample({quaternion:browserQuaternion(e.alpha,e.beta,e.gamma),time:e.timeStamp,rotation:this.screenAngle()});
  };
  const nativeSample=m=>{if(m.type==='motion'&&this.native&&this.active)this.sample(m);};
  const pointer=e=>{if(e.pointerType==='mouse'){this.lastInput='mouse';this.assist.reset();}else if(e.pointerType==='touch')this.lastInput='touch';};
  const blur=()=>this.setActive(false);
  const visibility=()=>{if(document.hidden)blur();};
  const resetOrientation=()=>{
   this.landscapeSide=null;
   if(!this.native)this.calibrate();
  };
  nativeHost.listeners.add(nativeSample);
  document.addEventListener('pointerdown',pointer,{capture:true});
  window.addEventListener('blur',blur);
  document.addEventListener('visibilitychange',visibility);
  screen.orientation?.addEventListener?.('change',resetOrientation);
  window.addEventListener('orientationchange',resetOrientation);
  const unsubscribe=storage.subscribe?.(key=>{if(key===MOTION_KEY)this.applySettings(normalizeMotion(storage.readJSON(MOTION_KEY)));});
  this.dispose=()=>{
   this.clear();
   nativeHost.listeners.delete(nativeSample);
   document.removeEventListener('pointerdown',pointer,{capture:true});
   window.removeEventListener('blur',blur);
   document.removeEventListener('visibilitychange',visibility);
   screen.orientation?.removeEventListener?.('change',resetOrientation);
   window.removeEventListener('orientationchange',resetOrientation);
   unsubscribe?.();
  };
  if(nativeHost.installed)nativeHost.request('motionCapabilities').then(m=>{this.native=!!m.available;this.engine=m.engine;this.reportStatus(m.available?'原生陀螺仪就绪':'设备没有可用陀螺仪');}).catch(()=>this.reportStatus('使用浏览器传感器'));
 }
 observeGravity(gravity){
  if(!gravity||!Number.isFinite(gravity.x)||!Number.isFinite(gravity.y))return;
  // Keep the last known side while the phone is flat or passing through a diagonal.
  const magnitude=Math.hypot(gravity.x,gravity.y,gravity.z??0);
  if(Math.abs(gravity.x)>Math.max(magnitude*.35,Math.abs(gravity.y)*1.5)){
   this.landscapeSide=gravity.x>0?90:270;
  }
 }
 screenAngle(){
  const angle=quarterTurn(screen.orientation?.angle);
  const legacy=quarterTurn(window.orientation);
  const type=screen.orientation?.type;
  const landscape=window.innerWidth>window.innerHeight;
  if(angle===90||angle===270)return angle;
  if(landscape&&(legacy===90||legacy===270))return legacy;
  if(landscape){
   if(this.landscapeSide!==null)return this.landscapeSide;
   // Landscape-native displays can legitimately report zero in landscape.
   if(type?.startsWith('landscape')&&angle!==null)return angle;
   if(type==='landscape-secondary'||type==='portrait-secondary')return 270;
   return 90;
  }
  return angle??legacy??0;
 }
 reportStatus(status){this.status=this.settings.mode==='off'?OFF_STATUS:status;this.onStatus(this.status);}
 configure(patch){
  this.applySettings(normalizeMotion({...this.settings,...patch}));
  this.storage.setItem(MOTION_KEY,JSON.stringify(this.settings));
 }
 applySettings(next){
  if(Object.keys(next).every(key=>next[key]===this.settings[key]))return;
  const modeChanged=next.mode!==this.settings.mode;
  this.settings=next;
  // Native calibration starts the sensor. Stop before clearing the local baseline.
  this.setActive(false);
  this.calibrate();
  if(next.mode==='off'&&this.lastInput==='gyro'){
   this.lastInput='none';
   this.lastManualAt=-Infinity;
  }
  if(modeChanged)this.reportStatus(READY_STATUS);
 }
 async authorize({once=false}={}){
  if(this.settings.mode==='off')return;
  if(nativeHost.installed){try{const m=await nativeHost.request('motionCapabilities');this.native=!!m.available;this.engine=m.engine;this.authorized=this.native;this.reportStatus(this.native?'原生陀螺仪就绪':'设备没有可用陀螺仪');return;}catch{this.native=false;}}
  if(this.settings.mode==='off')return;
  const requestors=[globalThis.DeviceMotionEvent,globalThis.DeviceOrientationEvent].filter(Boolean).filter(c=>typeof c.requestPermission==='function');
  if(once&&this._permissionPrompted&&requestors.length)return;
  if(requestors.length)this._permissionPrompted=true;
  try{
   // Permission calls must originate in this click's transient activation.
   const requests=requestors.map(c=>c.requestPermission());
   const answers=await Promise.all(requests);this.authorized=answers.every(v=>v==='granted')&&!!(globalThis.DeviceMotionEvent||globalThis.DeviceOrientationEvent);
   this.reportStatus(this.authorized?'等待传感器数据':'传感器不可用或未获授权 · 可继续触屏操作');
  }catch{this.authorized=false;this.reportStatus('传感器权限未开启 · 可继续触屏操作');}
 }
 setActive(value){const active=!!value&&this.authorized&&this.settings.mode!=='off';if(active===this.active)return;this.active=active;this.generation++;this.landscapeSide=null;this.motion.reset();this.source='none';this.lastSensorAt=-Infinity;
  window.removeEventListener('devicemotion',this.handleMotion);window.removeEventListener('deviceorientation',this.handleOrientation);
  const generation=this.generation;
  if(this.native)nativeHost.request(active?'startMotion':'stopMotion').catch(error=>{if(active&&generation===this.generation){this.active=false;this.authorized=false;this.motion.reset();this.reportStatus(error.message+' · 可继续触屏操作');}});
  else if(active){window.addEventListener('devicemotion',this.handleMotion);window.addEventListener('deviceorientation',this.handleOrientation);}
  if(!active){this.manual=ZERO();this.assist.reset();}
 }
 sample(sample){if(!this.active)return;if(this.motion.push(sample)){this.lastSensorAt=performance.now();this.status='陀螺仪运行中';}}
 calibrate(){this.motion.reset();this.manual=ZERO();this.assist.reset();if(this.native&&this.active)nativeHost.request('calibrateMotion').catch(()=>{});}
 manualLook(d){this.manual.yaw+=d.yaw;this.manual.pitch+=d.pitch;this.lastManualAt=performance.now();}
 clear(){this.setActive(false);this.manual=ZERO();this.assist.reset();}
 update({now,dt,enabled,touch,self,players,weapon,zoom,fov,yaw,pitch,origin,smokes,blind,snapshotAge,firing,recoil}){
  this.setActive(enabled&&touch&&this.lastInput!=='mouse'&&(this.settings.mode!=='scope'||zoom>0));
  const gyro=this.motion.consume(this.settings,fov,zoom),manual={yaw:this.manual.yaw+gyro.yaw,pitch:this.manual.pitch+gyro.pitch};this.manual=ZERO();
  if(Math.hypot(gyro.yaw,gyro.pitch)>1e-6){this.lastManualAt=now;this.lastInput='gyro';}
  const correctedYaw=yaw+gyro.yaw,correctedPitch=Math.max(-1.48,Math.min(1.48,pitch+gyro.pitch));
  const correction=this.assist.step({now,dt,yaw:correctedYaw,pitch:correctedPitch+recoil,origin,self,players,weapon,zoom,fov,level:this.settings.assist,active:enabled&&touch&&['touch','gyro'].includes(this.lastInput),intent:firing||now-this.lastManualAt<150,blind,snapshotAge,manual,firing,recoil,visible:(from,to)=>{
   if(smokeOccludes(from,to,smokes))return false;const d={x:to.x-from.x,y:to.y-from.y,z:to.z-from.z},length=Math.hypot(d.x,d.y,d.z),hit=this.raycast(from,{x:d.x/length,y:d.y/length,z:d.z/length},length);return hit===null||hit>=length-.03;
  }});
  return {yaw:correctedYaw+correction.yaw,pitch:Math.max(-1.48,Math.min(1.48,correctedPitch+correction.pitch))};
 }
 diagnostics(){return {settings:this.settings,active:this.active,native:this.native,source:this.native?'native':this.source,engine:this.engine||null,status:this.active&&performance.now()-this.lastSensorAt>2500?'等待有效传感器数据':this.status,lastInput:this.lastInput,assistTarget:this.assist.targetId};}
}

export function mountMobileAimSettings(settingsUI,aim){
 const panel=settingsUI.element.querySelector('[data-panel=touch]'),section=document.createElement('div');section.className='motion-settings';
 section.innerHTML=`
  <div class="settings-group">
   <h4>陀螺仪体感瞄准</h4>
   <label class="config-row"><span><strong>陀螺仪模式</strong><small>控制转动手机时是否带动视角</small></span><select data-motion="mode" aria-label="陀螺仪模式"><option value="off">关闭</option><option value="scope">仅开镜启用</option><option value="always">对局中始终启用</option></select></label>
   ${[['horizontal','水平灵敏度',4],['vertical','垂直灵敏度',4],['scope','开镜倍率',2]].map(([id,label,max])=>`<div class="slider-control-head" style="margin-top:12px"><div><span class="control-title">${label}</span></div><output data-value="${id}" class="value-pill"></output></div><input data-motion="${id}" class="cs-range" type="range" min="0.1" max="${max}" step="0.1">`).join('')}
   <label class="config-row" style="margin-top:10px"><span><strong>反转水平</strong></span><input data-motion="invertX" type="checkbox"></label>
   <label class="config-row"><span><strong>反转垂直</strong></span><input data-motion="invertY" type="checkbox"></label>
   <div class="audio-actions-row"><button type="button" data-motion-calibrate>校准陀螺仪</button><span data-motion-status role="status" style="align-self:center;font-size:12px;color:#aabac0"></span></div>
  </div>
  <div class="settings-group">
   <h4>触屏辅助瞄准</h4>
   <label class="config-row"><span><strong>辅助强度</strong><small>准星贴近可见敌人时轻微跟随躯干，狙击开镜减半</small></span><select data-motion="assist"><option value="standard">标准 · 轻度跟随</option><option value="low">低</option><option value="off">关闭</option></select></label>
   <small data-engine-info class="settings-footnote"></small>
  </div>`;
 panel.querySelector('.settings-panel-head').after(section);
 const setFill=el=>{if(!el)return;const min=Number(el.min||0),max=Number(el.max||1),v=Number(el.value||0);el.style.setProperty('--range-pct',((v-min)/(max-min)*100).toFixed(1)+'%');};
 const fields=section.querySelectorAll('[data-motion]');
 const statusEl=section.querySelector('[data-motion-status]');
 const engineEl=section.querySelector('[data-engine-info]');
 const calibrateButton=section.querySelector('[data-motion-calibrate]');
 let syncedSettings;
 const sync=()=>{
  if(syncedSettings!==aim.settings){
   syncedSettings=aim.settings;
   for(const field of fields){
    const value=syncedSettings[field.dataset.motion];
    if(field.type==='checkbox')field.checked=value;
    else if(field.value!==String(value))field.value=value;
    if(field.type==='range'){
     setFill(field);
     section.querySelector(`[data-value="${field.dataset.motion}"]`).textContent=value.toFixed(1);
    }
   }
   calibrateButton.disabled=syncedSettings.mode==='off';
  }
  const status=aim.diagnostics().status;
  if(statusEl.textContent!==status)statusEl.textContent=status;
  const engine=aim.engine?`内核：${aim.engine.name} ${aim.engine.version||''}`:'网页版 · 使用当前浏览器内核';
  if(engineEl.textContent!==engine)engineEl.textContent=engine;
 };
 for(const field of fields){
  const key=field.dataset.motion;
  const event=field.type==='range'?'input':'change';
  field.addEventListener(event,()=>{
   aim.configure({[key]:field.type==='checkbox'?field.checked:field.type==='range'?Number(field.value):field.value});
   if(key==='mode'&&aim.settings.mode!=='off'&&!aim.authorized)void aim.authorize({once:true});
   sync();
  });
 }
 calibrateButton.onclick=async()=>{await aim.authorize();aim.calibrate();sync();};
 sync();
 setInterval(()=>{if(!settingsUI.element.hidden&&!panel.hidden)sync();},500);
}
