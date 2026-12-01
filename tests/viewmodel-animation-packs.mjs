import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {splitViewmodelAnimations} from '../scripts/split-viewmodel-animations.mjs';

test('each first-person animation survives splitting with identical bindings, timing and keyframes',async t=>{
  const path=new URL('../public/assets/viewmodel/animations.glb',import.meta.url);
  const source=await readFile(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(!source)return t.skip('Requires the installed first-person animation library');
  const loader=new GLTFLoader();
  const parse=async buffer=>(await loader.parseAsync(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength),'')).animations;
  const expected=new Map((await parse(source)).map(clip=>[clip.name,clip]));
  for(const [id,packed] of splitViewmodelAnimations(source)){
    for(const clip of await parse(packed)){
      const original=expected.get(clip.name);
      assert.ok(original&&clip.name.startsWith(id+'/'),clip.name);
      assert.equal(clip.duration,original.duration);
      assert.equal(clip.blendMode,original.blendMode);
      assert.equal(clip.tracks.length,original.tracks.length);
      for(const [i,track] of clip.tracks.entries()){
        const old=original.tracks[i];
        assert.equal(track.name,old.name);assert.equal(track.ValueTypeName,old.ValueTypeName);
        assert.equal(track.getInterpolation(),old.getInterpolation());
        assert.deepEqual(track.times,old.times);assert.deepEqual(track.values,old.values);
      }
      expected.delete(clip.name);
    }
  }
  assert.equal(expected.size,0);
});
