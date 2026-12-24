import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

self.onmessage = async ({ data: { id, indices, vertices } }) => {
  try {
    await MeshoptSimplifier.ready;
    // Preserve material seams and small components, trading mesh size for
    // a bounded relative error where a gun cannot reach the target.
    const [reduced] = MeshoptSimplifier.simplify(indices, vertices, 3, 4200 * 3, 0.01);
    self.postMessage({ id, indices: reduced }, [reduced.buffer]);
  } catch {
    self.postMessage({ id });
  }
};
