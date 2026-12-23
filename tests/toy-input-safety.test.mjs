import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

const entry = process.env.TOY_SCREEN ? pathToFileURL(process.env.TOY_SCREEN) : new URL('../scripts/maps/mode-ui/screen.js',import.meta.url);
const src = readFileSync(entry,'utf8');
const safetyPath = src.match(/from '(\.\/toy-input-safety(?:-[\da-f]+)?\.js)'/)[1];
const safety = readFileSync(new URL(safetyPath,entry),'utf8').replace(/^import .*;$/m,'').replace(/^export /gm,'');
const handlers = src.slice(src.indexOf('async function checkReportNote'),src.indexOf("$('reportNavBtn')?.addEventListener"));
const ok = {status:'ok',passed:true};
function setup(checkInputSafety, value='  第四回合  ') {
  const requests = [], checks = [];
  const ctx = {
    __CS2_STATIC_RUNTIME__: {}, TextEncoder, reportModal:{hidden:false}, reportNoteInput:{value}, MAX_REPORT_NOTE_LEN:120,
    reportSelectedReasons:new Set(['other']), reportSubmitting:false,
    getSelectedEncounter:()=>({key:'x',nodeOrigin:'https://example.invalid'}),
    renderReportReasonChips(){}, syncReportSubmitState(){}, formatCombatSummary:()=>({}),
    setReportFeedback:msg=>ctx.feedback=msg,
    toyIdentity:{getIdentityToken:async()=>null},
    loadToySDK:async()=>checkInputSafety ? {checkInputSafety(args){ checks.push({...args});return checkInputSafety(args); }} : {},
    setTimeout:fn=>setImmediate(fn), clearTimeout:clearImmediate,
    AbortSignal, fetch:async(_,opts)=>{requests.push(JSON.parse(opts.body));return {status:503};},
    fetchGameApi:async(_,opts)=>{requests.push(JSON.parse(opts.body));return {response:{ok:true,json:async()=>({ok:true})}};},
    markTargetReported:()=>({}),renderReportPlayerList(){},renderReportSelectedCard(){},
  };
  vm.runInNewContext(safety+'\n'+handlers,ctx);
  return {ctx,requests,checks,submit:ctx.submitPlayerReport};
}

for (const [name,check] of Object.entries({
  rejected:()=>({status:'rejected',passed:false}), unavailable:()=>({status:'unavailable'}),
  conflicting:()=>({status:'ok',passed:false}), malformed:()=>({passed:true}),
  contradictory:()=>({status:'rejected',passed:true}), rateLimited:()=>Promise.reject({code:307044}),
  timeout:()=>new Promise(()=>{}), missing:null, error:()=>Promise.reject(Error('offline'))
})) test('block report text on '+name, async()=>{
  const {ctx,requests,submit}=setup(check);
  await submit();
  assert.deepEqual(requests,[]);
  assert.equal(ctx.reportSubmitting,false);
  assert.equal(ctx.reportNoteInput.value,'  第四回合  ');
  assert.match(ctx.feedback,/清空/);
});

test('only checked snapshot sent to both routes, duplicate clicks ignored',async()=>{
  let resolve;
  const {ctx,requests,checks,submit}=setup(()=>new Promise(done=>{resolve=done;}));
  const pending=submit();
  await submit();
  assert.deepEqual(requests,[]);
  assert.deepEqual(checks,[{text:'第四回合',scene:'report_note'}]);
  ctx.reportNoteInput.value='changed';
  resolve(ok);
  await pending;
  assert.deepEqual(requests.map(r=>r.note),['第四回合','第四回合']);
  assert.match(ctx.feedback,/受理/);
});

test('empty note still allows preset reasons without SDK',async()=>{
  const {requests,checks,submit}=setup(()=>ok,'  ');
  await submit();
  assert.deepEqual(checks,[]);
  assert.equal(requests[0].note,'');
});

test('Toy host detection still protects notes without static runtime config',async()=>{
  const {ctx,requests,checks,submit}=setup(()=>ok);
  delete ctx.__CS2_STATIC_RUNTIME__;
  ctx.isToyEnvironment=()=>true;
  ctx.loadToySDK=async()=>{throw Error('SDK unavailable');};
  await submit();
  assert.deepEqual(checks,[]);
  assert.deepEqual(requests,[]);
  assert.equal(ctx.reportSubmitting,false);
  assert.equal(ctx.reportNoteInput.value,'  第四回合  ');
});

