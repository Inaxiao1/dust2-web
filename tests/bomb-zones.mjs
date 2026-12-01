import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,PlaneGeometry,Raycaster,Vector3} from 'three';
import {createBombSiteHighlights} from '../client/bomb-site-highlights.js';
import {BOMB_ZONES} from '../shared/bomb-zones-data.js';
import {bombSiteAt,legacyBombSiteAt,plantedBombPosition} from '../shared/bomb-zones.js';
import {initPhysics} from '../shared/physics.js';
import {MAP} from '../shared/map-data.js';
import {snapshotForSide} from '../server/snapshot-view.js';

const map=id=>({id,sourceSha256:BOMB_ZONES[id].source,private:true});
test('nine original maps preserve all 18 named triggers and each convex component',()=>{
  const maps=Object.values(BOMB_ZONES);assert.equal(maps.length,9);
  const sites=maps.flatMap(m=>Object.values(m.sites));assert.equal(sites.length,18);
  assert.equal(sites.reduce((n,s)=>n+s.hulls.length,0),30);
  assert.equal(BOMB_ZONES.de_nuke.sites.B.hulls.length,6);
  assert.equal(BOMB_ZONES.de_dust2.sites.A.hulls.length,2);
});

test('actual Dust II A and Anubis A corners outside the brushes cannot plant',()=>{
  assert.equal(bombSiteAt(map('de_dust2'),{x:25,y:3.66,z:-66.44,crouch:true}),null);
  assert.equal(bombSiteAt(map('de_anubis'),{x:24.3,y:-4.61,z:-55.5}),null);
  assert.equal(bombSiteAt(MAP,MAP.sites.A),'A');
  assert.equal(bombSiteAt(MAP,{x:25,y:3.66,z:-66.44}),null);
  assert.equal(legacyBombSiteAt(MAP,{x:25,y:3.66,z:-66.44}),'A');
});

test('Nuke checks the level and contour within overlapping XZ ranges',()=>{
  const m=map('de_nuke');
  assert.equal(bombSiteAt(m,{x:18,y:-10.5,z:21}),'A');
  assert.equal(bombSiteAt(m,{x:18,y:-19.5,z:21}),'B');
  assert.equal(bombSiteAt(m,{x:18,y:-15,z:21}),null);
  assert.equal(bombSiteAt(m,{x:8.33,y:-19,z:28.08}),null);
});

test('floor highlights are clipped to the plant brushes and remain on the correct levels',()=>{
  const floor=(x,y,z)=>new PlaneGeometry(12,12).rotateX(-Math.PI/2).translate(x,y,z).toNonIndexed();
  const highlights=(mapId,floors)=>{
    const root=new Group();
    root.add(...floors.map(geometry=>new Mesh(geometry)));
    const positions=new Float32Array(floors.flatMap(geometry=>[...geometry.attributes.position.array]));
    initPhysics(positions,null,{mapPatches:false});
    return createBombSiteHighlights(map(mapId),root);
  };
  const hits=(group,site,x,y,z)=>{
    const highlight=group.getObjectByName(`${site} bombsite floor highlight`);
    const ray=new Raycaster(new Vector3(x,y+.2,z),new Vector3(0,-1,0),0,.25);
    return ray.intersectObject(new Mesh(highlight.geometry,highlight.material)).length>0;
  };
  const dust=highlights('de_dust2',[floor(28,3.66,-63)]);
  assert.ok(hits(dust,'A',29,3.66,-63));
  assert.equal(hits(dust,'A',25,3.66,-66.44),false);

  const nuke=highlights('de_nuke',[-10.5,-15,-19.5].map(y=>floor(18,y,22)));
  assert.ok(hits(nuke,'A',18,-10.5,22));
  assert.ok(hits(nuke,'B',18,-19.5,22));
  assert.equal(hits(nuke,'B',18,-10.5,22),false);
  assert.equal(hits(nuke,'A',18,-15,22),false);
  assert.equal(hits(nuke,'B',18,-15,22),false);
});

test('a different source revision uses its own supplied metadata',()=>{
  const p={x:88,y:0,z:22},m={...map('de_dust2'),sourceSha256:'another',sites:{B:{...p,radius:1}}};
  assert.equal(bombSiteAt(m,p),'B');
});

test('planted C4 follows its supporting surface and cannot fall through to a lower storey',()=>{
  const p={x:1,y:20,z:2};
  assert.deepEqual(plantedBombPosition(p,()=>19.974),{x:1,y:19.974,z:2});
  const atEdge=plantedBombPosition(p,(x,z,fromY,maxDepth)=>{
    assert.ok(fromY>20&&fromY-maxDepth>19.7);
    return x<.9?20:null;
  });
  assert.ok(atEdge.x<1&&Math.abs(atEdge.x-1)<.30);
  assert.equal(atEdge.y,20);
  assert.deepEqual(plantedBombPosition(p,()=>null),p);
});

test('only the carrying team receives the authoritative plant hint',()=>{
  const snap={players:[{id:'carrier',team:'T',plantSite:'A'}],events:[]};
  assert.equal(snapshotForSide(snap,'T').players[0].plantSite,'A');
  assert.equal('plantSite' in snapshotForSide(snap,'CT').players[0],false);
});
