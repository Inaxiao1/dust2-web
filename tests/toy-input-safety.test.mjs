import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.env.TOY_SCREEN || new URL('../scripts/maps/mode-ui/screen.js',import.meta.url),'utf8');
const handlers = src.slice(src.indexOf('async function checkReportNote'),src.indexOf("$('reportNavBtn')?.addEventListener"));
const ok = {status:'ok',passed:true};
function setup(checkInputSafety, value='  第四回合  ') {
  const requests = [], checks = [];
  const ctx = {
    __CS2_STATIC_RUNTIME__: {}, reportNoteInput:{value}, MAX_REPORT_NOTE_LEN:120,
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
  vm.runInNewContext(handlers,ctx);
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
