import {Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {mobileDevice} from './device-profile.js';

// Keep only render data in long-lived model caches. The GLTF parser also
// holds the encoded file, buffer views and its dependency promises.
export function renderAsset({scene,animations}){
  return {scene,animations};
}

// Share one decode budget across the map, arms, agents and optional weapons.
const pending=[];let active=0;
function schedule(work){return new Promise((resolve,reject)=>{pending.push({work,resolve,reject});pump();});}
function pump(){while(active<4&&pending.length){const job=pending.shift();active++;job.work().then(job.resolve,job.reject).finally(()=>{active--;pump();});}}

export function gameGLTFLoader(manager,{signal,preserveTextureResolution=false,fetchAsset=null}={}){
  const loader=new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  const readUrl=(resolved,abortSignal)=>{
    if(fetchAsset&&!/^(?:blob:|data:)/i.test(resolved))return fetchAsset(resolved,{signal:abortSignal});
    return fetch(resolved,{signal:abortSignal});
  };
  if(fetchAsset){
    loader.register(parser=>{
      const originalLoad=parser.fileLoader.load.bind(parser.fileLoader);
      parser.fileLoader.load=(url,onLoad,onProgress,onError)=>{
        const resolved=parser.options.manager.resolveURL(url);
        if(/^(?:blob:|data:)/i.test(resolved))return originalLoad(url,onLoad,onProgress,onError);
        parser.options.manager.itemStart(url);
        fetchAsset(resolved,{signal,onProgress:p=>onProgress?.({loaded:p.loaded,total:p.total,lengthComputable:p.total>0})})
          .then(r=>{if(!r.ok)throw new Error('资源读取失败：'+r.status);return r.arrayBuffer();})
          .then(buf=>onLoad?.(buf),err=>{parser.options.manager.itemError(url);onError?.(err);})
          .finally(()=>parser.options.manager.itemEnd(url));
      };
      return {name:'DUSTII_CACHED_FILE_LOADER'};
    });
  }
  if(typeof createImageBitmap!=='function')return loader;
  loader.register(parser=>{
    let failure=null;
    parser.textureLoader={
      load(url,onLoad,_progress,onError){
        const manager=parser.options.manager;
        manager.itemStart(url);
        schedule(async()=>{
          signal?.throwIfAborted();
          if(failure)throw failure;
          const abort=new AbortController();let expired=false,bitmap=null;
          const cancel=()=>abort.abort(signal.reason);signal?.addEventListener('abort',cancel,{once:true});
          const timeout=setTimeout(()=>{expired=true;abort.abort();},45000);
          const aborted=new Promise((_,reject)=>abort.signal.addEventListener('abort',()=>reject(new Error('贴图准备超时，请重试')),{once:true}));
          aborted.catch(()=>{});
          const decode=(source,options)=>Promise.race([createImageBitmap(source,options).then(image=>{if(expired||abort.signal.aborted){image.close();throw signal?.reason||new Error('贴图解码超时，请重试');}return image;}),aborted]);
          try{
            const response=await readUrl(manager.resolveURL(url),abort.signal);
            if(!response.ok)throw new Error('贴图读取失败：'+response.status);
            const options={premultiplyAlpha:'none',colorSpaceConversion:'none'};
            // A decoder that never settles must not leave "510/514" forever.
            bitmap=await decode(await response.blob(),options);
            if(!preserveTextureResolution&&mobileDevice()&&Math.max(bitmap.width,bitmap.height)>1024){
              const scale=1024/Math.max(bitmap.width,bitmap.height);
              const resized=await decode(bitmap,{...options,resizeWidth:Math.max(1,Math.round(bitmap.width*scale)),resizeHeight:Math.max(1,Math.round(bitmap.height*scale)),resizeQuality:'high'});
              bitmap.close();bitmap=resized;
            }
            const texture=new Texture(bitmap);texture.needsUpdate=true;return texture;
          }catch(error){bitmap?.close();failure=error;throw error;}finally{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);}
        }).then(onLoad,error=>{
          // GLTFLoader revokes its embedded bufferView URLs only on success.
          // A URL supplied in the document (or by a manager) has another owner.
          if(url.startsWith('blob:')&&!parser.json.images?.some(image=>image.uri===url)){
            URL.revokeObjectURL(url);
          }
          failure ||= error;
          manager.itemError(url);
          onError?.(error);
        }).finally(()=>manager.itemEnd(url));
      }
    };
    return {name:'DUSTII_DECODE_BUDGET',afterRoot(result){if(!failure)return;const textures=new Set(),materials=new Set(),geometries=new Set();result.scene.traverse(o=>{if(o.geometry)geometries.add(o.geometry);for(const m of [].concat(o.material||[])){materials.add(m);for(const t of Object.values(m))if(t?.isTexture)textures.add(t);}});textures.forEach(t=>{t.dispose();t.image?.close?.();});materials.forEach(m=>m.dispose());geometries.forEach(g=>g.dispose());throw failure;}};
  });
  return loader;
}
