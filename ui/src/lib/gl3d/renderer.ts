// Renderizador WebGL2 para la vista previa: iluminación PBR simplificada, mapas de material opcionales
// y cámara orbital (arrastrar = girar, rueda = zoom, clic derecho o Mayús = desplazar).
import { lookAt, multiply, perspective, type Vec3 } from './math';
import type { MeshData, SceneData, TextureRef } from './types';
import { bounds } from './types';

const VS = `#version 300 es
precision highp float;
in vec3 aPos; in vec3 aNor; in vec2 aUv; in vec3 aCol;
uniform mat4 uViewProj; uniform float uHasCol;
uniform sampler2D uDispMap; uniform float uDispScale; uniform float uUseDisp; uniform vec2 uUvScale;
out vec3 vPos; out vec3 vNor; out vec2 vUv; out vec3 vCol;
void main() {
  vec2 uv = aUv * uUvScale;
  vec3 p = aPos;
  if (uUseDisp > 0.5) p += aNor * (texture(uDispMap, uv).r - 0.5) * uDispScale;
  vPos = p; vNor = aNor; vUv = uv; vCol = uHasCol > 0.5 ? aCol : vec3(1.0);
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNor; in vec2 vUv; in vec3 vCol;
uniform vec3 uEye; uniform vec4 uBase; uniform float uMetal; uniform float uRough;
uniform sampler2D uBaseMap; uniform float uUseBase;
uniform sampler2D uNormalMap; uniform float uUseNormal; uniform float uNormalFlipY;
uniform sampler2D uRoughMap; uniform float uUseRough;
uniform sampler2D uMetalMap; uniform float uUseMetal;
uniform sampler2D uAoMap; uniform float uUseAo;
uniform sampler2D uPackedMap; uniform float uUsePacked;
uniform float uDoubleSided;
out vec4 outColor;
vec3 srgbToLinear(vec3 c) { return pow(c, vec3(2.2)); }
// Marco tangente a partir de derivadas (no requiere tangentes en la malla).
mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
  vec3 dp1 = dFdx(p), dp2 = dFdy(p); vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x; vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-12);
  return mat3(T * invmax, B * invmax, N);
}
void main() {
  vec3 N = normalize(vNor);
  vec3 V = normalize(uEye - vPos);
  if (uDoubleSided > 0.5 && dot(N, V) < 0.0) N = -N;
  if (uUseNormal > 0.5) {
    vec3 t = texture(uNormalMap, vUv).xyz * 2.0 - 1.0;
    t.y *= uNormalFlipY;
    N = normalize(cotangentFrame(N, vPos, vUv) * t);
  }
  vec4 base = uBase * vec4(srgbToLinear(vCol), 1.0);
  if (uUseBase > 0.5) { vec4 t = texture(uBaseMap, vUv); base *= vec4(srgbToLinear(t.rgb), t.a); }
  if (base.a < 0.05) discard;
  float rough = uRough, metal = uMetal, ao = 1.0;
  if (uUsePacked > 0.5) { vec3 p = texture(uPackedMap, vUv).rgb; ao = p.r; rough *= p.g; metal *= p.b; }
  // Mapas sueltos en escala de grises: se lee el canal rojo.
  if (uUseRough > 0.5) rough *= texture(uRoughMap, vUv).r;
  if (uUseMetal > 0.5) metal *= texture(uMetalMap, vUv).r;
  if (uUseAo > 0.5) ao *= texture(uAoMap, vUv).r;
  rough = clamp(rough, 0.04, 1.0);
  vec3 F0 = mix(vec3(0.04), base.rgb, metal);
  vec3 color = vec3(0.0);
  vec3 lights[3] = vec3[3](normalize(vec3(0.6, 0.8, 0.5)), normalize(vec3(-0.7, 0.3, -0.4)), normalize(vec3(0.0, -0.6, 0.8)));
  vec3 lcol[3] = vec3[3](vec3(2.6), vec3(0.9, 0.95, 1.1), vec3(0.45));
  for (int i = 0; i < 3; i++) {
    vec3 L = lights[i]; vec3 H = normalize(L + V);
    float NdL = max(dot(N, L), 0.0), NdH = max(dot(N, H), 0.0), NdV = max(dot(N, V), 1e-3), VdH = max(dot(V, H), 0.0);
    float a = rough * rough, a2 = a * a;
    float d = NdH * NdH * (a2 - 1.0) + 1.0; float D = a2 / (3.14159 * d * d);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0; float G = (NdL / (NdL * (1.0 - k) + k)) * (NdV / (NdV * (1.0 - k) + k));
    vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdH, 5.0);
    vec3 spec = D * G * F / max(4.0 * NdL * NdV, 1e-3);
    vec3 kd = (1.0 - F) * (1.0 - metal);
    color += (kd * base.rgb / 3.14159 + spec) * lcol[i] * NdL;
  }
  // Luz ambiental tipo estudio (cielo claro, suelo oscuro)
  vec3 sky = mix(vec3(0.10, 0.10, 0.12), vec3(0.42, 0.44, 0.50), N.y * 0.5 + 0.5);
  color += sky * mix(base.rgb, F0, metal) * ao;
  color = color / (color + vec3(1.0)); // tonemapping Reinhard
  outColor = vec4(pow(color, vec3(1.0 / 2.2)), base.a);
}`;

