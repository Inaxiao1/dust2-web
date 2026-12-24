// Coordinates are feet (metres). Each slot is a separate firing position, also
// the capacity limit of a post. The watch point is used until an enemy is seen.
export const pyramidDefense = {
  posts: [
    {
      id: 'cage',
      watch: [25.95, -1.375, 7.45],
      slots: [
        [27.3, -1.375, 5.1],
        [28.6, -1.375, 4.2],
        [26.7, -1.375, 3.5],
      ],
    },
    {
      id: 'west-deck',
      watch: [-11, 0, 10],
      slots: [
        [-13.4, 3.7, 13],
        [-12, 3.7, 14.2],
        [-10, 3.7, 12.8],
        [-13.6, 3.7, 15.9],
      ],
    },
    {
      id: 'east-deck',
      watch: [5.5, 0, 10],
      slots: [
        [6.9, 3.7, 13.2],
        [4, 3.7, 12.8],
        [6.6, 3.7, 15.4],
        [2.4, 3.7, 13.6],
      ],
    },
    {
      id: 'balcony',
      watch: [-3, 0, 39],
      slots: [
        [3, 5.175, 44.5],
        [-9, 5.175, 44.5],
        [-2, 5.175, 44.5],
        [0, 5.175, 45.1],
      ],
    },
    {
      id: 'west-steps',
      watch: [-31, 0, 14],
      slots: [
        [-31.5, 2.8, 20.2],
        [-30, 2.8, 22.6],
        [-32.3, 2.8, 24.6],
      ],
    },
    {
      id: 'crates',
      watch: [-17, 2.8, -6],
      slots: [
        [-20.6, 5.6, -3.3],
        [-20.5, 5.6, 0.7],
        [-19.8, 5.6, -1.5],
      ],
    },
  ],
  // Explicit transitions where a regular grid cannot sample the opening or stairs.
  passages: [
    // The stacked crates lead to the suspended bridge. Both rear pads require a gap jump.
    {
      kind: 'hop',
      points: [
        [-12.6, 0, -14.65],
        [-10.95, 1.2, -14.65],
        [-9.75, 2.4, -14.65],
        [-8.55, 3.6, -14.65],
        [-9.7, 4.775, -17.15],
        [-8.4, 5.6, -19.65],
        [-6.2, 6.975, -20.65],
      ],
    },
    { kind: 'hop', points: [[-6, 6.975, -20.9], [-9.15, 6.975, -25.55]] },
    { kind: 'hop', points: [[2.7, 6.975, -20.9], [2.7, 6.975, -25.55]] },
    {
      kind: 'crawl',
      both: true,
      points: [
        [24, -1.375, 7.65],
        [25.96, -1.375, 7.65],
        [25.96, -1.375, 6.25],
        [26.4, -1.375, 5.6],
      ],
    },
    {
      kind: 'stairs',
      both: true,
      points: [
        [-31.2, 0, 13.6],
        [-31.2, 2.8, 18.8],
      ],
    },
    {
      kind: 'stairs',
      both: true,
      points: [
        [-31.2, 2.8, 26.4],
        [-31.2, 5.175, 34.8],
      ],
    },
    {
      kind: 'vault',
      both: true,
      points: [
        [9.6, 0, 40.5],
        [9.6, 1.4, 44],
      ],
    },
    {
      kind: 'vault',
      both: true,
      points: [
        [-16, 0, 40.5],
        [-16, 1.4, 44],
      ],
    },
    {
      kind: 'drop',
      points: [
        [0, 5.175, 44],
        [0, 0, 40.8],
      ],
    },
    {
      kind: 'stairs',
      both: true,
      points: [
        [9.6, 1.4, 44],
        [4, 5.175, 44],
      ],
    },
    {
      kind: 'stairs',
      both: true,
      points: [
        [-16, 1.4, 44],
        [-10.4, 5.175, 44],
      ],
    },
  ],
};
