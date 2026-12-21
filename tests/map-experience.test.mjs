import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makePanel,togglePanel,advancePanel,panelDistance} from '../shared/hinged-panel.js';
import {MatchAudio} from '../client/match-audio.js';
import {objectiveSound,countdownCue} from '../client/objective-sound.js';

const ear={x:0,y:1,z:0},right={x:5,y:1,z:0};
test('objective panning follows camera rotation with a stable centre',()=>{
  assert.equal(objectiveSound(right,ear,0,1).pan,.8);
  assert.equal(objectiveSound(right,ear,Math.PI,1).pan,-.8);
  assert.equal(objectiveSound(ear,ear,0,1).pan,0);
  assert.ok(objectiveSound(right,ear,0,1).level<1);
});
test('countdown speed, warning threshold and end',()=>{
  assert.equal(countdownCue(11).bank,'bombBeep');
  assert.equal(countdownCue(10).bank,'bombBeepFast');
  assert.ok(countdownCue(2).rate>countdownCue(9).rate);
  assert.equal(countdownCue(.1).interval,130);
  assert.equal(countdownCue(0),null);
});
test('aborted plant silences channel and no delayed beep burst',()=>{
  const plays=[],stops=[];
  const sound=new MatchAudio({play:(...a)=>plays.push(a),cancelChannel:c=>stops.push(c)});
  sound.play=()=>{};
  const snap={round:{phase:'live'},bomb:{actorId:1,action:'plant',progress:.1}};
  sound.event({...right,type:'bomb_action',playerId:1,action:'plant'},ear,snap);
  sound.update(snap,ear,0);
  assert.equal(plays[1][1].pan,.8);
  snap.bomb={};sound.update(snap,ear,1);
  assert.equal(stops.length,2);
  snap.bomb={...right,state:'planted',remaining:9,plantedAt:4};
  for(const t of [10,11,8000,8001])sound.update(snap,ear,t);
  assert.equal(plays.filter(([name])=>name==='bombBeepFast').length,2);
});
const door=()=>makePanel({x:0,y:0,z:0,width:1.3,height:2.3});
const player={x:.8,y:0,z:.8,height:1.8,radius:.25,alive:true};
test('blocked swing stops before player even on a long tick, resumes after clearance',()=>{
  const d=door();
  assert.ok(togglePanel(d,player));
  advancePanel(d,1,[player]);
  assert.ok(d.blocked&&d.travel>0&&d.travel<.5&&panelDistance(d,player)>=player.radius);
  advancePanel(d,1,[]);
  assert.equal(d.travel,1);
  togglePanel(d,player);advancePanel(d,1,[player]);assert.ok(d.blocked&&d.travel>.5);
});
test('range, floors, reverse mid-swing and reset',()=>{
  const d=door();
  for(const change of [{x:10},{y:3},{alive:false}])assert.equal(togglePanel(d,{...player,...change}),false);
  togglePanel(d,player);advancePanel(d,.3,[{...player,y:3}]);assert.ok(d.travel>0);
  togglePanel(d,player);advancePanel(d,.5,[]);assert.equal(d.travel,0);
});
test('CT keeps hearing masked enemy bomb_action plant until a visible action ends',()=>{
  const plays=[],stops=[];
  const sound=new MatchAudio({play:(...a)=>plays.push(a),cancelChannel:c=>stops.push(c)});
  sound.play=()=>{};
  const snap={round:{phase:'live'},bomb:{action:null,progress:0}};
  sound.event({...right,type:'bomb_action',playerId:2,action:'plant'},ear,snap);
  const stopsAfterStart=stops.length;
  sound.update(snap,ear,10);
  assert.equal(stops.length,stopsAfterStart);
  assert.equal(sound.actionPosition?.actorId,2);
  // Once snapshot reveals b.action and later clears it, cancel objective-action.
  snap.bomb={actorId:2,action:'plant',progress:.2};
  sound.update(snap,ear,20);
  snap.bomb={action:null,progress:0};
  sound.update(snap,ear,30);
  assert.ok(stops.length>stopsAfterStart);
  assert.equal(sound.actionPosition,null);
});
test('door allows swinging away from a touching actor while still blocking swinging toward them',()=>{
  const d=door();
  d.travel=.45;
  d.target=.45;
  const dist=panelDistance(d,player);
  assert.ok(dist>0);
  // Place actor right against the door surface on the closing side (+Z of rotated leaf)
  const a=d.angle+d.travel*d.swing;
  const nx=-Math.sin(a),nz=Math.cos(a);
  const midX=d.x+Math.cos(a)*d.width*.7,midZ=d.z+Math.sin(a)*d.width*.7;
  const hugger={x:midX-nx*(d.thickness/2+.1),y:0,z:midZ-nz*(d.thickness/2+.1),height:1.8,radius:.25,alive:true};
  // Opening (travel -> 1) moves door away from hugger and must NOT block.
  d.target=1;
  advancePanel(d,.2,[hugger]);
  assert.equal(d.blocked,false);
  assert.ok(d.travel>.45);
  // Closing (travel -> 0) moves door toward hugger and MUST block.
  d.target=0;
  advancePanel(d,.5,[hugger]);
  assert.equal(d.blocked,true);
});
