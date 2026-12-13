import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {MotionInput,normalizeMotion,screenRotation,browserQuaternion} from '../shared/motion-input.js';
import {AimAssist,smokeOccludes} from '../shared/aim-assist.js';
import {sampleShotDirection} from '../shared/aim.js';
import {getWeapon} from '../shared/weapons.js';
import {touchModeEnabled,shouldTryUnadjustedPointerLock} from '../shared/touch-input.js';
import {DEVICE_TYPE_KEY,normalizeDeviceType,deviceTypeToTouchMode,getStoredDeviceType,setStoredDeviceType,mobileDevice,subscribeDeviceType} from '../client/device-profile.js';
const rad=Math.PI/180,settings=normalizeMotion({mode:'always'});
test('touch auto mode detects mobile/tablet/BiliApp/HarmonyOS/iPadOS without breaking Windows/Mac desktops',()=>{
  assert.equal(touchModeEnabled('auto',false,'Android DustIIAndroid/1.2.0'),true);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 BiliApp/77500100'),true);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 ArkWeb/4.1.6.1 BiliHarmony/1.0.0'),true);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'),true);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',5),true);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',10),false);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) BiliApp/1.0',0),false);
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',0),false);
  assert.equal(touchModeEnabled('off',true,'DustIIAndroid/1.2.0',5),false);
  assert.equal(touchModeEnabled('on',false,'Desktop',0),true);
  assert.equal(touchModeEnabled('auto',false,'Desktop',0),false);
  assert.equal(touchModeEnabled('auto',true,'Android',5),true);
  // Windows 2-in-1 / touch laptop with mouse attached must stay desktop mode in auto
  assert.equal(touchModeEnabled('auto',true,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',10,{finePointer:true}),false);
  // Mac desktop with external touch display / Sidecar (finePointer: true) must stay desktop mode
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',5,{finePointer:true}),false);
  // Explicit real mouse interaction overrides touch auto mode on any hybrid/tablet device
  assert.equal(touchModeEnabled('auto',true,'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36',5,{mouseObserved:true}),false);
  // Explicit touch tap enables touch mode even on Windows 2-in-1
  assert.equal(touchModeEnabled('auto',false,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',10,{finePointer:true,touchObserved:true}),true);
});
test('unadjustedMovement pointer lock is only attempted on Windows Chromium desktop browsers',()=>{
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),true);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'),true);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',{inIframe:true}),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',{allowUnadjusted:false}),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 QQBrowser/13.0'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Electron/28.0.0 Chrome/120.0.0.0 Safari/537.36'),false);
  assert.equal(shouldTryUnadjustedPointerLock('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'),false);
});
test('manual device type preference normalizes, syncs with touch storage, notifies listeners, and overrides mobileDevice()',()=>{
  const map=new Map();
  const memStorage={
    getItem:k=>map.has(k)?map.get(k):null,
    setItem:(k,v)=>map.set(k,String(v)),
    readJSON:(k,fb={})=>{try{const v=map.get(k);return v?JSON.parse(v):fb;}catch{return fb;}},
  };
  assert.equal(normalizeDeviceType('pc'),'desktop');
  assert.equal(normalizeDeviceType('off'),'desktop');
  assert.equal(normalizeDeviceType('touch'),'mobile');
  assert.equal(normalizeDeviceType('on'),'mobile');
  assert.equal(normalizeDeviceType('weird'),'auto');
  assert.equal(deviceTypeToTouchMode('desktop'),'off');
  assert.equal(deviceTypeToTouchMode('mobile'),'on');
  assert.equal(deviceTypeToTouchMode('auto'),'auto');

  map.set('dust2.touch.v1',JSON.stringify({mode:'on',sensitivity:1.2}));
  assert.equal(getStoredDeviceType(memStorage),'mobile');

  const events=[];
  const unsub=subscribeDeviceType(mode=>events.push(mode));
  setStoredDeviceType('desktop',memStorage);
  assert.equal(map.get(DEVICE_TYPE_KEY),'desktop');
  assert.equal(JSON.parse(map.get('dust2.touch.v1')).mode,'off');
  assert.equal(JSON.parse(map.get('dust2.touch.v1')).sensitivity,1.2);
  assert.deepEqual(events,['desktop']);

  setStoredDeviceType('mobile',memStorage);
  assert.equal(JSON.parse(map.get('dust2.touch.v1')).mode,'on');
  assert.deepEqual(events,['desktop','mobile']);
  unsub();

  const prev=getStoredDeviceType();
  try{
    setStoredDeviceType('mobile');
    assert.equal(mobileDevice(),true);
    setStoredDeviceType('desktop');
    assert.equal(mobileDevice(),false);
  }finally{
    setStoredDeviceType(prev);
  }
});
const near=(a,b,t=1e-8)=>assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);
const q=(degrees,axis=new Vector3(1,0,0))=>new Quaternion().setFromAxisAngle(axis,degrees*rad).toArray();
const enemy=(id='e',angle=2)=>({id,alive:true,team:'T',x:-Math.tan(angle*rad)*20,y:0,z:-20});
const base=()=>({now:1000,dt:1/60,yaw:0,pitch:0,origin:{x:0,y:1.206,z:0},self:{id:'me',team:'CT',alive:true},players:[enemy()],weapon:getWeapon('ak47'),active:true,intent:true,snapshotAge:10,visible:()=>true});
test('gyro defaults to off and preserves saved modes and valid ranges',()=>{
 const defaults=normalizeMotion();
 assert.equal(defaults.mode,'off');
 assert.equal(defaults.assist,'standard');
 assert.equal(defaults.horizontal,1);
 for(const mode of ['always','scope','off'])assert.equal(normalizeMotion({mode}).mode,mode);
 assert.equal(normalizeMotion({mode:'unknown',horizontal:Infinity,vertical:-4,scope:99}).mode,'off');
 assert.equal(normalizeMotion({horizontal:Infinity,vertical:-4,scope:99}).scope,2);
});
test('both landscape orientations map native device axes correctly',()=>{for(const rotation of [90,270]){const m=new MotionInput();m.push({quaternion:q(0),time:0,rotation});m.push({quaternion:q(1),time:10,rotation});const d=m.consume(settings);near(d.yaw,rotation===90?-rad:rad);near(d.pitch,0);}const d=screenRotation({x:0,y:rad,z:0},90);near(d.pitch,rad);near(d.yaw,0);});
test('quaternion sign and 360 degree crossings never jump',()=>{const m=new MotionInput();m.push({quaternion:q(359),time:0,rotation:90});m.push({quaternion:q(360).map(v=>-v),time:10,rotation:90});near(m.consume(settings).yaw,-rad);m.push({quaternion:q(1),time:20,rotation:90});near(m.consume(settings).yaw,-rad);});
test('pause, calibration, orientation change and interrupted sensors establish a fresh baseline',()=>{const m=new MotionInput();m.push({quaternion:q(0),time:0});m.push({quaternion:q(1),time:10});m.reset();m.push({quaternion:q(50),time:20});near(m.consume(settings).pitch,0);m.push({quaternion:q(90),time:1000});near(m.consume(settings).pitch,0);m.push({quaternion:q(100),time:1010,rotation:90});near(m.consume(settings).yaw,0);assert.equal(m.push({quaternion:q(30),time:900}),false);});
test('gyro integrates the same physical rotation at 30/60/90/120 FPS',()=>{const results=[];for(const fps of [30,60,90,120]){const m=new MotionInput();let total=0,next=1000/fps;m.push({quaternion:q(0),time:0,rotation:90});for(let t=10;t<=1000;t+=10){m.push({quaternion:q(t*.03),time:t,rotation:90});if(t>=next){total+=m.consume(settings).yaw;next+=1000/fps;}}total+=m.consume(settings).yaw;results.push(total);}for(const value of results)near(value,-30*rad);});
test('browser relative rotation matches native axes and zoom/inversion',()=>{const m=new MotionInput();m.push({quaternion:browserQuaternion(0,0,0),time:0,rotation:90});m.push({quaternion:browserQuaternion(0,1,0),time:10,rotation:90});near(m.consume({...settings,invertX:true},40,1).yaw,rad*Math.tan(20*rad));m.push({rate:{x:1,y:0,z:0},time:20,rotation:90});near(m.consume({...settings,mode:'scope'},90,0).yaw,0);});
test('invalid samples cannot corrupt later rotation',()=>{const m=new MotionInput();assert.equal(m.push({quaternion:[NaN,0,0,1],time:0}),false);m.push({quaternion:q(0),time:0});assert.equal(m.push({quaternion:q(160),time:1}),false);near(m.consume(settings).pitch,0);m.push({quaternion:q(160.1),time:11});near(m.consume(settings).pitch,.1*rad);});
test('assist softly approaches a visible torso and never exceeds five degrees per second',()=>{const a=new AimAssist(),args=base(),d=a.step(args);assert.ok(d.yaw>0);assert.ok(Math.hypot(d.yaw,d.pitch)<=5*rad*args.dt);assert.equal(a.targetId,'e');assert.equal(args.players[0].x,enemy().x);});
test('assist rejects teammate, dead player, occlusion, flash, stale state and nonmobile input',()=>{for(const override of [{players:[{...enemy(),team:'CT'}]},{players:[{...enemy(),alive:false}]},{players:[{...enemy(),spawnProtectionRemaining:1}]},{visible:()=>false},{blind:true},{snapshotAge:251},{snapshotAge:NaN},{self:{alive:false}},{active:false},{intent:false},{level:'off'},{weapon:getWeapon('knife')}]){const a=new AimAssist();a.step(base());assert.deepEqual(a.step({...base(),...override}),{yaw:0,pitch:0});assert.equal(a.targetId,null);}});
test('target hysteresis survives crossing enemies; deliberate reverse drag releases immediately',()=>{const a=new AimAssist();a.step(base());a.step({...base(),players:[enemy('other',.5),enemy('e',3)]});assert.equal(a.targetId,'e');assert.deepEqual(a.step({...base(),manual:{yaw:-.001,pitch:0}}),{yaw:0,pitch:0});assert.equal(a.targetId,null);assert.deepEqual(a.step({...base(),now:1100}),{yaw:0,pitch:0});assert.ok(a.step({...base(),now:1300}).yaw>0);});
test('out of acquisition cone does not acquire; leaving release cone cancels',()=>{const a=new AimAssist();a.step({...base(),players:[enemy('e',2.7)]});assert.equal(a.targetId,null);a.step(base());a.step({...base(),players:[enemy('e',3.6)]});assert.equal(a.targetId,null);});
test('snipers require scope, halve strength and narrow the cone at both magnifications',()=>{const a=new AimAssist();assert.equal(a.step({...base(),weapon:getWeapon('awp')}).yaw,0);for(const fov of [40,10]){assert.equal(a.step({...base(),weapon:getWeapon('awp'),zoom:1,fov}).yaw,0);const args={...base(),players:[enemy('e',.1)],zoom:1,fov};const rifle=new AimAssist().step(args),sniper=new AimAssist().step({...args,weapon:getWeapon('awp')});assert.ok(sniper.yaw>0&&sniper.yaw<rifle.yaw*.51);}});
test('firing and recoil prevent all vertical assistance without changing horizontal tracking',()=>{const args={...base(),origin:{x:0,y:1,z:0}};assert.ok(new AimAssist().step(args).pitch>0);for(const override of [{firing:true},{recoil:.01}]){const d=new AimAssist().step({...args,...override});assert.equal(d.pitch,0);assert.ok(d.yaw>0);}});
test('smoke segment tests include observer inside smoke and exclude expired/behind-target smoke',()=>{const from={x:0,y:1,z:0},to={x:0,y:1,z:-20};assert.ok(smokeOccludes(from,to,[{x:0,y:1,z:-10,radius:2}]));assert.ok(smokeOccludes(from,to,[{...from,radius:2}]));assert.ok(!smokeOccludes(from,to,[{x:0,y:1,z:-30,radius:2}]));assert.ok(!smokeOccludes(from,to,[{x:0,y:1,z:-10,radius:2,remaining:0}]));});
test('assisted camera direction and zero-spread shot direction are identical',()=>{const args=base(),d=new AimAssist().step(args),shot=sampleShotDirection(args.yaw+d.yaw,args.pitch+d.pitch,{spread:0,inaccuracy:0});near(Math.atan2(-shot.x,-shot.z),args.yaw+d.yaw);near(Math.asin(shot.y),args.pitch+d.pitch);});
test('assistance converges at the same speed at different frame caps',()=>{const results=[];for(const fps of [30,60,90,120]){const a=new AimAssist();let yaw=0;for(let i=0;i<fps;i++)yaw+=a.step({...base(),yaw,dt:1/fps}).yaw;results.push(yaw);}for(const value of results)near(value,results[0],.00001);});
test('a takeover/disconnect reset cannot retain a previous target',()=>{const a=new AimAssist();a.step(base());a.reset();assert.equal(a.targetId,null);assert.equal(a.step({...base(),self:{id:'e',alive:true,team:'T'}}).yaw,0);});
