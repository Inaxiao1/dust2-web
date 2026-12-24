import * as T from 'three';

// One convex shell. Sample from object space so the cells follow the carrier;
// use view-space normals for a thin rim regardless of camera direction.
const shell = new T.SphereGeometry(1, 40, 24);
const vertexShader = `
  varying vec3 local, eye, surface;
  void main(){
    local=position;
    vec4 v=modelViewMatrix*vec4(position,1.);
    eye=-v.xyz;
    surface=normalMatrix*normal;
    gl_Position=projectionMatrix*v;
  }`;
const fragmentShader = `
  uniform float seconds, shieldOn;
  varying vec3 local, eye, surface;
  float hex(vec2 p){
    vec2 span=vec2(1.73205,1.);
    vec2 a=mod(p,span)-span*.5;
    vec2 b=mod(p+span*.5,span)-span*.5;
    vec2 h=abs(dot(a,a)<dot(b,b)?a:b);
    return .5-max(dot(h,vec2(.866025,.5)),h.y);
  }
  void main(){
    float rim=1.-clamp(dot(normalize(surface),normalize(eye)),0.,1.);
    float y=local.y;
    float scan=abs(fract(y*.46-seconds*.4)-.5);
    float pulse=1.-smoothstep(.0,.11,scan);
    float az=atan(local.z,local.x);
    float d=hex(vec2(az*3.8593,y*6.8));
    float cell=1.-smoothstep(.012,.039+min(fwidth(d)*.6,.052),d);
    float belt=1.-smoothstep(.005,.024,abs(abs(y)-.63));
    float dash=smoothstep(.04,.17,fract(az*1.90986+seconds*sign(y)*.27));
    float edge=pow(rim,2.55);
    float grid=cell*(.22*rim+.14*pulse+.017)*shieldOn;
    float line=belt*dash*.61*shieldOn;
    vec3 base=mix(vec3(.26,.68,1.),vec3(.04,.73,1.),shieldOn);
    vec3 color=mix(base,vec3(.83,1.,1.),edge);
    color=mix(color,vec3(1.,.73,.24),line*1.57);
    float intensity=.017+edge*.94+grid+line+.072*pulse*shieldOn;
    gl_FragColor=vec4(color,min(1.,intensity));
  }`;

export function createShield() {
  const mat = new T.ShaderMaterial({
    uniforms: { seconds: { value: 0 }, shieldOn: { value: 0 } },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  const mesh = new T.Mesh(shell, mat);
  mesh.visible = false;
  mesh.position.y = 0.94;
  mesh.scale.set(0.98, 1.17, 0.94);
  return mesh;
}
