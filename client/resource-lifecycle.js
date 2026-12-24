/** SkeletonUtils.clone shares geometry/materials but creates instance skeletons.
 * Three.js uploads each skeleton's boneTexture separately; removing its mesh
 * from a scene does not dispose that GPU texture. Shared asset textures must
 * stay alive for the library and the other players that use them.
 */
export function disposeInstanceSkeletons(root, seen = new Set()) {
  root?.traverse(object => {
    const skeleton = object.isSkinnedMesh && object.skeleton;
    if (!skeleton || seen.has(skeleton)) return;
    seen.add(skeleton);
    skeleton.dispose();
  });
  return seen;
}

export function disposeInstanceAnimation(mixer, root) {
  if (!mixer) return;
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
}

// Use once for a source owned by this match, after all its clones have gone.
// A first-person rig may borrow the complete material from the third-person source.
export function disposeModelSource(root, borrowedMaterial) {
  if (!root) return;
  root.removeFromParent();
  const resources = disposeInstanceSkeletons(root);
  const images = new Set();
  function release(resource) {
    if (!resource || resources.has(resource)) return;
    resources.add(resource);
    resource.dispose();
  }
  root.traverse(object => {
    release(object.geometry);
    for (const material of [object.material].flat()) {
      if (!material || material === borrowedMaterial || resources.has(material)) continue;
      for (const value of Object.values(material)) {
        if (!value?.isTexture) continue;
        if (value.image?.close) images.add(value.image);
        release(value);
      }
      release(material);
    }
  });
  for (const image of images) image.close();
}
