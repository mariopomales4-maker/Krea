// Cargadores mínimos y sin dependencias para la vista previa: glTF 2.0 (.gltf/.glb), OBJ (+MTL), STL y PLY.
// No pretenden cubrir cada extensión de cada formato: lo no compatible se informa en `warnings`
// o con un error claro, nunca se simula.
import { computeNormals, DEFAULT_MATERIAL, type MaterialData, type MeshData, type SceneData, type TextureRef } from './types';
import { fromTRS, identity, multiply, normalMatrix, type Mat4 } from './math';

/** Obtiene un archivo relacionado (p. ej. .bin o texturas) a partir de una ruta relativa al modelo. */
export interface Resolver {
  url(rel: string): string;
  buffer(rel: string): Promise<ArrayBuffer>;
  text(rel: string): Promise<string>;
}

export class UnsupportedModelError extends Error {}

// ---------------------------------------------------------------------------
// glTF 2.0
// ---------------------------------------------------------------------------

interface Gltf {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; name?: string }[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; material?: number; mode?: number }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; sparse?: unknown }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers?: { uri?: string; byteLength: number }[];
  materials?: {
    name?: string;
    doubleSided?: boolean;
    pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number }; metallicFactor?: number; roughnessFactor?: number };
  }[];
  textures?: { source?: number }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string }[];
  extensionsRequired?: string[];
  extensionsUsed?: string[];
}

const COMP_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const SUPPORTED_REQUIRED = new Set(['KHR_materials_unlit', 'KHR_texture_transform', 'KHR_mesh_quantization']);