export type MapSlot = 'base' | 'normal' | 'rough' | 'metal' | 'ao' | 'disp' | 'packed';

interface GpuMesh {
  vao: WebGLVertexArrayObject;
  count: number;
  indexed: boolean;
  mesh: MeshData;
  texture: WebGLTexture | null;
  hasCol: boolean;
}

/** Crea un canvas propio dentro de `host`; al liberar el visor se elimina y se libera su contexto. */
export function createViewerIn(host: HTMLElement, opts: { preserve?: boolean } = {}): Viewer3D {
  const canvas = document.createElement('canvas');
  canvas.className = 'model-canvas';
  host.appendChild(canvas);
  try {
    const v = new Viewer3D(canvas, opts);
    v.ownsCanvas = true;
    return v;
  } catch (e) {
    canvas.remove();
    throw e;
  }
}

export class Viewer3D {
  ownsCanvas = false;
  readonly gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private meshes: GpuMesh[] = [];
  private maps = new Map<MapSlot, WebGLTexture>();
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private target: Vec3 = [0, 0, 0];
  private radius = 1;
  yaw = 0.7;
  pitch = 0.35;
  distance = 3;
  autoRotate = false;
  background: [number, number, number, number] = [0, 0, 0, 0];
  normalFlipY = 1;
  dispScale = 0.05;
  uvScale: [number, number] = [1, 1];
  private raf = 0;
  private dirty = true;
  private disposed = false;
  private cleanup: (() => void)[] = [];
  onFrame?: () => void;

