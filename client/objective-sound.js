// Same camera convention as remote gunshots (YXZ, forward is -Z).
export function objectiveSound(source, listener, yaw, level) {
  const dx=source?.x-listener?.x,dy=source?.y-listener?.y,dz=source?.z-listener?.z;
  const distance=Math.hypot(dx,dy,dz);
  if(!Number.isFinite(distance))return {level,pan:0,distance:0};
  const horizontal=Math.hypot(dx,dz);
  const right=dx*Math.cos(yaw)-dz*Math.sin(yaw);
  return {level:level/(1+distance*.08),distance,
    pan:Number.isFinite(right) ? .8*right/Math.max(horizontal,1.5):0};
}

export function countdownCue(seconds) {
  if(!Number.isFinite(seconds)||seconds<=0)return null;
  const urgency=Math.max(0,1-seconds/10);
  return {bank:seconds<=10?'bombBeepFast':'bombBeep',
    interval:Math.max(130,Math.min(1050,seconds*25)),rate:1+.14*urgency};
}
