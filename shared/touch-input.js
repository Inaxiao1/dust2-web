const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
// Embedded Android / Harmony / BiliApp WebViews and iPadOS desktop-UA Safari can report
// `(pointer: coarse)` as false before the first touch.
const MOBILE_TOUCH_UA=/\b(?:DustIIAndroid|BiliHarmony|HarmonyOS|OpenHarmony|Android|iPhone|iPad|iPod|Mobile)\b/i;
const DESKTOP_OS_UA=/(?:Windows NT|X11;\s*Linux)/i;
export function touchModeEnabled(mode,coarse,userAgent='',maxTouchPoints=0,opts=null){
 if(mode==='on')return true;
 if(mode!=='auto')return false;
 if(opts?.mouseObserved)return false;
 if(opts?.touchObserved)return true;
 const ua=String(userAgent||'');
 const finePointer=Boolean(opts?.finePointer);
 if(MOBILE_TOUCH_UA.test(ua))return true;
 if(/\bBiliApp\b/i.test(ua)&&!/Windows NT/i.test(ua)&&(!/Macintosh/i.test(ua)||Number(maxTouchPoints)>0))return true;
 // Desktop Windows/Linux 2-in-1s and touch laptops can report `(pointer: coarse)` even with a mouse attached.
 if(coarse){
  if(DESKTOP_OS_UA.test(ua)&&finePointer)return false;
  return true;
 }
 // iPadOS desktop-UA Safari reports Macintosh + maxTouchPoints > 0 without a fine pointer.
 if(Number(maxTouchPoints)>0&&/Macintosh/i.test(ua)){
  if(finePointer)return false;
  return true;
 }
 return false;
}
// `{ unadjustedMovement: true }` provides OS raw mouse input on top-level Windows Chrome/Edge,
// while embedded iframes (e.g. Bilibili Toy), macOS, Linux, Firefox, Safari, Electron, mobile,
// and Chinese WebView wrappers can reject or stall on `{ unadjustedMovement: true }` and consume
// transient user activation before fallback runs; PointerLockLookFilter handles warp spikes in
// standard lock mode inside iframes.
export function shouldTryUnadjustedPointerLock(userAgent='',opts=null){
 if(opts?.allowUnadjusted===false||opts?.inIframe)return false;
 const ua=String(userAgent||'');
 return /Windows/i.test(ua)&&/(?:Chrome|Chromium|Edg)\//i.test(ua)&&!/Firefox|Electron|BiliApp|Android|Mobile|iPhone|iPad|iPod|QQBrowser|MicroMessenger|Quark|UCBrowser|360SE|Sogou|LBBROWSER|HuaweiBrowser/i.test(ua);
}
// `pointerrawupdate` bypasses rAF event coalescing on secure-context desktop Chromium,
// delivering sub-frame mouse deltas before mid-frame `mousedown` flick shots.
// Excluded on macOS (HiDPI scaling & uneven OS coalescing quirks), Firefox, Safari, and mobile WebViews.
export function shouldTryPointerRawUpdate(userAgent='',opts=null){
 if(opts?.enabled===false||opts?.secureContext===false||opts?.supported===false)return false;
 const ua=String(userAgent||'');
 return /(?:Windows|X11;\s*Linux)/i.test(ua)&&/(?:Chrome|Chromium|Edg)\//i.test(ua)&&!/Firefox|Electron|BiliApp|Android|Mobile|iPhone|iPad|iPod|QQBrowser|MicroMessenger|Quark|UCBrowser|360SE|Sogou|LBBROWSER|HuaweiBrowser/i.test(ua);
}
export function joystickVector(dx,dy,radius=52,deadzone=.12){
 const length=Math.hypot(dx,dy),strength=clamp((length/radius-deadzone)/(1-deadzone),0,1);
 return length?{right:dx/length*strength,forward:-dy/length*strength}:{right:0,forward:0};
}
export function touchLookDelta(dx,dy,shortSide,sensitivity=1,fov=90,zoomSensitivity=1){
 const scale=Math.PI*.8/Math.max(240,shortSide)*sensitivity*Math.max(.06,Math.min(1,fov/90))*(fov<90?zoomSensitivity:1);
 return {yaw:-dx*scale,pitch:-dy*scale};
}
export function touchActionKind(action,weapon){return action==='fire'||action==='altFire'&&weapon==='revolver'?'fire':'button';}
/** Pointer identity, not one global touch: movement, aim and fire can coexist. */
export class TouchInput {
 constructor({onAction=()=>{},onLook=()=>{},onCancel=()=>{}}={}){Object.assign(this,{onAction,onLook,onCancel});this.pointers=new Map();this.axes={forward:0,right:0};}
 begin(id,kind,x,y,{actions=[],radius=52,center=null}={}){
  if(this.pointers.has(id)||kind==='move'&&[...this.pointers.values()].some(p=>p.kind==='move'))return false;
  this.pointers.set(id,{kind,x,y,startX:center?.x??x,startY:center?.y??y,radius,actions});
  for(const action of actions)this.onAction(action,true,id);
  if(kind==='move')this.move(id,x,y);
  return true;
 }
 move(id,x,y){const p=this.pointers.get(id);if(!p)return;
  if(p.kind==='move')this.axes=joystickVector(x-p.startX,y-p.startY,p.radius);
  if(p.kind==='look'||p.kind==='fire')this.onLook(x-p.x,y-p.y);
  p.x=x;p.y=y;
 }
 end(id,cancelled=false){const p=this.pointers.get(id);if(!p)return;
  if(cancelled){this.clear();return;}
  this.pointers.delete(id);if(p.kind==='move')this.axes={forward:0,right:0};
  for(const action of p.actions)this.onAction(action,false,id);
 }
 clear(){const had=this.pointers.size;this.pointers.clear();this.axes={forward:0,right:0};if(had)this.onCancel();}
}
export function normalizeTouch(value={}){
 return {mode:['on','off'].includes(value.mode)?value.mode:'auto',sensitivity:clamp(Number(value.sensitivity)||1,.4,2.5),zoomSensitivity:clamp(Number(value.zoomSensitivity)||1,.2,2.5),size:clamp(Number(value.size)||1,.85,1.15)};
}
