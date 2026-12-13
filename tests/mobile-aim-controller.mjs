import test from 'node:test';
import assert from 'node:assert/strict';
import {TouchInput} from '../shared/touch-input.js';
import {getWeapon} from '../shared/weapons.js';
import {MOTION_KEY} from '../shared/motion-input.js';
import {createPreferenceStore} from '../client/persistence.js';

test('browser permission, touch/gyro coexistence, focus and mouse arbitration',async t=>{
 const keys=['window','document','screen','navigator','location','DeviceMotionEvent','DeviceOrientationEvent'];
 const before=keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
 const win=new EventTarget(),doc=new EventTarget(),orientation=new EventTarget();orientation.angle=90;doc.hidden=false;
 let permission='granted';class SensorEvent extends Event{static requestPermission(){return Promise.resolve(permission);}}
 for(const [key,value]of Object.entries({window:win,document:doc,screen:{orientation},navigator:{userAgent:'Browser QA'},location:{origin:'http://127.0.0.1'},DeviceMotionEvent:SensorEvent,DeviceOrientationEvent:SensorEvent}))Object.defineProperty(globalThis,key,{configurable:true,value,writable:true});
 t.after(()=>{for(const[key,descriptor]of before)descriptor?Object.defineProperty(globalThis,key,descriptor):delete globalThis[key];});
 const {MobileAim}=await import('../client/mobile-aim.js');
 const saved=new Map();
 const storage=createPreferenceStore({getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)});
 const aim=new MobileAim({storage,raycast:()=>null});
 const pointer=type=>{const e=new Event('pointerdown');Object.defineProperty(e,'pointerType',{value:type});doc.dispatchEvent(e);};
 const args=()=>({now:performance.now(),dt:1/60,enabled:true,touch:true,self:{id:'me',team:'CT',alive:true},players:[],weapon:getWeapon('ak47'),zoom:0,fov:90,yaw:0,pitch:0,origin:{x:0,y:1.62,z:0},smokes:[],blind:false,snapshotAge:0,firing:false,recoil:0});
 await t.test('fresh preferences never authorize or start sensors by default',async()=>{
  await aim.authorize();
  pointer('touch');
  assert.equal(aim.update(args()).yaw,0);
  assert.equal(aim.authorized,false);
  assert.equal(aim.active,false);
  assert.equal(aim.diagnostics().status,'陀螺仪已关闭');
  aim.configure({mode:'always'});
 });
 await t.test('denial preserves touch operation and reports the cause',async()=>{permission='denied';await aim.authorize();assert.equal(aim.authorized,false);pointer('touch');aim.manualLook({yaw:.1,pitch:0});const result=aim.update({...args(),yaw:.1});assert.equal(result.yaw,.1);assert.match(aim.status,/授权/);});
 await t.test('gyro adds to a look gesture without releasing other fingers',async()=>{
  permission='granted';await aim.authorize();pointer('touch');aim.update(args());
  const actions=[],touch=new TouchInput({onAction:(a,p)=>actions.push([a,p]),onLook:()=>aim.manualLook({yaw:.01,pitch:0})});
  touch.begin(1,'move',0,0);touch.move(1,0,-52);touch.begin(2,'look',100,100);touch.begin(3,'fire',200,100,{actions:['fire']});touch.move(2,110,100);
  aim.sample({rate:{x:1,y:0,z:0},time:0,rotation:90});aim.sample({rate:{x:1,y:0,z:0},time:10,rotation:90});
  const result=aim.update({...args(),yaw:.1});assert.ok(Math.abs(result.yaw-.09)<1e-8);assert.equal(touch.axes.forward,1);assert.equal(touch.pointers.size,3);assert.deepEqual(actions,[['fire',true]]);
 });
 await t.test('mouse wins immediately and a fresh touch can resume sensors',()=>{pointer('mouse');aim.update(args());assert.equal(aim.active,false);pointer('touch');aim.update(args());assert.equal(aim.active,true);});
 await t.test('focus loss, death, menu and hidden documents stop sensors',()=>{
  win.dispatchEvent(new Event('blur'));assert.equal(aim.active,false);
  aim.update(args());aim.update({...args(),enabled:false});assert.equal(aim.active,false);
  aim.update(args());doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(aim.active,false);doc.hidden=false;
 });
 await t.test('calibration and orientation changes discard queued rotation',()=>{
  aim.update(args());aim.sample({rate:{x:1,y:0,z:0},time:100,rotation:90});aim.sample({rate:{x:1,y:0,z:0},time:110,rotation:90});aim.calibrate();assert.equal(aim.update(args()).yaw,0);
  orientation.angle=270;orientation.dispatchEvent(new Event('change'));assert.equal(aim.update(args()).yaw,0);
 });
 await t.test('scope-only mode gates sampling and settings survive export storage',()=>{aim.configure({mode:'scope',assist:'low',horizontal:2});aim.update(args());assert.equal(aim.active,false);aim.update({...args(),zoom:1,fov:40});assert.equal(aim.active,true);assert.equal(JSON.parse(saved.get(MOTION_KEY)).horizontal,2);aim.clear();});
 await t.test('turning off drops queued and late motion, persists after reload, and applies restored settings live',()=>{
  const queueRotation=()=>{
   aim.sample({rate:{x:1,y:0,z:0},time:100,rotation:90});
   aim.sample({rate:{x:1,y:0,z:0},time:110,rotation:90});
  };
  aim.configure({mode:'always'});
  aim.update(args());
  queueRotation();
  assert.notEqual(aim.update(args()).yaw,0);
  aim.clear();
  aim.update(args());
  queueRotation();
  aim.configure({mode:'off'});
  assert.equal(aim.active,false);
  queueRotation();
  assert.equal(aim.update(args()).yaw,0);
  assert.equal(aim.diagnostics().status,'陀螺仪已关闭');
  const reopened=new MobileAim({storage,raycast:()=>null});
  assert.equal(reopened.settings.mode,'off');
  aim.configure({mode:'always'});
  aim.update(args());
  assert.equal(aim.active,true);
  queueRotation();
  storage.setItem(MOTION_KEY,JSON.stringify({mode:'off'}));
  assert.equal(aim.active,false);
  assert.equal(aim.update(args()).yaw,0);
 });
 await t.test('Android stops without recalibrating, even if a permission reply arrives after disabling',async()=>{
  const requests=[];
  let pendingCapabilities;
  const host={postMessage(raw){
   const request=JSON.parse(raw);
   requests.push(request.type);
   const reply=()=>host.onmessage({data:{...request,available:true}});
   if(pendingCapabilities&&request.type==='motionCapabilities')pendingCapabilities.push(reply);
   else reply();
  }};
  win.DustIIHost=host;
  globalThis.navigator.userAgent='DustIIAndroid/1.2.0';
  try{
   const nativeStorage={readJSON:()=>({mode:'always'}),setItem:()=>{}};
   const nativeAim=new MobileAim({storage:nativeStorage,raycast:()=>null});
   await nativeAim.authorize();
   nativeAim.update(args());
   assert.equal(nativeAim.active,true);
   pendingCapabilities=[];
   const pending=nativeAim.authorize();
   nativeAim.configure({mode:'off'});
   pendingCapabilities[0]();
   await pending;
   assert.deepEqual(requests,['motionCapabilities','motionCapabilities','startMotion','motionCapabilities','stopMotion']);
   assert.equal(nativeAim.diagnostics().status,'陀螺仪已关闭');
   assert.equal(nativeAim.active,false);
  }finally{
   globalThis.navigator.userAgent='Browser QA';
   delete win.DustIIHost;
  }
 });
 await t.test('authorize({once:true}) only prompts iOS permission once while explicit authorize() still works',async()=>{
  let promptCalls=0;
  class CountingSensor extends Event{static requestPermission(){promptCalls++;return Promise.resolve('denied');}}
  globalThis.DeviceMotionEvent=CountingSensor;globalThis.DeviceOrientationEvent=CountingSensor;
  const fresh=new MobileAim({storage:{readJSON:()=>({mode:'always'}),setItem:()=>{}},raycast:()=>null});
  await fresh.authorize({once:true});assert.equal(promptCalls,2);
  await fresh.authorize({once:true});assert.equal(promptCalls,2);
  await fresh.authorize();assert.equal(promptCalls,4);
 });
});
