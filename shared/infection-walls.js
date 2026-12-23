// The host BVH and the rendered wall must use the same endpoints and winding.
export function wallPositions({ from: [x, z], to: [u, v], low, high }) {
  return [x, low, z, u, low, v, u, high, v, x, low, z, u, high, v, x, high, z];
}
