import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = path => readFile(new URL('../'+path,import.meta.url),'utf8');

test('credits and game panels have no outbound web links or APK launcher',async()=>{
  for(const path of ['private.html','index.html','client/settings-ui.js','client/skin-menu.js','client/mobile-shell.js']){
    const text=await source(path);
    assert.doesNotMatch(text,/<a\b[^>]*href=["'](?:https?:)?\/\/(?!([\w-]+\.)*bilibili\.com\/)|full-skin-list|data-mobile-android|totalcsgo\.com/i,path);
  }
});

test('Toy matchmaking localizes map routes and never follows a foreign join URL',async()=>{
  const script=await source('scripts/maps/mode-ui/screen.js');
  const code=script.slice(script.indexOf('const toLocalMatchUrl ='),script.indexOf('const matchRouteUrl ='));
  const join=vm.runInNewContext(code+'\ntoLocalMatchUrl',{URL,URLSearchParams,RT:{},location:new URL('https://game.test/toy/index.html')});
  assert.equal(join('https://node.test/perf/play/de_dust2/?room=ABCD'),'./play.html?room=ABCD&map=de_dust2');
  assert.equal(join('./play.html?map=de_dust2'),'https://game.test/toy/play.html?map=de_dust2');
  for(const url of ['//other.test/page','https://other.test','javascript:void(0)',null])assert.equal(join(url),null);
});
