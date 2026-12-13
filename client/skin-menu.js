import {preferences} from './persistence.js';
import { SKINS, DEFAULT_SKINS } from '../shared/skins.js';
import { GLOVES, GLOVE_MODELS, DEFAULT_GLOVE_ID, GLOVE_STORAGE_KEY, getGlove, normalizeGloveId, gloveDownloadBytes } from '../shared/gloves.js';
import { getWeapon } from '../shared/weapons.js';
import {
  STARTER_SKINS,
  enforceUnlockedSkinLoadout,
  enforceUnlockedGlove,
  getSkinUnlockRequirement,
  getGloveUnlockRequirement,
  isGloveUnlocked,
  evaluateRequirement,
} from '../shared/progression.js';
import { totalOwnedCases } from '../shared/cases.js';
import { getSharedToyProgress } from './toy-cloud-progress.js';
import { loadSkin,skinSaved,downloadSkin } from './skin-assets.js';
import { loadGlove, loadedGlove } from './glove-assets.js';
import './skins.css';
import {skinPreviewURL} from './skin-preview.js';
import {imageAssetURL} from './image-asset-url.js';
import {filterSkins} from './skin-library.js';
import {savedCatalogAssets} from './loading.js';
import {upgradeSelect} from './tactical-select.js';

const pageSize=24;
const catalogFiles=SKINS.flatMap(skin=>skin.animation?[skin,skin.animation]:[skin]);

export function readGloveLoadout(progressStore = null){
  const saved=preferences.readJSON(GLOVE_STORAGE_KEY);
  const progress=(progressStore||getSharedToyProgress()).progress;
  const safe=enforceUnlockedGlove(normalizeGloveId(saved?.equipped),progress);
  if(saved?.equipped&&saved.equipped!==safe){
    preferences.setItem(GLOVE_STORAGE_KEY,JSON.stringify({equipped:safe}));
  }
  return safe;
}

export function readSkinLoadout(progressStore = null){
  const key='dust2.skins.v1',saved=preferences.readJSON(key);
  const progress=(progressStore||getSharedToyProgress()).progress;
  const loadout=enforceUnlockedSkinLoadout(saved,progress);
  if(Object.keys(saved).some(weapon=>saved[weapon]!==loadout[weapon])||!Object.keys(saved).length)
    preferences.setItem(key,JSON.stringify(loadout));
  return loadout;
}

const BADGE_LABEL = {
  starter: '原厂',
  growth: '成长',
  case: '武器箱',
  toy_follow: '关注',
  toy_triple: '三连',
};

