import {initOffline,installApp} from './offline.js';
import './mobile-shell.css';

import {isAndroidApp,isBiliToyApp,requestGameFullscreen} from '../shared/mobile-fullscreen.js';
import {resolveAndroidDownloadURL,LEGACY_ANDROID_APK} from './android-download.js';

export function mountMobileShell({settingsUI,storage,onStatus=()=>{},toyContainer=null}){
  const native=isAndroidApp(),inToy=Boolean(toyContainer?.isToy),prefs=storage.readJSON('dust2.fullscreen.v1');
  let automatic=prefs.automatic!==false,offline={},pending=null;
  const install=document.createElement('section');install.className='mobile-install';install.hidden=true;
  install.innerHTML='<div><b>全屏游玩</b><span>安装客户端，打开即横屏，基础资源保存在本机。</span></div><div class="mobile-install-actions"><button data-mobile-fullscreen>网页全屏</button><a data-mobile-android aria-disabled="true">检查安卓更新…</a><button data-mobile-install>添加到主屏幕</button></div><small role="status"></small>';
  document.querySelector('.match-card').append(install);
  const fullscreenBtn=install.querySelector('[data-mobile-fullscreen]');
  const androidLink=install.querySelector('[data-mobile-android]');
  const installBtn=install.querySelector('[data-mobile-install]');
  if(inToy){
    fullscreenBtn.textContent='沉浸模式';
    androidLink.hidden=true;
    installBtn.hidden=true;
  }
  const status=text=>{install.querySelector('small').textContent=text;onStatus(text);};
  const panel=settingsUI.element.querySelector('[data-panel="touch"]');
  const row=document.createElement('label');row.className='config-row';row.hidden=native;row.innerHTML='进入游戏自动请求全屏<input type="checkbox" id="touch-auto-fullscreen">';panel.append(row);
  const check=row.querySelector('input');check.checked=automatic;check.onchange=()=>{automatic=check.checked;storage.setItem('dust2.fullscreen.v1',JSON.stringify({automatic}));};
  let downloadCheck=null;
  const coarseMedia=globalThis.matchMedia?.('(pointer: coarse)')||{matches:false};
  const update=()=>{
    install.hidden=native||!coarseMedia.matches;
    installBtn.hidden=inToy||offline.installed;
    androidLink.hidden=inToy;
    if(!install.hidden&&!inToy&&!downloadCheck){
      downloadCheck=resolveAndroidDownloadURL().catch(error=>{if(error.code==='unavailable')return LEGACY_ANDROID_APK;throw error;}).then(url=>{androidLink.href=url;androidLink.removeAttribute('aria-disabled');androidLink.textContent='下载安卓 APK';}).catch(()=>{androidLink.textContent='安卓下载暂不可用';status('安卓安装信息校验未通过，请稍后重试。');});
    }
  };
  initOffline({onStatus:s=>{offline=s;update();}}).catch(()=>{});coarseMedia.addEventListener?.('change',update);update();
  const enter=(explicit=false)=>{
    if(pending)return pending;
    if(!explicit&&(!automatic||!coarseMedia.matches))return Promise.resolve({fullscreen:false,reason:'disabled'});
    pending=requestGameFullscreen({
      orientation:toyContainer?.getOrientation?.(),
      requestToyImmersive:inToy?()=>toyContainer.requestImmersive():null,
    }).then(result=>{
      if(explicit&&result.toyImmersive)status('已开启 B站 Toy 沉浸模式');
      else if(explicit&&!result.fullscreen){
        status(isBiliToyApp()
          ?'当前无法开启沉浸模式，请检查哔哩哔哩 App 版本。'
          :'浏览器未允许全屏。可下载安卓客户端，或在浏览器菜单中安装到主屏幕。');
      }
      return result;
    }).finally(()=>{pending=null;});return pending;
  };
  fullscreenBtn.onclick=()=>enter(true);
  installBtn.onclick=async()=>{try{const result=await installApp();status(result.outcome==='accepted'?'安装后请从桌面图标打开。':'打开浏览器菜单，选择「安装应用」或「添加到主屏幕」，再从桌面图标启动。');}catch{status('请从浏览器菜单选择安装应用，或下载安卓 APK。');}};
  return {enter,status:()=>{const toyImmersive=Boolean(toyContainer?.getState?.()?.immersive);return {native,automatic,installed:!!offline.installed,toyImmersive,fullscreen:native||toyImmersive||!!document.fullscreenElement};}};
}