test('only the trimmed, length-bounded note is checked and sent, never local filter or password fields',async()=>{
  const note='甲'.repeat(120);
  const {ctx,requests,checks,submit}=setup(()=>ok,'  '+note+'尾部  ');
  ctx.reportSearchInput={value:'local-filter'};
  ctx.roomPasswordInput={value:'private-field'};
  await submit();
  assert.deepEqual(checks,[{text:note,scene:'report_note'}]);
  assert.deepEqual(requests.map(r=>r.note),[note,note]);
  assert.doesNotMatch(JSON.stringify(requests),/local-filter|private-field/);
});

test('closing the report before a decision abandons the submission',async()=>{
  const {ctx,requests,submit}=setup(()=>ok);
  const result=submit();
  ctx.reportModal.hidden=true;
  await result;
  assert.deepEqual(requests,[]);
  assert.equal(ctx.reportSubmitting,false);
});

test('SDK startup timeout never sends a late note or report',async()=>{
  const {ctx,requests,submit}=setup(()=>ok);
  let finish,calls=0;
  ctx.loadToySDK=()=>new Promise(resolve=>{finish=resolve;});
  await submit();
  finish({checkInputSafety(){calls++;return ok;}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,0);
  assert.deepEqual(requests,[]);
  assert.equal(ctx.reportSubmitting,false);
});

function editor(scene, check, prepare) {
  const {ctx,checks}=setup(check);
  const input=Object.assign(new EventTarget(),{value:'  draft  '});
  const button=Object.assign(new EventTarget(),{disabled:false,closest:()=>null});
  const status={}, applied=[];
  const action=ctx.bindCheckedText({
    scene,input,button,status,prepare,invalidMessage:'invalid',apply:value=>applied.push(value),
  });
  return {ctx,checks,input,button,status,applied,...action};
}

for(const scene of ['report_search','crosshair_code','touch_layout']) {
  test(scene+' is checked once per submission, never on input, and only applies on approval',async()=>{
    let verdict={status:'rejected',passed:false};
    const field=editor(scene,()=>verdict);
    field.input.dispatchEvent(new Event('input'));
    assert.deepEqual(field.checks,[]);
    await Promise.all([field.submit(),field.submit()]);
    assert.deepEqual(field.checks,[{scene,text:'draft'}]);
    assert.deepEqual(field.applied,[]);
    assert.match(field.status.textContent,/未通过/);
    assert.equal(field.input.value,'  draft  ');
    verdict=ok;
    await field.submit();
    assert.deepEqual(field.applied,['draft']);
    assert.equal(field.button.disabled,false);
  });
}

test('late decisions cannot replace a newer edit or re-enable its submit button',async()=>{
  const started=[Promise.withResolvers(),Promise.withResolvers()];
  const results=[Promise.withResolvers(),Promise.withResolvers()];
  let index=0;
  const field=editor('report_search',()=>{
    started[index].resolve();
    return results[index++].promise;
  });
  const first=field.submit();
  await started[0].promise;
  field.input.value='updated';
  field.input.dispatchEvent(new Event('input'));
  const second=field.submit();
  await started[1].promise;
  results[0].resolve(ok);
  await first;
  assert.deepEqual(field.applied,[]);
  assert.equal(field.button.disabled,true);
  results[1].resolve(ok);
  await second;
  assert.deepEqual(field.applied,['updated']);
});

test('cancel before SDK initialization, invalid code and oversized UTF-8 content never leave the editor',async()=>{
  const field=editor('crosshair_code',()=>ok);
  const pending=field.submit();
  field.cancel();
  await pending;
  field.input.value='甲'.repeat(5500);
  await field.submit();
  assert.match(field.status.textContent,/过长/);
  assert.deepEqual(field.checks,[]);
  assert.deepEqual(field.applied,[]);
  const bad=editor('touch_layout',()=>ok,()=>{throw Error('invalid');});
  await bad.submit();
  assert.deepEqual(bad.checks,[]);
  assert.deepEqual(bad.applied,[]);
  assert.equal(bad.status.textContent,'invalid');
});

test('non-Toy page can import valid local settings without a platform SDK',async()=>{
  const field=editor('crosshair_code',null);
  delete field.ctx.__CS2_STATIC_RUNTIME__;
  field.ctx.isToyEnvironment=()=>false;
  await field.submit();
  assert.deepEqual(field.checks,[]);
  assert.deepEqual(field.applied,['draft']);
});