function decodeDataUri(uri: string): ArrayBuffer {
  const comma = uri.indexOf(',');
  const bin = atob(uri.slice(comma + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function loadGltf(json: Gltf, glbBin: ArrayBuffer | null, res: Resolver): Promise<SceneData> {
  const warnings: string[] = [];
  if (!json.asset?.version?.startsWith('2')) throw new UnsupportedModelError('Solo se admite glTF 2.0');
  const unsupported = (json.extensionsRequired ?? []).filter((e) => !SUPPORTED_REQUIRED.has(e));
  if (unsupported.length) {
    throw new UnsupportedModelError(
      `El modelo requiere extensiones que el visor de Krea no decodifica: ${unsupported.join(', ')}` +
        (unsupported.some((e) => /draco|meshopt/i.test(e)) ? ' (geometría comprimida).' : '.'),
    );
  }
  const buffers: ArrayBuffer[] = [];
  for (const [i, b] of (json.buffers ?? []).entries()) {
    if (!b.uri) {
      if (!glbBin) throw new UnsupportedModelError('Falta el bloque binario del GLB');
      buffers[i] = glbBin;
    } else if (b.uri.startsWith('data:')) buffers[i] = decodeDataUri(b.uri);
    else {
      try {
        buffers[i] = await res.buffer(decodeURIComponent(b.uri));
      } catch {
        throw new UnsupportedModelError(`No se encontró el archivo de datos "${b.uri}" junto al modelo`);
      }
    }
  }

  const readAccessor = (index: number): { data: Float32Array | Uint32Array; size: number } => {
    const acc = json.accessors![index];
    const size = TYPE_SIZE[acc.type];
    const out = acc.componentType === 5125 || (acc.componentType === 5123 && size === 1) || (acc.componentType === 5121 && size === 1 && !acc.normalized)
      ? new Uint32Array(acc.count * size)
      : new Float32Array(acc.count * size);
    if (acc.sparse) warnings.push('Accesores "sparse" no compatibles: algunas posiciones pueden ser incorrectas');
    if (acc.bufferView === undefined) return { data: out, size };
    const view = json.bufferViews![acc.bufferView];
    const buf = buffers[view.buffer];
    const compSize = COMP_SIZE[acc.componentType];
    const stride = view.byteStride || compSize * size;
    const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const dv = new DataView(buf);
    const norm = acc.normalized;
    for (let i = 0; i < acc.count; i++) {
      for (let k = 0; k < size; k++) {
        const o = base + i * stride + k * compSize;
        let v: number;
        switch (acc.componentType) {
          case 5126: v = dv.getFloat32(o, true); break;
          case 5125: v = dv.getUint32(o, true); break;
          case 5123: v = dv.getUint16(o, true); if (norm) v /= 65535; break;
          case 5122: v = dv.getInt16(o, true); if (norm) v = Math.max(v / 32767, -1); break;
          case 5121: v = dv.getUint8(o); if (norm) v /= 255; break;
          case 5120: v = dv.getInt8(o); if (norm) v = Math.max(v / 127, -1); break;
          default: v = 0;
        }
        out[i * size + k] = v;
      }
    }
    return { data: out, size };
  };

  const textureRef = (texIndex: number): TextureRef | undefined => {
    const src = json.textures?.[texIndex]?.source;
    const img = src !== undefined ? json.images?.[src] : undefined;
    if (!img) return undefined;
    if (img.bufferView !== undefined) {
      const v = json.bufferViews![img.bufferView];
      return { bytes: new Uint8Array(buffers[v.buffer], v.byteOffset ?? 0, v.byteLength), mime: img.mimeType ?? 'image/png' };
    }
    if (img.uri) return { url: img.uri.startsWith('data:') ? img.uri : res.url(decodeURIComponent(img.uri)) };
    return undefined;
  };

  const materials: MaterialData[] = (json.materials ?? []).map((m) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const f = pbr.baseColorFactor ?? [1, 1, 1, 1];
    return {
      name: m.name,
      baseColor: [f[0], f[1], f[2], f[3] ?? 1],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      baseColorTexture: pbr.baseColorTexture ? textureRef(pbr.baseColorTexture.index) : undefined,
      doubleSided: m.doubleSided,
    };
  });

  const meshes: MeshData[] = [];
  let skippedModes = 0;
  const visit = (nodeIndex: number, parent: Mat4, depth: number) => {
    if (depth > 64) return;
    const node = json.nodes?.[nodeIndex];
    if (!node) return;
    const local = node.matrix ? new Float32Array(node.matrix) : fromTRS(node.translation, node.rotation, node.scale);
    const world = multiply(parent, local);
    if (node.mesh !== undefined) {
      const nm = normalMatrix(world);
      for (const prim of json.meshes?.[node.mesh]?.primitives ?? []) {
        if ((prim.mode ?? 4) !== 4) {
          skippedModes++;
          continue;
        }
        if (prim.attributes.POSITION === undefined) continue;
        const p = readAccessor(prim.attributes.POSITION).data as Float32Array;
        const positions = new Float32Array(p.length);
        for (let i = 0; i < p.length; i += 3) {
          const x = p[i], y = p[i + 1], z = p[i + 2];
          positions[i] = world[0] * x + world[4] * y + world[8] * z + world[12];
          positions[i + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
          positions[i + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
        }
        let normals: Float32Array | null = null;
        if (prim.attributes.NORMAL !== undefined) {
          const n = readAccessor(prim.attributes.NORMAL).data as Float32Array;
          normals = new Float32Array(n.length);
          for (let i = 0; i < n.length; i += 3) {
            const x = n[i], y = n[i + 1], z = n[i + 2];
            const nx = nm[0] * x + nm[3] * y + nm[6] * z, ny = nm[1] * x + nm[4] * y + nm[7] * z, nz = nm[2] * x + nm[5] * y + nm[8] * z;
            const l = Math.hypot(nx, ny, nz) || 1;
            normals[i] = nx / l;
            normals[i + 1] = ny / l;
            normals[i + 2] = nz / l;
          }
        }
        const uvs = prim.attributes.TEXCOORD_0 !== undefined ? Float32Array.from(readAccessor(prim.attributes.TEXCOORD_0).data) : null;
        let colors: Float32Array | null = null;
        if (prim.attributes.COLOR_0 !== undefined) {
          const c = readAccessor(prim.attributes.COLOR_0);
          colors = new Float32Array((c.data.length / c.size) * 3);
          for (let i = 0, j = 0; i < c.data.length; i += c.size, j += 3) {
            colors[j] = c.data[i];
            colors[j + 1] = c.data[i + 1];
            colors[j + 2] = c.data[i + 2];
          }
        }
        const indices = prim.indices !== undefined ? Uint32Array.from(readAccessor(prim.indices).data) : null;
        // Un determinante negativo (escala espejada) invierte el orden de los triángulos.
        const det =
          world[0] * (world[5] * world[10] - world[6] * world[9]) -
          world[4] * (world[1] * world[10] - world[2] * world[9]) +
          world[8] * (world[1] * world[6] - world[2] * world[5]);
        const material = prim.material !== undefined ? materials[prim.material] ?? DEFAULT_MATERIAL() : DEFAULT_MATERIAL();
        meshes.push({
          name: json.meshes?.[node.mesh]?.name ?? node.name,
          positions,
          normals: normals ?? computeNormals(positions, indices),
          uvs,
          colors,
          indices,
          material: det < 0 ? { ...material, doubleSided: true } : material,
        });
      }
    }
    for (const c of node.children ?? []) visit(c, world, depth + 1);
  };
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes ?? []).map((_, i) => i);
  for (const r of roots) visit(r, identity(), 0);
  if (skippedModes) warnings.push(`${skippedModes} primitiva(s) de líneas o puntos no se muestran`);
  if (!meshes.length) throw new UnsupportedModelError('El archivo no contiene mallas de triángulos visibles');
  return { meshes, warnings, format: 'glTF 2.0' };
}

export async function parseGlb(buffer: ArrayBuffer, res: Resolver): Promise<SceneData> {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new UnsupportedModelError('No es un archivo GLB válido');
  if (dv.getUint32(4, true) !== 2) throw new UnsupportedModelError('Solo se admite GLB versión 2');
  let offset = 12;
  let json: Gltf | null = null;
  let bin: ArrayBuffer | null = null;
  while (offset + 8 <= buffer.byteLength) {
    const len = dv.getUint32(offset, true);
    const type = dv.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, len))) as Gltf;
    else if (type === 0x004e4942) bin = buffer.slice(start, start + len);
    offset = start + len;
  }
  if (!json) throw new UnsupportedModelError('El GLB no contiene JSON');
  const scene = await loadGltf(json, bin, res);
  scene.format = 'GLB (glTF binario)';
  return scene;
}

