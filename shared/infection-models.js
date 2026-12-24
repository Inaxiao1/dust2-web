// Names supplied by the local model pack. The role catalogue references these by key.
export const infectionModels = Object.freeze({
  alpha: 'Terminator_Tank',
  carrier: 'Ghost_Hunter',
});

export function infectionModelPath(role, view) {
  if (
    typeof role !== 'string' ||
    !Object.hasOwn(infectionModels, role) ||
    !['first', 'third'].includes(view)
  ) {
    throw new RangeError('Invalid infected role or perspective');
  }
  return infectionModels[role] + '/' + (view === 'first' ? 'FirstPerson' : 'ThirdPerson') + '.glb';
}
