// Estructuras comunes del visor 3D.
export interface MaterialData {
  name?: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  baseColorTexture?: TextureRef;
  doubleSided?: boolean;
}

/** Referencia a una imagen: URL (krea://, data:, blob:) o bytes con su tipo MIME. */
export type TextureRef = { url: string } | { bytes: Uint8Array; mime: string };

export interface MeshData {
  name?: string;
  positions: Float32Array; // ya en coordenadas del mundo
  normals: Float32Array | null;
  uvs: Float32Array | null;
  colors: Float32Array | null; // RGB por vértice (0..1)
  indices: Uint32Array | null;
  material: MaterialData;
}

export interface SceneData {
  meshes: MeshData[];
  warnings: string[];
  format: string;
}

export interface SceneStats {
  meshes: number;
  vertices: number;
  triangles: number;
  size: [number, number, number];
}

export const DEFAULT_MATERIAL = (): MaterialData => ({ baseColor: [0.8, 0.8, 0.82, 1], metallic: 0, roughness: 0.7 });

/** Normales planas/suaves por triángulo cuando el archivo no las trae. */
export function computeNormals(pos: Float32Array, idx: Uint32Array | null): Float32Array {
  const n = new Float32Array(pos.length);
  const tri = idx ? idx.length / 3 : pos.length / 9;
  for (let t = 0; t < tri; t++) {
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const e1 = [pos[b * 3] - ax, pos[b * 3 + 1] - ay, pos[b * 3 + 2] - az];
    const e2 = [pos[c * 3] - ax, pos[c * 3 + 1] - ay, pos[c * 3 + 2] - az];
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    for (const v of [a, b, c]) {
      n[v * 3] += nx;
      n[v * 3 + 1] += ny;
      n[v * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l;
    n[i + 1] /= l;
    n[i + 2] /= l;
  }
  return n;
}

export function sceneStats(scene: SceneData): SceneStats {
  let v = 0, t = 0;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of scene.meshes) {
    const count = m.positions.length / 3;
    v += count;
    t += (m.indices ? m.indices.length : count) / 3;
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const x = m.positions[i + k];
        if (x < min[k]) min[k] = x;
        if (x > max[k]) max[k] = x;
      }
  }
  const size = (v ? [max[0] - min[0], max[1] - min[1], max[2] - min[2]] : [0, 0, 0]) as [number, number, number];
  return { meshes: scene.meshes.length, vertices: v, triangles: Math.round(t), size };
}

export function bounds(scene: SceneData): { center: [number, number, number]; radius: number } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of scene.meshes)
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const x = m.positions[i + k];
        if (x < min[k]) min[k] = x;
        if (x > max[k]) max[k] = x;
      }
  if (!Number.isFinite(min[0])) return { center: [0, 0, 0], radius: 1 };
  const center: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
  return { center, radius };
}