// ---------------------------------------------------------------------------
// OBJ + MTL
// ---------------------------------------------------------------------------

function parseMtl(text: string, res: Resolver, mtlRel: string): Map<string, MaterialData> {
  const out = new Map<string, MaterialData>();
  let cur: MaterialData | null = null;
  const dir = mtlRel.includes('/') ? mtlRel.slice(0, mtlRel.lastIndexOf('/') + 1) : '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === 'newmtl') {
      cur = { ...DEFAULT_MATERIAL(), name: rest.join(' ') };
      out.set(cur.name!, cur);
    } else if (!cur) continue;
    else if (key === 'Kd') cur.baseColor = [Number(rest[0]), Number(rest[1]), Number(rest[2]), cur.baseColor[3]];
    else if (key === 'd') cur.baseColor[3] = Number(rest[0]);
    else if (key === 'Tr') cur.baseColor[3] = 1 - Number(rest[0]);
    else if (key === 'Pr') cur.roughness = Number(rest[0]);
    else if (key === 'Pm') cur.metallic = Number(rest[0]);
    else if (key === 'map_Kd') {
      const file = rest.filter((t, i) => !(t.startsWith('-') || (i > 0 && rest[i - 1].startsWith('-')))).join(' ') || rest[rest.length - 1];
      cur.baseColorTexture = { url: res.url(dir + file.replace(/\\/g, '/')) };
    }
  }
  return out;
}

