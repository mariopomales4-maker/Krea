// Geometrías para la vista previa de materiales.
import type { MeshData } from './types';
import { DEFAULT_MATERIAL } from './types';

export function sphere(segments = 96, rings = 64): MeshData {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const v = r / rings, phi = v * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const u = s / segments, th = u * Math.PI * 2;
      const x = -Math.cos(th) * Math.sin(phi), y = Math.cos(phi), z = Math.sin(th) * Math.sin(phi);
      pos.push(x, y, z);
      nor.push(x, y, z);
      uv.push(u * 2, v); // la textura se repite 2 veces alrededor para no estirarse
    }
  }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s, b = a + segments + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  return mk(pos, nor, uv, idx);
}

export function plane(div = 160): MeshData {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let y = 0; y <= div; y++)
    for (let x = 0; x <= div; x++) {
      const u = x / div, v = y / div;
      pos.push((u - 0.5) * 2, 0, (v - 0.5) * 2);
      nor.push(0, 1, 0);
      uv.push(u, v);
    }
  for (let y = 0; y < div; y++)
    for (let x = 0; x < div; x++) {
      const a = y * (div + 1) + x, b = a + div + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  return mk(pos, nor, uv, idx);
}

export function cube(div = 48): MeshData {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  for (const [n, u, v] of faces) {
    const base = pos.length / 3;
    for (let y = 0; y <= div; y++)
      for (let x = 0; x <= div; x++) {
        const a = (x / div) * 2 - 1, b = (y / div) * 2 - 1;
        pos.push((n[0] + u[0] * a + v[0] * b) * 0.75, (n[1] + u[1] * a + v[1] * b) * 0.75, (n[2] + u[2] * a + v[2] * b) * 0.75);
        nor.push(...n);
        uv.push(x / div, y / div);
      }
    for (let y = 0; y < div; y++)
      for (let x = 0; x < div; x++) {
        const a = base + y * (div + 1) + x, b = a + div + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
  }
  return mk(pos, nor, uv, idx);
}

function mk(pos: number[], nor: number[], uv: number[], idx: number[]): MeshData {
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    uvs: new Float32Array(uv),
    colors: null,
    indices: new Uint32Array(idx),
    material: DEFAULT_MATERIAL(),
  };
}
