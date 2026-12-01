import {createHash} from 'node:crypto';

// These two GLB chunks contain just the skeleton and its animation samplers.
// Keep each channel and its node index intact; only remap accessor/buffer indices.
export function splitViewmodelAnimations(glb){
  const jsonEnd=20+glb.readUInt32LE(12);
  const doc=JSON.parse(glb.toString('utf8',20,jsonEnd));
  const binary=glb.subarray(jsonEnd+8);
  if(doc.meshes||doc.skins||doc.images||doc.extensionsRequired||doc.buffers?.length!==1)
    throw Error('Unexpected dependencies in the viewmodel animation library');
  const groups=new Map();
  for(const clip of doc.animations){
    const family=clip.name.split('/')[0];
    if(!/^[a-z0-9_]+$/.test(family))throw Error('Invalid viewmodel animation family');
    if(!groups.has(family))groups.set(family,[]);
    groups.get(family).push(clip);
  }
  const result=new Map();
  for(const [family,clips] of groups){
    const accessors=[],bufferViews=[],parts=[],uniqueViews=new Map(),uniqueAccessors=new Map(),remapped=new Map();
    let byteLength=0;
    function accessor(index){
      if(remapped.has(index))return remapped.get(index);
      const original=doc.accessors[index],view=doc.bufferViews[original.bufferView];
      if(original.sparse||view.buffer!==0)throw Error('Unsupported viewmodel animation accessor');
      const offset=view.byteOffset||0,data=binary.subarray(offset,offset+view.byteLength);
      const {byteOffset:unusedOffset,...layout}=view;
      const viewKey=JSON.stringify(layout)+createHash('sha256').update(data).digest('hex');
      if(!uniqueViews.has(viewKey)){
        uniqueViews.set(viewKey,bufferViews.length);
        bufferViews.push({...layout,byteOffset:byteLength});parts.push(data);byteLength+=data.length;
        const padding=(4-byteLength%4)%4;
        if(padding){parts.push(Buffer.alloc(padding));byteLength+=padding;}
      }
      const entry={...original,bufferView:uniqueViews.get(viewKey)},key=JSON.stringify(entry);
      if(!uniqueAccessors.has(key)){uniqueAccessors.set(key,accessors.length);accessors.push(entry);}
      const id=uniqueAccessors.get(key);remapped.set(index,id);return id;
    }
    const animations=clips.map(clip=>({...clip,samplers:clip.samplers.map(s=>({...s,input:accessor(s.input),output:accessor(s.output)}))}));
    const json=Buffer.from(JSON.stringify({...doc,animations,accessors,bufferViews,buffers:[{byteLength}]}));
    const padded=Math.ceil(json.length/4)*4,header=Buffer.alloc(20),chunk=Buffer.alloc(8);
    header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(28+padded+byteLength,8);
    header.writeUInt32LE(padded,12);header.write('JSON',16);chunk.writeUInt32LE(byteLength);chunk.write('BIN',4);
    result.set(family,Buffer.concat([header,json,Buffer.alloc(padded-json.length,32),chunk,...parts]));
  }
  return result;
}
