import { BufferAttribute, BufferGeometry } from 'three';

// One reduced index buffer per source mesh, shared by all held instances.
// Never transfer the source buffers or modify a first-person asset. A blocked
// worker, a mixed-material mesh or an unavailable model keeps the cheap prop.
export class RemoteWeaponGeometry {
  constructor(createWorker) {
    this.createWorker = createWorker;
    this.results = new Map();
    this.jobs = new Map();
    this.attached = new WeakSet();
    this.serial = 0;
    this.disabled = false;
  }
  apply(visual) {
    if (this.attached.has(visual)) return true;
    let ready = true;
    const swaps = [];
    visual.traverse((obj) => {
      if (!obj.isMesh) return;
      const source = obj.geometry;
      if (!source.index || source.index.count <= 18000) return;
      let rec = this.results.get(source);
      if (!rec && !this.disabled) rec = this.prepare(source);
      if (!rec?.geometry) ready = false;
      else swaps.push([obj, rec.geometry]);
    });
    if (!ready) return false;
    for (const [mesh, geometry] of swaps) mesh.geometry = geometry;
    this.attached.add(visual);
    return true;
  }
  prepare(source) {
    const id = ++this.serial;
    const release = () => {
      if (this.jobs.delete(id) && !this.jobs.size) this.stopWorker(false);
      this.results.delete(source);
      source.removeEventListener('dispose', release);
      record.geometry?.dispose();
    };
    const record = { release };
    source.addEventListener('dispose', release);
    this.results.set(source, record);
    if (source.groups.length > 1 || source.morphAttributes.position) return record;
    try {
      if (!this.worker) {
        const worker = (this.worker = this.createWorker());
        worker.onmessage = ({ data }) => {
          if (this.worker === worker) this.receive(data);
        };
        worker.onmessageerror = worker.onerror = (event) => {
          event.preventDefault();
          if (this.worker !== worker) return;
          this.stopWorker(true);
        };
      }
      const pos = source.attributes.position;
      const vertices = new Float32Array(pos.count * 3);
      if (pos.array instanceof Float32Array && !pos.isInterleavedBufferAttribute) vertices.set(pos.array);
      else
        for (let i = 0; i < pos.count; i++) {
          vertices[i * 3] = pos.getX(i);
          vertices[i * 3 + 1] = pos.getY(i);
          vertices[i * 3 + 2] = pos.getZ(i);
        }
      const indices = source.index.array.slice();
      this.jobs.set(id, source);
      this.worker.postMessage({ id, indices, vertices }, [indices.buffer, vertices.buffer]);
    } catch {
      this.stopWorker(true);
    }
    return record;
  }
  receive({ id, indices }) {
    const source = this.jobs.get(id);
    this.jobs.delete(id);
    if (!this.jobs.size) this.stopWorker(false);
    const record = this.results.get(source);
    if (!record || !indices?.length || indices.length >= source.index.count) return;
    const geometry = new BufferGeometry();
    for (const [name, attr] of Object.entries(source.attributes)) geometry.setAttribute(name, attr);
    geometry.setIndex(new BufferAttribute(indices, 1));
    record.geometry = geometry;
  }
  stopWorker(disable) {
    if (disable) this.disabled = true;
    this.worker?.terminate();
    this.worker = null;
    this.jobs.clear();
  }
  dispose() {
    this.stopWorker(true);
    for (const rec of this.results.values()) rec.release();
  }
}
