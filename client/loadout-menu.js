import {preferences} from './persistence.js';
import {LOADOUT_GROUPS,LOADOUT_LABELS,normalizeWeaponLoadout,loadoutCandidates,replaceLoadoutSlot,canReplaceLoadoutSlot} from '../shared/weapon-loadout.js';
import {getWeapon} from '../shared/weapons.js';
import {getSkin} from '../shared/skins.js';
import {STARTER_SKINS} from '../shared/progression.js';
import {getSharedToyProgress} from './toy-cloud-progress.js';
import {skinPreviewURL} from './skin-preview.js';
import {uiIconUrl} from './ui-icons.js';
import './loadout-menu.css';
export class LoadoutMenu{
 constructor({getSkins=()=>({}),onApply=async()=>{},onSaved=()=>{},canEdit=()=>true,progressStore=null}={}){
  Object.assign(this,{getSkins,onApply,onSaved,canEdit});this.store=progressStore||getSharedToyProgress();this.loadout=normalizeWeaponLoadout(preferences.readJSON('dust2.weapon-loadout.v1'));this.team='CT';this.selection={group:'rifles',index:0};this.busy=false;
  const modal=document.createElement('div');modal.id='loadout-menu';modal.className='overlay';modal.hidden=true;
  modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-labelledby','loadout-title');
  modal.innerHTML=`<section class="loadout-card hub-sheet">
    <header class="hub-heading"><h2 id="loadout-title">装备携带</h2><button type="button" data-armory-close class="hub-dismiss" aria-label="关闭装备携带" title="关闭"></button></header>
    <div class="loadout-top"><div class="loadout-factions" role="group" aria-label="配置阵营"><button data-loadout-team="CT">反恐精英</button><button data-loadout-team="T">恐怖分子</button></div><select class="loadout-group-picker" aria-label="武器类别">${LOADOUT_GROUPS.map(group=>`<option value="${group}">${LOADOUT_LABELS[group]}</option>`).join('')}</select></div>
    <div class="loadout-body"><div class="loadout-slots"></div><aside><h3>替换武器</h3><p class="loadout-selection"></p><div class="loadout-candidates"></div></aside></div>
    <footer><button data-loadout-reset>恢复默认</button><span class="loadout-result" role="status"></span><button data-loadout-save>保存配置</button></footer>
  </section>`;
  document.body.append(modal);this.element=modal;
  modal.querySelector('[data-armory-close]').onclick=()=>this.close();
  modal.querySelector('[data-loadout-save]').onclick=()=>this.save();modal.querySelector('[data-loadout-reset]').onclick=()=>{if(!this.canEdit()||this.busy)return;this.draft=normalizeWeaponLoadout(null);this.render();};
  modal.querySelector('.loadout-group-picker').onchange=e=>{this.selection={group:e.target.value,index:0};this.render();};
  modal.addEventListener('click',e=>{const t=e.target.closest('[data-loadout-team]');if(t){this.team=t.dataset.loadoutTeam;this.render();return;}const s=e.target.closest('[data-loadout-slot]');if(s){this.selection={group:s.dataset.group,index:Number(s.dataset.loadoutSlot)};this.render();return;}const w=e.target.closest('[data-loadout-weapon]');if(w&&!w.disabled){this.draft=replaceLoadoutSlot(this.draft,this.team,this.selection.group,this.selection.index,w.dataset.loadoutWeapon);this.render();}});
  modal.addEventListener('keydown',e=>{if(e.code==='Escape'){e.preventDefault();this.close();}});
 }
 open(){this.previousFocus=document.activeElement;this.draft=normalizeWeaponLoadout(this.loadout);this.element.hidden=false;this.render();this.element.querySelector('[data-armory-close]').focus();}
 close(){if(this.element.hidden)return;this.element.hidden=true;this.previousFocus?.focus?.({preventScroll:true});}
 art(id){const skin=getSkin(this.getSkins()[id]||STARTER_SKINS[id]);return skin?.preview?skinPreviewURL(skin):uiIconUrl(id);}
 render(){
  const editable=this.canEdit()&&!this.busy;
  const focused=this.element.contains(document.activeElement)?document.activeElement.dataset:{};
  this.element.dataset.team=this.team;
  for(const b of this.element.querySelectorAll('[data-loadout-team]')){const selected=b.dataset.loadoutTeam===this.team;b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected));}
  this.element.querySelector('.loadout-group-picker').value=this.selection.group;
  const slots=this.element.querySelector('.loadout-slots');slots.replaceChildren();
  for(const group of LOADOUT_GROUPS){const column=document.createElement('section'),heading=document.createElement('h3');column.classList.toggle('active-group',group===this.selection.group);heading.textContent=LOADOUT_LABELS[group];column.append(heading);
   this.draft[this.team][group].forEach((id,index)=>{const b=document.createElement('button');b.dataset.loadoutSlot=index;b.dataset.group=group;b.className='loadout-slot';b.classList.toggle('selected',this.selection.group===group&&this.selection.index===index);b.setAttribute('aria-pressed',String(b.classList.contains('selected')));b.setAttribute('aria-label',`${LOADOUT_LABELS[group]} ${index+1} · ${getWeapon(id).name}`);const img=document.createElement('img');img.src=this.art(id);img.alt='';const name=document.createElement('b');name.textContent=getWeapon(id).name;const price=document.createElement('small');price.textContent=`$${getWeapon(id).price}${group==='pistols'&&index===0?' · 起始手枪':''}`;b.append(img,name,price);column.append(b);});slots.append(column);
  }
  this.element.querySelector('.loadout-selection').textContent=`${LOADOUT_LABELS[this.selection.group]} · 槽位 ${this.selection.index+1}`;
  const candidates=this.element.querySelector('.loadout-candidates');candidates.replaceChildren();
  const choices=loadoutCandidates(this.team,this.selection.group).filter(id=>canReplaceLoadoutSlot(this.team,this.selection.group,this.selection.index,id));
  for(const id of choices){const b=document.createElement('button');b.dataset.loadoutWeapon=id;b.disabled=!editable;const img=document.createElement('img');img.src=this.art(id);img.alt='';const text=document.createElement('span');text.textContent=getWeapon(id).name;const label=document.createElement('small');const skin=getSkin(this.getSkins()[id]||STARTER_SKINS[id]);label.textContent=skin?.name&&skin.name!=='原厂涂装'?skin.name:`$${getWeapon(id).price}`;b.classList.toggle('equipped',this.draft[this.team][this.selection.group].includes(id));b.setAttribute('aria-pressed',String(id===this.draft[this.team][this.selection.group][this.selection.index]));b.append(img,text,label);candidates.append(b);}
  if(focused.loadoutSlot!==undefined){
    slots.querySelector(`[data-group="${focused.group}"][data-loadout-slot="${focused.loadoutSlot}"]`)?.focus({preventScroll:true});
  }else if(focused.loadoutWeapon){
    candidates.querySelector(`[data-loadout-weapon="${focused.loadoutWeapon}"]:enabled`)?.focus({preventScroll:true});
  }
  const changed=JSON.stringify(this.draft)!==JSON.stringify(this.loadout);
  this.element.querySelector('[data-loadout-save]').disabled=!editable||!changed;this.element.querySelector('[data-loadout-reset]').disabled=!editable;
  this.element.querySelector('.loadout-result').textContent=this.busy?'正在同步装备…':this.canEdit()?(changed?'有未保存的更改':''):'本回合进行中，购买阶段可更改装备配置。';
 }
 async save(){if(!this.canEdit()||this.busy)return;this.busy=true;this.render();let message;try{const next=normalizeWeaponLoadout(this.draft),confirmed=await this.onApply(next);this.loadout=normalizeWeaponLoadout(confirmed||next);this.draft=normalizeWeaponLoadout(this.loadout);preferences.setItem('dust2.weapon-loadout.v1',JSON.stringify(this.loadout));this.store.noteLoadoutChanged();this.onSaved(this.loadout);message='装备配置已保存。';}catch(e){message='未能保存：'+e.message;}finally{this.busy=false;this.render();this.element.querySelector('.loadout-result').textContent=message;}}
}