export class SkinMenu{
  constructor({onEquip,onEquipGlove=()=>{},onLoadout=()=>{},onProgression=null,onCases=null,progressStore=null}){
    this.store=progressStore||getSharedToyProgress();
    this.loadout=readSkinLoadout(this.store);
    this.gloveId=readGloveLoadout(this.store);
    this.weapon='all';this.category='all';this.query='';this.availability='all';
    this.onEquip=onEquip;this.onEquipGlove=onEquipGlove;this.onProgression=onProgression;this.onCases=onCases;
    this.busy=false;this.downloaded=new Set();this.scan=null;this.limit=pageSize;

    const modal=document.createElement('div');modal.className='overlay';modal.id='skin-menu';modal.hidden=true;
    modal.innerHTML=`<section class="skin-card"><header><div><span class="eyebrow">INVENTORY</span><h2>皮肤库</h2></div><div class="skin-tabs"><button data-open-loadout>配装</button><button class="selected" aria-current="page">皮肤</button>${onCases?'<button data-open-cases>开箱</button>':''}${onProgression?'<button data-open-progression>福利</button>':''}</div><button id="close-skins">返回 ×</button></header><div class="skin-growth-bar"><div class="skin-growth-info" data-skin-growth-info></div><div class="skin-growth-actions">${onCases?'<button type="button" class="skin-social-btn skin-social-gold" data-skin-open-cases>去开箱</button>':''}<button type="button" class="skin-social-btn" data-skin-verify-follow>关注解锁</button><button type="button" class="skin-social-btn skin-social-gold" data-skin-verify-triple>三连解锁</button></div></div><div class="skin-toolbar"><input type="search" placeholder="搜索武器或皮肤" aria-label="搜索皮肤"><select aria-label="武器分类" data-skin-category><option value="all">全部分类</option><option value="rifles">步枪</option><option value="pistols">手枪</option><option value="mid">中级</option><option value="melee">近战</option><option value="gloves">手套 ★</option></select><span class="skin-toolbar-sep" aria-hidden="true"></span><select aria-label="拥有状态" data-skin-availability><option value="all">全部</option><option value="unlocked">已拥有</option><option value="locked">未解锁</option></select><span class="skin-count"></span></div><div class="skin-body"><nav aria-label="武器筛选"><button data-skin-weapon="all">全部</button><button data-skin-weapon="gloves">手套 ★</button>${Object.keys(DEFAULT_SKINS).map(id=>`<button data-skin-weapon="${id}">${id==='knife'?'匕首':getWeapon(id).name}</button>`).join('')}</nav><div class="skin-results"><div id="skin-grid" class="skin-grid"></div></div></div><footer><span><a class="full-skin-list" href="${imageAssetURL('assets/weapons/cs2-skins/library/index.html')}" target="_blank" rel="noopener">完整清单 ↗</a></span><div class="skin-status" role="status"></div></footer></section>`;
    document.body.append(modal);this.element=modal;
    this.grid=modal.querySelector('#skin-grid');
    this.results=modal.querySelector('.skin-results');
    this.more=document.createElement('button');this.more.type='button';this.more.dataset.moreSkins='';this.more.textContent='显示更多皮肤';this.more.hidden=true;
    this.grid.after(this.more);
    const showMore=()=>{if(!this.element.hidden&&!this.more.hidden){this.limit+=pageSize;this.render();}};
    this.more.onclick=showMore;
    this.results.addEventListener('scroll',()=>{
      if(this.element.hidden||this.more.hidden)return;
      if(this.results.scrollTop+this.results.clientHeight>=this.results.scrollHeight-180)showMore();
    },{passive:true});
    if(typeof IntersectionObserver==='function'){
      this.pages=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))showMore();},{root:this.results,rootMargin:'80px'});
    }
    modal.querySelector('#close-skins').onclick=()=>this.close();
    modal.querySelector('[data-open-loadout]').onclick=()=>{this.close();onLoadout();};
    modal.querySelector('[data-open-progression]')?.addEventListener('click',()=>{this.close();onProgression?.();});
    modal.querySelector('[data-open-cases]')?.addEventListener('click',()=>{this.close();onCases?.();});
    modal.querySelector('[data-skin-open-cases]')?.addEventListener('click',()=>{this.close();onCases?.();});
    modal.querySelector('[data-skin-verify-follow]').onclick=()=>this.verifySocial('toy_follow');
    modal.querySelector('[data-skin-verify-triple]').onclick=()=>this.verifySocial('toy_triple');

    const searchInput=modal.querySelector('input[type=search]');
    if(searchInput){searchInput.hidden=true;searchInput.oninput=e=>{this.query=e.target.value;this.resetPage();};}
    const categorySel=modal.querySelector('[data-skin-category]');
    const availSel=modal.querySelector('[data-skin-availability]');
    categorySel.onchange=e=>{this.category=e.target.value;this.weapon='all';this.resetPage();};
    availSel.onchange=e=>{this.availability=e.target.value;this.resetPage();};
    const categoryCtrl=upgradeSelect(categorySel,{variant:'pills'});
    upgradeSelect(availSel,{variant:'pills'});
    modal.addEventListener('keydown',e=>{if(e.code==='Escape'){this.close();e.preventDefault();e.stopPropagation();}});
    modal.querySelectorAll('[data-skin-weapon]').forEach(b=>b.onclick=()=>{this.weapon=b.dataset.skinWeapon;this.category='all';categorySel.value='all';categoryCtrl?.sync?.();this.resetPage();});

    this.store.addEventListener('change',()=>{
      this.loadout=readSkinLoadout(this.store);
      this.gloveId=readGloveLoadout(this.store);
      if(!this.element.hidden)this.render();
    });
  }
  resetPage(){this.limit=pageSize;this.element.querySelector('.skin-results').scrollTop=0;this.render();}
  open(){this.loadout=readSkinLoadout(this.store);this.gloveId=readGloveLoadout(this.store);this.element.hidden=false;this.resetPage();this.pages?.observe(this.more);this.refreshDownloads();this.element.querySelector('#close-skins').focus();}
  async refreshDownloads(){
    this.scan?.abort();
    const scan=new AbortController();this.scan=scan;
    const addedWhileScanning=new Set();this.addedWhileScanning=addedWhileScanning;
    try{
      const hashes=await savedCatalogAssets(catalogFiles,scan.signal);
      if(scan.signal.aborted)return;
      const saved=new Set(SKINS.filter(skin=>hashes.has(skin.sha256)&&(!skin.animation||hashes.has(skin.animation.sha256))).map(skin=>skin.id));
      for(const id of addedWhileScanning)saved.add(id);
      this.downloaded=saved;
      this.render();
    }catch{/* Keep the previous download state when the installed manifest is unavailable. */}
    finally{if(this.scan===scan){this.scan=null;this.addedWhileScanning=null;}}
  }
  close(){this.element.hidden=true;this.scan?.abort();this.pages?.disconnect();}
  status(text){this.element.querySelector('.skin-status').textContent=text;}
  async verifySocial(kind){
    if(this.busy)return;
    this.busy=true;this.render();
    try{
      const res=kind==='toy_follow'?await this.store.verifyToyFollow():await this.store.verifyToyTriple();
      this.status(res.message||'已完成校验');
    }finally{
      this.busy=false;this.render();
    }
  }
  card(skin){
    const button=document.createElement('button');button.className='skin-item';button.type='button';
    const badge=document.createElement('span');badge.className='skin-unlock-badge';
    const image=document.createElement('img');image.loading='lazy';image.decoding='async';image.alt=skin.name;image.src=skinPreviewURL(skin);
    const weapon=document.createElement('span');weapon.className='skin-weapon-name';weapon.textContent=skin.weapon==='knife'?'近战匕首':getWeapon(skin.weapon).name;
    const name=document.createElement('b');name.textContent=skin.name;
    const condition=document.createElement('span');condition.className='skin-condition';
    const condText=({'Factory New':'崭新出厂','Field-Tested':'久经沙场','Minimal Wear':'略有磨损','Vanilla':'原厂涂装'})[skin.condition]||'';
    if(condText&&condText!==skin.name)condition.textContent=condText;
    else condition.hidden=true;
    const bar=document.createElement('div');bar.className='skin-unlock-bar';bar.innerHTML='<i></i>';
    const label=document.createElement('small');
    button.dataset.skinId=skin.id;
    button.append(badge,image,weapon,name,condition,bar,label);
    button.onclick=()=>this.equip(skin);
    return button;
  }
  gloveCard(glove){
    const button=document.createElement('button');button.className='skin-item';button.type='button';
    const badge=document.createElement('span');badge.className='skin-unlock-badge';
    const image=document.createElement('img');image.loading='lazy';image.decoding='async';image.alt=glove.name;image.src=imageAssetURL(glove.preview);
    const family=document.createElement('span');family.className='skin-weapon-name';family.textContent=GLOVE_MODELS[glove.modelType]?.name||'手套';
    const name=document.createElement('b');name.textContent=glove.shortName;
    const condition=document.createElement('span');condition.className='skin-condition';condition.textContent='崭新出厂';
    const bar=document.createElement('div');bar.className='skin-unlock-bar';bar.hidden=true;bar.innerHTML='<i></i>';
    const label=document.createElement('small');
    button.dataset.gloveId=glove.id;
    button.append(badge,image,family,name,condition,bar,label);
    button.onclick=()=>this.equipGlove(glove);
    return button;
  }
  renderGloves(){
    const progress=this.store.progress;
    const equipped=getGlove(this.gloveId)||getGlove(DEFAULT_GLOVE_ID);
    const unlockedCount=GLOVES.filter(g=>isGloveUnlocked(g.id,progress)).length;
    const banner=this.element.querySelector('.glove-label');
    if(banner)banner.textContent=`当前手套：${equipped.name} · 已解锁 ${unlockedCount} / ${GLOVES.length}`;
    const list=GLOVES.filter(g=>{
      if(this.availability==='unlocked')return isGloveUnlocked(g.id,progress);
      if(this.availability==='locked')return !isGloveUnlocked(g.id,progress);
      return true;
    }).sort((a,b)=>{
      const eq=(b.id===this.gloveId?1:0)-(a.id===this.gloveId?1:0);
      if(eq)return eq;
      return (isGloveUnlocked(b.id,progress)?1:0)-(isGloveUnlocked(a.id,progress)?1:0);
    });
    this.element.querySelector('.skin-count').textContent=`${list.length} / ${GLOVES.length}`;
    this.more.hidden=true;
    if(!list.length){
      if(!this.grid.querySelector('.skin-empty')){
        const empty=document.createElement('p');empty.className='skin-empty';empty.textContent='没有符合筛选条件的手套';this.grid.replaceChildren(empty);
      }
      return;
    }
    const ids=new Set(list.map(g=>g.id)),cards=new Map();
    for(const child of Array.from(this.grid.children)){
      if(child.dataset.gloveId&&ids.has(child.dataset.gloveId))cards.set(child.dataset.gloveId,child);
      else child.remove();
    }
    let cursor=this.grid.firstChild;
    for(const glove of list){
      const button=cards.get(glove.id)||this.gloveCard(glove);
      if(button!==cursor)this.grid.insertBefore(button,cursor);
      cursor=button.nextSibling;
      const req=getGloveUnlockRequirement(glove.id);
      const unlocked=isGloveUnlocked(glove.id,progress);
      const selected=this.gloveId===glove.id;
      button.classList.toggle('selected',selected);
      button.classList.toggle('locked',!unlocked);
      button.dataset.unlockType=req?.type||'starter';
      if(button.disabled!==this.busy)button.disabled=this.busy;
      if(button.getAttribute('aria-pressed')!==String(selected))button.setAttribute('aria-pressed',String(selected));
      const badge=button.querySelector('.skin-unlock-badge');
      badge.textContent=unlocked?(selected?'已装备':(glove.builtin?'原厂':'★ 武器箱')):'🔒 武器箱 ★';
      badge.dataset.kind=unlocked?(selected||!glove.builtin?'open':'starter'):'case';
      const kb=Math.round(gloveDownloadBytes(glove)/1024);
      const text=!unlocked
        ?`前往「${req?.caseName||'开箱'}」抽取 →`
        :selected?'✓ 已装备':glove.builtin?'原厂内置 · 点击装备':loadedGlove(glove.id)?'已就绪 · 点击装备':`点击装备 · ${kb} KB`;
      if(button.lastElementChild.textContent!==text)button.lastElementChild.textContent=text;
    }
  }
  async equipGlove(glove){
    if(this.busy)return;
    if(!isGloveUnlocked(glove.id,this.store.progress)){
      const req=getGloveUnlockRequirement(glove.id);
      if(typeof this.onCases==='function'){
        this.close();
        this.onCases(req?.caseId||null);
        return;
      }
      this.status(`「${glove.name}」为武器箱罕见金色物品，请前往「开箱工坊」开启「${req?.caseName||'主题武器箱'}」解锁！`);
      return;
    }
    this.busy=true;this.render();this.status(`准备手套：${glove.name}…`);
    try{
      await loadGlove(glove.id,{timeoutMs:12000});
      this.gloveId=enforceUnlockedGlove(glove.id,this.store.progress);
      preferences.setItem(GLOVE_STORAGE_KEY,JSON.stringify({equipped:this.gloveId}));
      await this.onEquipGlove(glove,this.gloveId);
      this.store.noteLoadoutChanged();
      this.status(`已装备手套：${glove.name}（全探员第一人称即时生效）。`);
    }catch(error){
      this.status(`手套加载失败：${error.message}，点击可重试。`);
    }finally{
      this.busy=false;this.render();
    }
  }
  render(){
    if(this.element.hidden)return;
    const progress=this.store.progress;
    const career=this.store.career;
    const summary=this.store.summary;
    const econ=progress.economy||{};
    const casesHeld=totalOwnedCases(econ);
    const growthInfo=this.element.querySelector('[data-skin-growth-info]');
    if(growthInfo){
      growthInfo.innerHTML=`<strong>Lv.${career.level} ${career.rankTitle}</strong><span>军需点 ${econ.points||0}</span><span>持有箱 ${casesHeld}</span><span>已解锁 ${summary.skinsUnlocked}/${summary.skinsTotal}</span>`;
    }
    const casesBtn=this.element.querySelector('[data-skin-open-cases]');
    if(casesBtn){casesBtn.textContent=casesHeld>0?`去开箱 (${casesHeld})`:'去开箱';casesBtn.disabled=this.busy;}
    const fBtn=this.element.querySelector('[data-skin-verify-follow]');
    const tBtn=this.element.querySelector('[data-skin-verify-triple]');
    if(fBtn){fBtn.textContent=progress.social.followed?'✓ 已关注':'关注解锁';fBtn.classList.toggle('done',progress.social.followed);fBtn.disabled=this.busy;}
    if(tBtn){tBtn.textContent=progress.social.tripled?'✓ 已三连':'三连解锁';tBtn.classList.toggle('done',progress.social.tripled);tBtn.disabled=this.busy;}

    const glovesMode=this.weapon==='gloves'||this.category==='gloves';
    this.element.querySelectorAll('[data-skin-weapon]').forEach(b=>b.classList.toggle('selected',b.dataset.skinWeapon===(glovesMode?'gloves':this.weapon)));
    if(glovesMode){this.renderGloves();return;}
    const equippedGlove=getGlove(this.gloveId)||getGlove(DEFAULT_GLOVE_ID);
    const banner=this.element.querySelector('.glove-label');
    if(banner)banner.textContent=`当前手套：${equippedGlove.shortName}（已解锁 ${summary.glovesUnlocked}/${summary.glovesTotal} 款手套）· 武器箱、成长任务与 B站关注/三连均可永久解锁`;
    const visible=filterSkins({...this,progress});
    // Sort: equipped first -> unlocked -> closest-to-unlock locked -> social locked
    visible.sort((a,b)=>{
      const eqA=this.loadout[a.weapon]===a.id?1:0, eqB=this.loadout[b.weapon]===b.id?1:0;
      if(eqA!==eqB)return eqB-eqA;
      const evA=evaluateRequirement(getSkinUnlockRequirement(a.id),progress);
      const evB=evaluateRequirement(getSkinUnlockRequirement(b.id),progress);
      if(evA.unlocked!==evB.unlocked)return evB.unlocked?1:-1;
      return evB.pct-evA.pct;
    });
    this.element.querySelector('.skin-count').textContent=`${visible.length} / ${SKINS.length}`;
    this.more.hidden=visible.length<=this.limit;
    if(!visible.length){
      if(!this.grid.querySelector('.skin-empty')){
        const empty=document.createElement('p');empty.className='skin-empty';empty.textContent='没有符合筛选条件的皮肤';this.grid.replaceChildren(empty);
      }
      return;
    }
    const shown=visible.slice(0,this.limit);
    const ids=new Set(shown.map(skin=>skin.id)),cards=new Map();
    for(const button of Array.from(this.grid.children)){
      if(ids.has(button.dataset.skinId))cards.set(button.dataset.skinId,button);
      else button.remove();
    }
    let cursor=this.grid.firstChild;
    for(const skin of shown){
      const button=cards.get(skin.id)||this.card(skin);
      if(button!==cursor)this.grid.insertBefore(button,cursor);
      cursor=button.nextSibling;
      const req=getSkinUnlockRequirement(skin.id);
      const ev=evaluateRequirement(req,progress);
      const selected=this.loadout[skin.weapon]===skin.id;
      button.classList.toggle('selected',selected);
      button.classList.toggle('locked',!ev.unlocked);
      button.dataset.unlockType=req?.type||'starter';
      if(button.disabled!==this.busy)button.disabled=this.busy;
      if(button.getAttribute('aria-pressed')!==String(selected))button.setAttribute('aria-pressed',String(selected));

      const badge=button.querySelector('.skin-unlock-badge');
      const sourceLabel=BADGE_LABEL[req?.type]||'';
      badge.textContent=ev.unlocked
        ?(selected?'已装备':(req?.type==='starter'?'原厂':(sourceLabel?`✓ ${sourceLabel}`:'已拥有')))
        :`🔒 ${sourceLabel||'未解锁'}`;
      badge.dataset.kind=ev.unlocked?(selected||req?.type!=='starter'?'open':'starter'):(req?.type||'growth');

      const bar=button.querySelector('.skin-unlock-bar');
      bar.hidden=ev.unlocked;
      if(!ev.unlocked)bar.firstElementChild.style.width=`${ev.pct}%`;

      let text;
      if(!ev.unlocked){
        text=req?.type==='toy_follow'
          ?'关注 UP 主解锁'
          :req?.type==='toy_triple'
            ?ev.progressText
            :req?.type==='case'
              ?`「${req.caseName}」获取 →`
              :`${ev.progressText}`;
      }else{
        text=selected?'✓ 已装备':this.downloaded.has(skin.id)?'已下载 · 点击装备':`点击装备 · ${((skin.bytes+(skin.animation?.bytes||0))/1048576).toFixed(1)} MB`;
      }
      if(button.lastElementChild.textContent!==text)button.lastElementChild.textContent=text;
    }
  }
  markSaved(id){this.downloaded.add(id);this.addedWhileScanning?.add(id);}
  async equip(skin){
    if(this.busy)return;
    const req=getSkinUnlockRequirement(skin.id);
    const ev=evaluateRequirement(req,this.store.progress);
    if(!ev.unlocked){
      if(req?.type==='toy_follow'||req?.type==='toy_triple'){
        await this.verifySocial(req.type);
        const recheck=evaluateRequirement(req,this.store.progress);
        if(!recheck.unlocked)return;
      }else if(req?.type==='case'&&typeof this.onCases==='function'){
        this.close();
        this.onCases(req.caseId||null);
        return;
      }else{
        this.status(`「${skin.name}」尚未解锁：需达成 ${req?.summary||ev.progressText}（当前：${ev.progressText}）。`);
        return;
      }
    }
    this.busy=true;this.render();this.status(`准备 ${skin.name}…`);
    try{
      if(skin.downloadRequired&&!await skinSaved(skin)){const saved=await downloadSkin(skin,{timeoutMs:12000,onProgress:p=>this.status(`正在下载 ${skin.name} · ${((p?.loaded||p?.bytes||0)/1048576).toFixed(1)} MB`)});if(!saved)throw Error('浏览器未能保存资源，请释放本地存储空间后重试');this.markSaved(skin.id);}
      await loadSkin(skin.id,{timeoutMs:12000,onProgress:p=>{const bytes=typeof p==='number'?p:p?.bytes||p?.loaded||0;this.status(`下载 ${skin.name} · ${Math.min(100,Math.round(bytes/skin.bytes*100))}%`);}});
      const next=enforceUnlockedSkinLoadout({...this.loadout,[skin.weapon]:skin.id},this.store.progress);
      await this.onEquip(skin,next);
      this.loadout=next;preferences.setItem('dust2.skins.v1',JSON.stringify(this.loadout));
      this.store.noteLoadoutChanged();
      if(await skinSaved(skin))this.markSaved(skin.id);
      this.status(`已装备 ${skin.name}（已自动同步到存档）。`);
    }catch(error){this.status(`未能装备：${error.message}。点击皮肤可重试。`);}
    finally{this.busy=false;this.render();}
  }
}

export { STARTER_SKINS };
