const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
// Embedded Android / Harmony / BiliApp WebViews and iPadOS desktop-UA Safari can report
// `(pointer: coarse)` as false before the first touch.
const MOBILE_TOUCH_UA=/\b(?:DustIIAndroid|BiliHarmony|HarmonyOS|OpenHarmony|Android|iPhone|iPad|iPod|Mobile)\b/i;
export function touchModeEnabled(mode,coarse,userAgent='',maxTouchPoints=0){
 if(mode==='on')return true;
 if(mode!=='auto')return false;
 if(coarse)return true;
 const ua=String(userAgent||'');
 if(MOBILE_TOUCH_UA.test(ua))return true;
 if(/\bBiliApp\b/i.test(ua)&&!/Windows NT/i.test(ua)&&(!/Macintosh/i.test(ua)||Number(maxTouchPoints)>0))return true;
 if(Number(maxTouchPoints)>0&&/Macintosh/i.test(ua))return true;
 return false;
}
// `{ unadjustedMovement: true }` rejects with NotSupportedError on macOS, Linux, Firefox, Safari,
// and some desktop Electron WebViews, which can consume transient user activation before fallback runs.
export function shouldTryUnadjustedPointerLock(userAgent=''){
 const ua=String(userAgent||'');
 return /Windows/i.test(ua)&&/(?:Chrome|Chromium|Edg)\//i.test(ua)&&!/Firefox|Electron|BiliApp|Android|Mobile|iPhone|iPad|iPod/i.test(ua);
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