export async function parseObj(text: string, res: Resolver): Promise<SceneData> {
  const warnings: string[] = [];
  const v: number[] = [], vt: number[] = [], vn: number[] = [], vc: number[] = [];
  let materials = new Map<string, MaterialData>();
  const groups = new Map<string, { pos: number[]; uv: number[]; nor: number[]; col: number[]; hasUv: boolean; hasNor: boolean }>();
  let curMat = '';
  const group = () => {
    let g = groups.get(curMat);
    if (!g) {
      g = { pos: [], uv: [], nor: [], col: [], hasUv: true, hasNor: true };
      groups.set(curMat, g);
    }
    return g;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    switch (parts[0]) {
      case 'v':
        v.push(+parts[1], +parts[2], +parts[3]);
        if (parts.length >= 7) vc.push(+parts[4], +parts[5], +parts[6]);
        break;
      case 'vt':
        vt.push(+parts[1], +(parts[2] ?? 0));
        break;
      case 'vn':
        vn.push(+parts[1], +parts[2], +parts[3]);
        break;
      case 'usemtl':
        curMat = parts.slice(1).join(' ');
        break;
      case 'mtllib': {
        const rel = parts.slice(1).join(' ');
        try {
          const loaded = parseMtl(await res.text(rel), res, rel);
          materials = new Map([...materials, ...loaded]);
        } catch {
          warnings.push(`No se encontró el material "${rel}"; se usa un color neutro`);
        }
        break;
      }
      case 'f': {
        const g = group();
        const verts = parts.slice(1).map((p) => {
          const [a, b, c] = p.split('/');
          const fix = (i: string | undefined, len: number) => {
            if (!i) return -1;
            const n = parseInt(i, 10);
            return n < 0 ? len + n : n - 1;
          };
          return [fix(a, v.length / 3), fix(b, vt.length / 2), fix(c, vn.length / 3)];
        });
        for (let k = 1; k + 1 < verts.length; k++) {
          for (const [pi, ti, ni] of [verts[0], verts[k], verts[k + 1]]) {
            g.pos.push(v[pi * 3], v[pi * 3 + 1], v[pi * 3 + 2]);
            if (vc.length) g.col.push(vc[pi * 3], vc[pi * 3 + 1], vc[pi * 3 + 2]);
            if (ti >= 0) g.uv.push(vt[ti * 2], vt[ti * 2 + 1]);
            else g.hasUv = false;
            if (ni >= 0) g.nor.push(vn[ni * 3], vn[ni * 3 + 1], vn[ni * 3 + 2]);
            else g.hasNor = false;
          }
        }
        break;
      }
    }
  }
  const meshes: MeshData[] = [];
  for (const [name, g] of groups) {
    if (!g.pos.length) continue;
    const positions = new Float32Array(g.pos);
    meshes.push({
      name: name || undefined,
      positions,
      normals: g.hasNor && g.nor.length === g.pos.length ? new Float32Array(g.nor) : computeNormals(positions, null),
      uvs: g.hasUv && g.uv.length * 3 === g.pos.length * 2 ? new Float32Array(g.uv) : null,
      colors: g.col.length === g.pos.length ? new Float32Array(g.col) : null,
      indices: null,
      material: materials.get(name) ?? DEFAULT_MATERIAL(),
    });
  }
  if (!meshes.length) throw new UnsupportedModelError('El OBJ no contiene caras');
  return { meshes, warnings, format: 'Wavefront OBJ' };
}

// ---------------------------------------------------------------------------
// STL
// ---------------------------------------------------------------------------

export function parseStl(buffer: ArrayBuffer): SceneData {
  const dv = new DataView(buffer);
  const isBinary = buffer.byteLength >= 84 && 84 + dv.getUint32(80, true) * 50 === buffer.byteLength;
  let positions: Float32Array;
  if (isBinary) {
    const n = dv.getUint32(80, true);
    positions = new Float32Array(n * 9);
    for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) positions[t * 9 + k] = dv.getFloat32(84 + t * 50 + 12 + k * 4, true);
  } else {
    const text = new TextDecoder().decode(buffer);
    const nums: number[] = [];
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    for (let m = re.exec(text); m; m = re.exec(text)) nums.push(+m[1], +m[2], +m[3]);
    if (!nums.length) throw new UnsupportedModelError('El STL no contiene triángulos');
    positions = new Float32Array(nums);
  }
  // STL suele usar Z hacia arriba (impresión 3D): se rota para verlo de pie.
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1];
    positions[i + 1] = positions[i + 2];
    positions[i + 2] = -y;
  }
  return {
    meshes: [{ positions, normals: computeNormals(positions, null), uvs: null, colors: null, indices: null, material: { ...DEFAULT_MATERIAL(), baseColor: [0.75, 0.78, 0.85, 1], roughness: 0.5 } }],
    warnings: ['STL no guarda colores ni texturas; se muestra en gris'],
    format: isBinary ? 'STL binario' : 'STL ASCII',
  };
}

// ---------------------------------------------------------------------------
// PLY
// ---------------------------------------------------------------------------

