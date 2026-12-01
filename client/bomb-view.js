import {C4_ASSET} from '../shared/c4-asset.js';
import {c4Display} from './c4-display.js';
import * as THREE from 'three';
import {clone} from 'three/addons/utils/SkeletonUtils.js';
import {loadedSkin,requestSkin,retainSkin} from './skin-assets.js';

function groundRing(inner,outer,color,opacity,y){
  const ring=new THREE.Mesh(new THREE.RingGeometry(inner,outer,48),new THREE.MeshBasicMaterial({
    color,opacity,transparent:true,depthWrite:false,toneMapped:false,
  }));
  ring.rotation.x=-Math.PI/2;
  ring.position.y=y;
  ring.raycast=()=>{};
  return ring;
}

export class BombView {
  constructor(scene){
    this.group=new THREE.Group();this.group.visible=false;scene.add(this.group);
    this.dropHighlight=new THREE.Group();
    this.dropHighlight.name='Dropped C4 highlight';
    this.dropHighlight.visible=false;
    const shade=groundRing(.26,.49,0x43280e,.78,.035);
    this.dropRing=groundRing(.31,.44,0xffd14e,.95,.038);
    this.dropHighlight.add(shade,this.dropRing);
    this.group.add(this.dropHighlight);
  }
  update(bomb,now){
    const dropped=bomb?.state==='dropped',planted=bomb?.state==='planted';
    this.group.visible=dropped||planted;
    this.dropHighlight.visible=dropped;
    if(!this.group.visible)return;
    this.group.position.set(bomb.x,bomb.y,bomb.z);
    if(dropped)this.dropRing.material.opacity=.86+.12*Math.cos(now/280);
    if(!this.model){
      requestSkin('c4');const source=loadedSkin('c4');if(!source)return;
      retainSkin('c4');this.model=clone(source.scene);this.group.add(this.model);this.display=c4Display(this.model);
      const centerY=C4_ASSET.sizeMetres[1]/2;
      this.model.position.y+=centerY;
      this.light=new THREE.Mesh(new THREE.SphereGeometry(.006,8,6),new THREE.MeshBasicMaterial({color:0xff3218}));
      this.light.position.set(.035,centerY+.045,.025);this.group.add(this.light);
    }
    this.display?.update(planted?Math.max(0,bomb.remaining||0).toFixed(1).padStart(4,'0'):'');
    this.light.visible=planted&&now%650<160;
  }
  clear(){this.group.visible=false;}
}
