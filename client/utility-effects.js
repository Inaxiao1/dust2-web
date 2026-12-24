import * as THREE from 'three';
import { ProjectileEffects } from './projectile-effects.js';

/** Bounded, shared geometry for server-owned utility effects. */
export class UtilityEffects {
  constructor(scene){
    this.flight=new ProjectileEffects(scene);this.smokes=[];this.fires=[];this.clock=0;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=64;const ctx=canvas.getContext('2d');
    const gradient=ctx.createRadialGradient(32,32,2,32,32,32);gradient.addColorStop(0,'rgba(183,188,178,1)');gradient.addColorStop(.45,'rgba(167,174,162,.96)');gradient.addColorStop(.8,'rgba(157,167,151,.6)');gradient.addColorStop(1,'rgba(145,155,143,0)');ctx.fillStyle=gradient;ctx.fillRect(0,0,64,64);
    this.smokeTexture=new THREE.CanvasTexture(canvas);this.smokeTexture.colorSpace=THREE.SRGBColorSpace;
    this.smokeMaterial=new THREE.MeshBasicMaterial({map:this.smokeTexture,transparent:true,opacity:.94,depthWrite:false,side:THREE.DoubleSide});
    this.smokeMesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),this.smokeMaterial,40*13);this.smokeMesh.count=0;this.smokeMesh.frustumCulled=false;scene.add(this.smokeMesh);
    const flame=document.createElement('canvas');flame.width=64;flame.height=128;const fc=flame.getContext('2d'),pixels=fc.createImageData(64,128);
    // Transparent margins and a tapered alpha silhouette avoid visible particle rectangles.
    for(let y=0;y<128;y++)for(let x=0;x<64;x++){
      const h=1-y/127,width=(.15+.3*(1-h))*Math.sqrt(Math.max(0,Math.sin(Math.PI*h))),center=.5+.055*Math.sin(h*11),edge=Math.abs(x/63-center)/Math.max(.001,width),a=Math.max(0,1-edge*edge)*Math.sin(Math.PI*h)**.45,index=(y*64+x)*4;
      pixels.data[index]=255;pixels.data[index+1]=Math.round(85+155*(1-h));pixels.data[index+2]=Math.round(8+66*(1-h)**3);pixels.data[index+3]=Math.round(225*a);
    }
    fc.putImageData(pixels,0,0);
    this.fireTexture=new THREE.CanvasTexture(flame);this.fireTexture.colorSpace=THREE.SRGBColorSpace;
    this.fireMaterial=new THREE.MeshBasicMaterial({map:this.fireTexture,transparent:true,depthWrite:false,side:THREE.DoubleSide,opacity:.85,blending:THREE.NormalBlending});
    this.fireMesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),this.fireMaterial,12*60*2);this.fireMesh.count=0;this.fireMesh.frustumCulled=false;scene.add(this.fireMesh);
    this.transform=new THREE.Object3D();
    this.flash=document.createElement('div');this.flash.className='utility-screen';this.flash.id='flash-effect';document.body.append(this.flash);
    this.fog=document.createElement('div');this.fog.className='utility-screen smoke-screen';this.fog.id='smoke-effect';document.body.append(this.fog);
    this.flashRemaining=0;this.flashDuration=0;this.flashExposure=0;
  }
  sync(snapshot){
    this.fires=(snapshot.fires||[]).slice(-12).map(f=>({...f}));
    this.smokes=(snapshot.smokes||[]).slice(-40).map(s=>({...s}));
    this.flight.sync(snapshot);
  }
  event(event,myId){
    if(event.type==='flash'){
      const hit=event.affected?.find(p=>p.playerId===myId);if(hit&&hit.duration>0){this.flashDuration=Math.max(this.flashRemaining,hit.duration);this.flashRemaining=this.flashDuration;this.flashExposure=Math.max(this.flashExposure,hit.exposure);}
    }
    this.flight.event(event);
  }
  update(dt,camera,visible=true){
    this.flashRemaining=Math.max(0,this.flashRemaining-dt);if(!this.flashRemaining)this.flashExposure=0;
    this.flash.style.opacity=visible?String(Math.min(1,this.flashExposure*Math.min(1,this.flashRemaining/Math.max(.1,this.flashDuration*.5)))):'0';
    this.clock+=dt;
    this.flight.update(dt);
    let flames=0;for(const fire of this.fires){fire.remaining=Math.max(0,fire.remaining-dt);if(!fire.remaining)continue;
      for(const [i,cell] of fire.cells.slice(0,60).entries())for(let side=0;side<2;side++){
        const fade=Math.min(1,fire.remaining/.5),height=(.55+Math.sin(this.clock*13+i*2.1)*.17)*fade;
        this.transform.position.set(cell.x,cell.y+height*.43,cell.z);this.transform.rotation.set(0,side*Math.PI/2,0);this.transform.scale.set(.95*fade,height*1.6,1);this.transform.updateMatrix();this.fireMesh.setMatrixAt(flames++,this.transform.matrix);
      }
    }
    this.fireMesh.count=flames;this.fireMesh.instanceMatrix.needsUpdate=true;
    let count=0,inside=0;for(const cloud of this.smokes){
      cloud.remaining=Math.max(0,cloud.remaining-dt);if(!cloud.remaining)continue;
      const scale=Math.min(1,cloud.remaining/2),r=cloud.radius*scale,distance=camera.position.distanceTo(cloud);
      inside=Math.max(inside,THREE.MathUtils.clamp((r-distance)/Math.max(.5,r*.3),0,1));
      for(let i=0;i<13;i++){
        const angle=i*2.399963,radial=i===0?0:r*.54,height=Math.sin(i*1.7)*r*.36;
        this.transform.position.set(cloud.x+Math.cos(angle)*radial,cloud.y+height,cloud.z+Math.sin(angle)*radial);this.transform.quaternion.copy(camera.quaternion);this.transform.scale.setScalar(r*(i===0?2:1.3));this.transform.updateMatrix();this.smokeMesh.setMatrixAt(count++,this.transform.matrix);
      }
    }
    this.smokeMesh.count=count;this.smokeMesh.instanceMatrix.needsUpdate=true;this.fog.style.opacity=visible?String(inside):'0';
  }
  resetFlash(){this.flashRemaining=0;this.flashExposure=0;this.flash.style.opacity='0';}
  clear(){
    this.flight.clear();this.smokes=[];this.fires=[];this.fireMesh.count=0;this.smokeMesh.count=0;
    this.flashRemaining=0;this.flashExposure=0;this.flash.style.opacity=this.fog.style.opacity='0';
  }
  dispose(){this.clear();this.fireMesh.removeFromParent();this.fireMesh.dispose();this.fireMesh.geometry.dispose();this.fireMaterial.dispose();this.fireTexture.dispose();this.smokeMesh.removeFromParent();this.smokeMesh.dispose();this.smokeMesh.geometry.dispose();this.smokeMaterial.dispose();this.smokeTexture.dispose();this.flight.dispose();this.flash.remove();this.fog.remove();}
}
