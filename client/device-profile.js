// Input mode can be changed manually; the asset budget follows the device.
export function mobileDevice(){
  const ua=globalThis.navigator?.userAgent||'';
  const touchPoints=Number(globalThis.navigator?.maxTouchPoints||0);
  const mobileBili=/\bBiliApp\b/i.test(ua)&&!/Windows NT/i.test(ua)&&(!/Macintosh/i.test(ua)||touchPoints>0);
  return globalThis.matchMedia?.('(pointer: coarse)').matches===true
    ||/(?:Android|iPhone|iPad|iPod|Mobile|BiliHarmony|HarmonyOS|OpenHarmony)/i.test(ua)
    ||mobileBili
    ||(touchPoints>0&&/Macintosh/i.test(ua));
}
export const assetManifestName=()=>mobileDevice()?'asset-manifest-mobile.json':'asset-manifest.json';