  constructor(readonly canvas: HTMLCanvasElement, opts: { preserve?: boolean; interactive?: boolean } = {}) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: !!opts.preserve });
    if (!gl) throw new Error('WebGL2 no está disponible en este equipo: no se puede mostrar la vista 3D.');
    this.gl = gl;
    this.prog = this.buildProgram();
    if (opts.interactive !== false) this.attachControls();
    const loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      if (this.autoRotate) {
        this.yaw += 0.006;
        this.dirty = true;
      }
      if (this.dirty) this.render();
    };
    loop();
  }

  private buildProgram(): WebGLProgram {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (gl.isContextLost()) throw new Error('El contexto WebGL se perdió (prueba a reabrir la vista previa)');
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Error de shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aNor');
    gl.bindAttribLocation(p, 2, 'aUv');
    gl.bindAttribLocation(p, 3, 'aCol');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Error al enlazar shaders: ' + gl.getProgramInfoLog(p));
    return p;
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.prog, name));
    return this.uniforms.get(name)!;
  }

  private attachControls(): void {
    const c = this.canvas;
    let drag: { x: number; y: number; pan: boolean } | null = null;
    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
      c.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.pan) {
        const s = (this.distance * 0.0016);
        const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
        this.target = [this.target[0] - dx * s * cy, this.target[1] + dy * s, this.target[2] + dx * s * sy];
      } else {
        this.yaw -= dx * 0.008;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.008));
      }
      this.autoRotate = false;
      this.dirty = true;
    };
    const up = () => (drag = null);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      this.distance = Math.max(this.radius * 0.2, Math.min(this.radius * 20, this.distance * Math.exp(e.deltaY * 0.0012)));
      this.dirty = true;
    };
    const ctx = (e: Event) => e.preventDefault();
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('wheel', wheel, { passive: false });
    c.addEventListener('contextmenu', ctx);
    this.cleanup.push(() => {
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('wheel', wheel);
      c.removeEventListener('contextmenu', ctx);
    });
  }

  async setScene(scene: SceneData): Promise<string[]> {
    const gl = this.gl;
    this.clearMeshes();
    const warnings: string[] = [];
    const texCache = new Map<string, Promise<WebGLTexture | null>>();
    for (const m of scene.meshes) {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const attr = (loc: number, data: Float32Array | null, size: number) => {
        if (!data) {
          gl.disableVertexAttribArray(loc);
          return;
        }
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      attr(0, m.positions, 3);
      attr(1, m.normals, 3);
      attr(2, m.uvs, 2);
      attr(3, m.colors, 3);
      if (m.indices) {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
      }
      gl.bindVertexArray(null);
      let texture: WebGLTexture | null = null;
      const ref = m.material.baseColorTexture;
      if (ref && m.uvs) {
        const key = 'url' in ref ? ref.url : `bytes:${ref.bytes.byteOffset}:${ref.bytes.length}`;
        if (!texCache.has(key)) texCache.set(key, this.loadTexture(ref, true).catch(() => null));
        texture = await texCache.get(key)!;
        if (!texture) warnings.push(`No se pudo cargar una textura (${'url' in ref ? decodeURIComponent(ref.url.split('/').pop() ?? '') : 'incrustada'})`);
      }
      this.meshes.push({ vao, count: m.indices ? m.indices.length : m.positions.length / 3, indexed: !!m.indices, mesh: m, texture, hasCol: !!m.colors });
    }
    const b = bounds(scene);
    this.target = b.center;
    this.radius = b.radius;
    this.resetView();
    return warnings;
  }

  resetView(): void {
    this.yaw = 0.7;
    this.pitch = 0.35;
    this.distance = this.radius * 2.6;
    this.dirty = true;
  }

  /** Mapas de material para la vista previa de texturas (null quita el mapa). */
  async setMap(slot: MapSlot, ref: TextureRef | null): Promise<void> {
    const old = this.maps.get(slot);
    if (old) this.gl.deleteTexture(old);
    this.maps.delete(slot);
    if (ref) {
      const t = await this.loadTexture(ref, true);
      this.maps.set(slot, t);
    }
    this.dirty = true;
  }

  private async loadTexture(ref: TextureRef, repeat: boolean): Promise<WebGLTexture> {
    const blob = 'url' in ref ? await (await fetch(ref.url)).blob() : new Blob([ref.bytes as BlobPart], { type: ref.mime });
    const bmp = await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    bmp.close();
    this.dirty = true;
    return t;
  }

  requestRender(): void {
    this.dirty = true;
  }

  render(): void {
    const gl = this.gl;
    this.dirty = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(...this.background);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.prog);
    const cp = Math.cos(this.pitch);
    const eye: Vec3 = [
      this.target[0] + this.distance * cp * Math.sin(this.yaw),
      this.target[1] + this.distance * Math.sin(this.pitch),
      this.target[2] + this.distance * cp * Math.cos(this.yaw),
    ];
    const proj = perspective(0.75, w / h, Math.max(this.radius * 0.01, this.distance * 0.01), this.distance + this.radius * 10);
    gl.uniformMatrix4fv(this.u('uViewProj'), false, multiply(proj, lookAt(eye, this.target, [0, 1, 0])));
    gl.uniform3fv(this.u('uEye'), eye);
    gl.uniform1f(this.u('uNormalFlipY'), this.normalFlipY);
    gl.uniform2fv(this.u('uUvScale'), this.uvScale);
    const slots: [MapSlot, string, number][] = [
      ['base', 'uBaseMap', 0], ['normal', 'uNormalMap', 1], ['rough', 'uRoughMap', 2], ['metal', 'uMetalMap', 3],
      ['ao', 'uAoMap', 4], ['disp', 'uDispMap', 5], ['packed', 'uPackedMap', 6],
    ];
    const flag: Record<MapSlot, string> = { base: 'uUseBase', normal: 'uUseNormal', rough: 'uUseRough', metal: 'uUseMetal', ao: 'uUseAo', disp: 'uUseDisp', packed: 'uUsePacked' };
    for (const [slot, name, unit] of slots) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.maps.get(slot) ?? null);
      gl.uniform1i(this.u(name), unit);
      gl.uniform1f(this.u(flag[slot]), this.maps.has(slot) ? 1 : 0);
    }
    gl.uniform1f(this.u('uDispScale'), this.dispScale);
    for (const g of this.meshes) {
      const m = g.mesh.material;
      gl.uniform4fv(this.u('uBase'), m.baseColor);
      gl.uniform1f(this.u('uMetal'), this.maps.has('metal') || this.maps.has('packed') ? 1 : m.metallic);
      gl.uniform1f(this.u('uRough'), this.maps.has('rough') || this.maps.has('packed') ? 1 : m.roughness);
      gl.uniform1f(this.u('uHasCol'), g.hasCol ? 1 : 0);
      gl.uniform1f(this.u('uDoubleSided'), 1);
      if (g.texture) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, g.texture);
        gl.uniform1f(this.u('uUseBase'), 1);
      } else if (!this.maps.has('base')) gl.uniform1f(this.u('uUseBase'), 0);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(g.vao);
      if (g.indexed) gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, 0);
      else gl.drawArrays(gl.TRIANGLES, 0, g.count);
    }
    gl.bindVertexArray(null);
    this.onFrame?.();
  }

  /** PNG del fotograma actual (para miniaturas). */
  snapshot(): string {
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  private clearMeshes(): void {
    for (const g of this.meshes) {
      this.gl.deleteVertexArray(g.vao);
      if (g.texture) this.gl.deleteTexture(g.texture);
    }
    this.meshes = [];
  }

  /**
   * Libera recursos. Solo se pierde el contexto si se pide (canvas temporales): un canvas que se vuelve a usar
   * (p. ej. al remontar el componente) devolvería un contexto perdido.
   */
  dispose(loseContext = false): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.cleanup.forEach((f) => f());
    this.clearMeshes();
    for (const t of this.maps.values()) this.gl.deleteTexture(t);
    this.maps.clear();
    this.gl.deleteProgram(this.prog);
    if (loseContext || this.ownsCanvas) this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (this.ownsCanvas) this.canvas.remove();
  }
}
