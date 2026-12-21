// Prototype. Coordinates in metres, angle measured from +X toward +Z.
export function makePanel({x,z,y,width,height,angle=0,swing=Math.PI/2,thickness=.08,duration=.65}){
  if(![x,z,y,width,height,angle,swing,thickness,duration].every(Number.isFinite)
    ||Math.min(width,height,thickness,duration)<=0||!swing||Math.abs(swing)>Math.PI)
    throw new RangeError('Invalid hinged panel');
  return {x,y,z,width,height,angle,swing,thickness,duration,travel:0,target:0,blocked:false};
}
export function panelDistance(panel,point,travel=panel.travel){
  const a=panel.angle+travel*panel.swing,c=Math.cos(a),s=Math.sin(a);
  const dx=point.x-panel.x,dz=point.z-panel.z;
  const along=dx*c+dz*s;
  return Math.hypot(Math.max(0,-along,along-panel.width),
    Math.max(0,Math.abs(dz*c-dx*s)-panel.thickness/2));
}
export function togglePanel(panel,actor){
  if(!(actor.alive&&actor.y<panel.y+panel.height&&actor.y+actor.height>panel.y
    &&panelDistance(panel,actor)<=1.6))return false;
  panel.target=1-panel.target;
  panel.blocked=false;
  return true;
}
export function advancePanel(panel,seconds,actors){
  if(!(seconds>0)||panel.travel===panel.target)return;
  const delta=Math.sign(panel.target-panel.travel)*Math.min(seconds/panel.duration,Math.abs(panel.target-panel.travel));
  // Bound corner travel between samples. Midpoint inflation covers the swept arc.
  const arc=Math.hypot(panel.width,panel.thickness/2)*Math.abs(delta*panel.swing);
  const steps=Math.ceil(arc/.015)||1;
  const start=panel.travel;
  for(let i=1;i<=steps;i++){
    const prev=start+delta*(i-1)/steps;
    const mid=start+delta*(i-.5)/steps;
    const next=start+delta*i/steps;
    panel.blocked=actors.some(a=>a.alive&&a.y<panel.y+panel.height&&a.y+a.height>panel.y
      &&panelDistance(panel,a,next)<=panelDistance(panel,a,prev)+1e-6
      &&panelDistance(panel,a,mid)<=a.radius+arc/(2*steps));
    if(panel.blocked)return;
    panel.travel=next;
  }
  if(Math.abs(panel.travel-panel.target)<1e-9)panel.travel=panel.target;
}