export function parsePly(buffer: ArrayBuffer): SceneData {
  const bytes = new Uint8Array(buffer);
  const headerEnd = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 65536))).indexOf('end_header');
  if (headerEnd < 0) throw new UnsupportedModelError('No es un archivo PLY válido');
  const headerText = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  let bodyStart = headerEnd + 'end_header'.length;
  while (bodyStart < bytes.length && bytes[bodyStart] !== 10) bodyStart++;
  bodyStart++;
  const lines = headerText.split(/\r?\n/).map((l) => l.trim());
  const format = lines.find((l) => l.startsWith('format'))?.split(/\s+/)[1] ?? 'ascii';
  if (format === 'binary_big_endian') throw new UnsupportedModelError('PLY binario big-endian no compatible');
  interface Prop { name: string; type: string; list?: { count: string; item: string } }
  const elements: { name: string; count: number; props: Prop[] }[] = [];
  for (const l of lines) {
    const p = l.split(/\s+/);
    if (p[0] === 'element') elements.push({ name: p[1], count: +p[2], props: [] });
    else if (p[0] === 'property' && elements.length) {
      if (p[1] === 'list') elements[elements.length - 1].props.push({ name: p[4], type: p[3], list: { count: p[2], item: p[3] } });
      else elements[elements.length - 1].props.push({ name: p[2], type: p[1] });
    }
  }
  const SIZES: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
  const dv = new DataView(buffer);
  let off = bodyStart;
  const tokens = format === 'ascii' ? new TextDecoder().decode(bytes.subarray(bodyStart)).split(/\s+/).filter(Boolean) : [];
  let ti = 0;
  const read = (type: string): number => {
    if (format === 'ascii') return Number(tokens[ti++]);
    let v: number;
    switch (type) {
      case 'char': case 'int8': v = dv.getInt8(off); break;
      case 'uchar': case 'uint8': v = dv.getUint8(off); break;
      case 'short': case 'int16': v = dv.getInt16(off, true); break;
      case 'ushort': case 'uint16': v = dv.getUint16(off, true); break;
      case 'int': case 'int32': v = dv.getInt32(off, true); break;
      case 'uint': case 'uint32': v = dv.getUint32(off, true); break;
      case 'float': case 'float32': v = dv.getFloat32(off, true); break;
      default: v = dv.getFloat64(off, true);
    }
    off += SIZES[type] ?? 4;
    return v;
  };
  const vx: number[] = [], vnm: number[] = [], vcol: number[] = [], vuv: number[] = [], faces: number[] = [];
  let hasN = false, hasC = false, hasUv = false;
  for (const el of elements) {
    for (let i = 0; i < el.count; i++) {
      const rec: Record<string, number> = {};
      for (const p of el.props) {
        if (p.list) {
          const n = read(p.list.count);
          const items: number[] = [];
          for (let k = 0; k < n; k++) items.push(read(p.list.item));
          if (el.name === 'face') for (let k = 1; k + 1 < items.length; k++) faces.push(items[0], items[k], items[k + 1]);
        } else rec[p.name] = read(p.type);
      }
      if (el.name === 'vertex') {
        vx.push(rec.x ?? 0, rec.y ?? 0, rec.z ?? 0);
        if ('nx' in rec) {
          hasN = true;
          vnm.push(rec.nx, rec.ny, rec.nz);
        }
        if ('red' in rec) {
          hasC = true;
          const div = (el.props.find((p) => p.name === 'red')?.type ?? 'uchar').includes('float') ? 1 : 255;
          vcol.push(rec.red / div, rec.green / div, rec.blue / div);
        }
        const u = rec.s ?? rec.u ?? rec.texture_u, w = rec.t ?? rec.v ?? rec.texture_v;
        if (u !== undefined && w !== undefined) {
          hasUv = true;
          vuv.push(u, w);
        }
      }
    }
  }
  const positions = new Float32Array(vx);
  const indices = faces.length ? new Uint32Array(faces) : null;
  if (!indices) throw new UnsupportedModelError('El PLY solo contiene puntos (nube de puntos): el visor solo muestra superficies');
  return {
    meshes: [{ positions, normals: hasN ? new Float32Array(vnm) : computeNormals(positions, indices), uvs: hasUv ? new Float32Array(vuv) : null, colors: hasC ? new Float32Array(vcol) : null, indices, material: DEFAULT_MATERIAL() }],
    warnings: [],
    format: `PLY ${format === 'ascii' ? 'ASCII' : 'binario'}`,
  };
}

/** Punto de entrada: elige el cargador según la extensión. */
export async function loadModel(ext: string, fetchMain: () => Promise<ArrayBuffer>, res: Resolver): Promise<SceneData> {
  const buf = await fetchMain();
  switch (ext.toLowerCase()) {
    case 'glb':
      return parseGlb(buf, res);
    case 'gltf':
      return loadGltf(JSON.parse(new TextDecoder().decode(buf)) as Gltf, null, res);
    case 'obj':
      return parseObj(new TextDecoder().decode(buf), res);
    case 'stl':
      return parseStl(buf);
    case 'ply':
      return parsePly(buf);
    default:
      throw new UnsupportedModelError(`El formato .${ext} no tiene vista previa en Krea`);
  }
}
