import {Box3, BufferGeometry, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial, Triangle, Vector3} from 'three';
import {sourceBombSites} from '../shared/bomb-zones.js';
import {floorHeight,STAND_HEIGHT} from '../shared/physics.js';

function floorBrush(intervals) {
  const bounds = new Box3();
  const planes = [];
  for (const [x,y,z,min,max] of intervals) {
    // At the marked point a standing hull can reach from the floor up into
    // the trigger. Keep the horizontal boundary at the original brush edge.
    const low = min - Math.max(0,y * STAND_HEIGHT) - .001;
    const high = max - Math.min(0,y * STAND_HEIGHT) + .001;
    const normal = new Vector3(x,y,z);
    planes.push([normal,high],[normal.clone().negate(),-low]);
    if (x === 1 && y === 0 && z === 0) { bounds.min.x = low; bounds.max.x = high; }
    if (x === 0 && y === 1 && z === 0) { bounds.min.y = low; bounds.max.y = high; }
    if (x === 0 && y === 0 && z === 1) { bounds.min.z = low; bounds.max.z = high; }
  }
  return {bounds,planes};
}

function clipFloor(polygon, planes) {
  for (const [normal,limit] of planes) {
    if (!polygon.length) break;
    const clipped = [];
    let previous = polygon.at(-1);
    let previousDistance = normal.dot(previous) - limit;
    for (const point of polygon) {
      const distance = normal.dot(point) - limit;
      if ((distance > 0) !== (previousDistance > 0)) {
        clipped.push(previous.clone().lerp(point,previousDistance / (previousDistance - distance)));
      }
      if (distance <= 0) clipped.push(point);
      previous = point;
      previousDistance = distance;
    }
    polygon = clipped;
  }
  return polygon;
}

function canMarkSurface(material) {
  return material?.visible && material.depthWrite && !material.transparent && !material.alphaTest;
}

export function createBombSiteHighlights(map, mapRoot) {
  const group = new Group();
  group.name = 'Bombsite floor highlights';
  group.visible = false;
  const sites = sourceBombSites(map);
  if (!sites) return group;

  const material = new MeshBasicMaterial({
    color:0xf86a30, transparent:true, opacity:.25, toneMapped:false,
    depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-4,
  });
  const normal = new Vector3(), center = new Vector3();
  const meshBounds = new Box3(), localBounds = new Box3(), triangleBounds = new Box3();
  const worldToLocal = new Matrix4();
  const triangle = new Triangle(), corners = [triangle.a,triangle.b,triangle.c];
  for (const [site,{hulls}] of Object.entries(sites)) {
    const positions = [];
    const brushes = hulls.map(floorBrush);
    mapRoot.traverseVisible(mesh => {
      const geometry = mesh.geometry, attribute = geometry?.getAttribute('position');
      if (!mesh.isMesh || !attribute || mesh.userData.overlayAligned) return;
      const index = geometry.getIndex();
      const sections = Array.isArray(mesh.material)
        ? geometry.groups.filter(section => canMarkSurface(mesh.material[section.materialIndex]))
        : canMarkSurface(mesh.material) ? [{start:0,count:index?.count ?? attribute.count}] : [];
      if (!sections.length) return;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      meshBounds.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      const nearbyBrushes = brushes.filter(({bounds}) => bounds.intersectsBox(meshBounds));
      if (!nearbyBrushes.length) return;
      localBounds.makeEmpty();
      for (const {bounds} of nearbyBrushes) localBounds.union(bounds);
      localBounds.applyMatrix4(worldToLocal.copy(mesh.matrixWorld).invert());

      for (const {start,count} of sections) for (let offset=start; offset<start+count; offset+=3) {
        for (let corner=0; corner<3; corner++) {
          const vertex = index ? index.getX(offset+corner) : offset+corner;
          corners[corner].fromBufferAttribute(attribute,vertex);
        }
        if (!localBounds.intersectsBox(triangleBounds.setFromPoints(corners))) continue;
        for (const point of corners) point.applyMatrix4(mesh.matrixWorld);
        if (triangle.getNormal(normal).y < .7) continue;
        triangleBounds.setFromPoints(corners);
        for (const {bounds,planes} of nearbyBrushes) {
          if (!bounds.intersectsBox(triangleBounds)) continue;
          const polygon = clipFloor(corners,planes);
          if (polygon.length < 3) continue;
          center.set(0,0,0);
          for (const point of polygon) center.add(point);
          center.multiplyScalar(1/polygon.length);
          // Clip the visible floor itself so differences between the render and
          // collision meshes cannot leave floating polygons or holes in the tint.
          if (floorHeight(center.x,center.z,center.y+.10,.22) === null) continue;
          for (let i=1; i<polygon.length-1; i++) {
            for (const {x,y,z} of [polygon[0],polygon[i],polygon[i+1]]) positions.push(x,y+.002,z);
          }
        }
      }
    });
    if (!positions.length) continue;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry,material);
    mesh.name = `${site} bombsite floor highlight`;
    // The map's signs and smoke should composite over the floor tint.
    mesh.renderOrder = -1;
    mesh.raycast = () => {};
    group.add(mesh);
  }
  return group;
}
