/** Extract the stable Bilibili Toy app root pathname from a versioned Toy directory,
 * e.g. `/toy/anytime-cs/v123/` -> `/toy/anytime-cs/`, or
 * `/bfs/static/toy/app/anytime-cs/rev9/` -> `/bfs/static/toy/app/anytime-cs/`. */
export function toyAppRootPathname(pathname) {
 const match=/^(\/(?:bfs\/static\/)?toy\/(?:app\/)?[^/]+\/)[^/]+\/$/.exec(String(pathname||''));
 return match?match[1]:null;
}

/** Public maps & versioned Toy static releases reuse a stable root SHA cache without
 * merging private or installed-client storage. Resource URLs remain relative to their document. */
export function publicPoolAssetCacheBase(pageURL,{installed=false}={}) {
 const directory=new URL('.',pageURL);
 if(!installed){
  if(['/','/perf/','/play/de_dust2/','/play/de_mirage/'].includes(directory.pathname)
    ||/^\/perf\/(?:quality\/)?play\/de_[a-z0-9_]+\/$/.test(directory.pathname)){
   return new URL('/',directory);
  }
  const toyRoot=toyAppRootPathname(directory.pathname);
  if(toyRoot)return new URL(toyRoot,directory);
 }
 return directory;
}
