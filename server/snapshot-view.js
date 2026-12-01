// Private team purchase calls never cross the opponent's WebSocket connection.
// Prepare at most two views per broadcast, rather than serializing per player.
// Optional `maskEnemy` + `visibleEnemyIds` (injected by the authoritative online
// server) strips coordinates/health/weapon from occluded living enemies without
// importing server-only anti-cheat modules into the offline client bundle.
export function snapshotForSide(snapshot,side,{visibleEnemyIds=null,maskEnemy=null}={}){
  const {radarBySide,ctSpottedBomb,...common}=snapshot;
  const maskCarriedBomb=side==='CT'&&common.bomb?.state==='carried'&&visibleEnemyIds&&maskEnemy;
  const bomb=maskCarriedBomb
    ? {...common.bomb,carrierId:null,x:0,y:-9999,z:0,site:null,action:null,actorId:null,progress:0}
    : common.bomb;
  const rawEvents=snapshot.events||[];
  let listeners=null;
  const withinAudible=(origin,maxRange)=>{
    if(!origin)return false;
    if(listeners===null){
      listeners=[];
      for(const p of snapshot.players||[]){
        if(p.team===side&&p.alive)listeners.push(p);
      }
      if(!listeners.length&&common.mode==='defuse'&&common.bomb?.state==='planted'&&Number.isFinite(common.bomb.x)){
        listeners.push(common.bomb);
      }
    }
    const maxSq=maxRange*maxRange;
    for(let i=0;i<listeners.length;i++){
      const l=listeners[i];
      const dx=origin.x-l.x,dy=(origin.y??l.y)-l.y,dz=origin.z-l.z;
      if(dx*dx+dy*dy+dz*dz<=maxSq)return true;
    }
    return false;
  };
  const events=[];
  for(let i=0;i<rawEvents.length;i++){
    const e=rawEvents[i];
    if(e.audienceTeam&&e.audienceTeam!==side)continue;
    if(e.type==='footstep'){
      const range=e.kind==='landing'?28:24;
      if(e.team!==side){
        if(!withinAudible(e.origin,range))continue;
        events.push(visibleEnemyIds?{...e,occluded:!visibleEnemyIds.has(e.playerId)}:e);
      }else{
        if(!withinAudible(e.origin,28))continue;
        events.push(e);
      }
      continue;
    }
    events.push(e);
  }
  return {...common,bomb,bombSpotted:side==='CT'&&ctSpottedBomb===true,radarContacts:radarBySide?.[side]||[],events,weaponRequests:(snapshot.weaponRequests||[]).filter(r=>r.team===side),players:snapshot.players.map(player=>{
    if(player.team===side)return player;
    if(visibleEnemyIds&&maskEnemy&&player.alive&&!visibleEnemyIds.has(player.id)){
      return maskEnemy(player);
    }
    const {botBuy,lossIncome,weaponLoadout,plantSite,...publicPlayer}=player;return publicPlayer;
  })};
}

// Authoritative prediction fields (movementState, movementAck, shotAck, shotRejected)
// are only reconciled by the owning player (or the player possessing a bot).
// Omitting them for unrelated peers cuts multi-human delta WS bytes by 50-75%
// and keeps frames smaller (lower latency, no loss of responsiveness).
export function snapshotForPlayer(sideSnap,playerId){
  let needsTrim=false;
  for(let i=0;i<sideSnap.players.length;i++){
    const p=sideSnap.players[i];
    if(p.id!==playerId&&p.controllerId!==playerId&&(p.movementState!==undefined||p.movementAck!==undefined||p.shotAck!==undefined||p.shotRejected!==undefined)){
      needsTrim=true;break;
    }
  }
  if(!needsTrim)return sideSnap;
  return {
    ...sideSnap,
    players:sideSnap.players.map(p=>{
      if(p.id===playerId||p.controllerId===playerId)return p;
      if(p.movementState===undefined&&p.movementAck===undefined&&p.shotAck===undefined&&p.shotRejected===undefined)return p;
      const {movementState,movementAck,shotAck,shotRejected,...publicPeer}=p;
      return publicPeer;
    }),
  };
}
