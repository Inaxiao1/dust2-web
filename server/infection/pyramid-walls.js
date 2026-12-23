// The supplied GLB omits the backs of several solid brushes. Trace the actual floor
// edges, not the decorative Vault. Endpoints run clockwise around playable space in XZ.
export function pyramidWalls() {
  const walls = [];
  const stone = 'ashlar_10',
    base = 'granite_19',
    frieze = 'band_20';
  function panel(a, b, low, high, material = stone, tile = 3.6, shade = 0.33) {
    walls.push({ from: a, to: b, low, high, material, tile, shade });
  }
  function enclosure(points) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      panel(a, b, -1.45, 0.65, base, 3.6, 0.24);
      panel(a, b, 0.65, 4.1);
      panel(a, b, 4.1, 5.6, frieze, 1.5, 0.32);
      panel(a, b, 5.6, 12.1);
      panel(a, b, 12.1, 13.2, frieze, 1.1, 0.26);
      panel(a, b, 13.2, 22, stone, 3.6, 0.27);
    }
  }

  // East gallery and the back of the southern dais. Keep the whole passage open.
  enclosure([
    [24.575, 13.3],
    [24.575, 13.525],
    [26.675, 13.525],
    [26.675, 50.375],
    [4.65, 50.375],
    [4.65, 50.71],
    [-11.275, 50.71],
    [-11.275, 50.375],
    [-21.9, 50.375],
    [-21.9, 47.45],
  ]);
  panel([21.475, 45.35], [21.475, 25.825], 0, 3.8, frieze, 3.8, 0.24);
  panel([17.85, 45.35], [21.475, 45.35], 0, 3.8, frieze, 3.8, 0.24);
  panel([17.85, 47.45], [17.85, 45.35], 0, 16.25);
  panel([17.85, 45.35], [17.85, 44.9], 3.8, 16.25);
  panel([4.65, 47.45], [17.85, 47.45], 0, 16.25);
  panel([-21.9, 47.45], [-11.275, 47.45], 0, 16.25);
  panel([4.65, 50.375], [4.65, 47.45], 0, 5.175);
  panel([-11.275, 47.45], [-11.275, 50.375], 0, 5.175);

  // North recesses: the floor stops at the back and sides of the arch supports.
  enclosure([
    [-26.56, -30.8],
    [-26.56, -47.125],
    [26.45, -47.125],
    [26.45, -33.65],
  ]);
  for (const [left, right] of [
    [-14.935, -7.975],
    [1.375, 8.31],
    [19.475, 24.575],
  ]) {
    panel([left, -47.125], [left, -32.25], 0, 15.32);
    panel([right, -32.25], [right, -47.125], 0, 15.32);
    panel([left, -32.27], [right, -32.27], 0, 3.85);
  }
  // Side alcove and recessed service channel. Leave the entry and gate clear.
  enclosure([
    [26.45, -20.2],
    [33.4, -20.2],
    [33.4, -4.575],
    [26.45, -4.575],
  ]);
  panel([33.4, 10.05], [26.45, 10.05], -1.375, 5.1);
  panel([33.4, 7.725], [33.4, 10.05], -1.375, 5.1);
  // Backstops behind the west walkway, clear of both landings.
  panel([-38.65, 0.3], [-38.65, -4.375], 0, 14);
  panel([-33.05, 41.21], [-33.05, 21.2], 0, 2.8);
  panel([-29.35, 21.2], [-29.35, 37.5], 0, 2.8);
  panel([-29.35, 41.21], [-33.05, 41.21], 0, 5.175);
  panel([-33.05, 22.65], [-33.525, 22.65], 0, 2.8);
  panel([-28.875, 22.65], [-29.35, 22.65], 0, 2.8);
  return walls;
}
