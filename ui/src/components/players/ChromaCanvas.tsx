// Vista previa de chroma key (WebGL), compartida por vídeos, imágenes y GIF/WebP animados.
// SOLO es una vista previa: no modifica el archivo, no se guarda y no afecta al archivo que se arrastra.
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';

export interface ChromaOptions {
  color: string; // #RRGGBB
  tolerance: number; // 0..1
  softness: number; // 0..1
  spill: number; // 0..1
}

export type ChromaBackground = { kind: 'checker' } | { kind: 'color'; color: string };

export const DEFAULT_CHROMA: ChromaOptions = { color: '#00ff00', tolerance: 0.3, softness: 0.2, spill: 0.5 };

/** Elemento del que se toman los fotogramas. */
export type ChromaSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;

const sourceSize = (s: ChromaSource): [number, number] =>
  s instanceof HTMLVideoElement ? [s.videoWidth, s.videoHeight] : s instanceof HTMLImageElement ? [s.naturalWidth, s.naturalHeight] : [s.width, s.height];
const sourceReady = (s: ChromaSource) =>
  s instanceof HTMLVideoElement ? s.readyState >= 2 : s instanceof HTMLImageElement ? s.complete && s.naturalWidth > 0 : s.width > 0;

const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = vec2((p.x+1.0)/2.0, (1.0-p.y)/2.0); gl_Position = vec4(p,0.0,1.0); }`;
const FS = `precision mediump float;
varying vec2 uv; uniform sampler2D tex; uniform vec3 key; uniform float tol; uniform float soft; uniform float spill;
vec2 cbcr(vec3 c){ return vec2(-0.168736*c.r-0.331264*c.g+0.5*c.b, 0.5*c.r-0.418688*c.g-0.081312*c.b); }
void main(){
  vec4 c = texture2D(tex, uv);
  float d = distance(cbcr(c.rgb), cbcr(key));
  float k = smoothstep(tol*0.6, tol*0.6 + soft*0.4 + 0.0001, d);
  vec3 col = c.rgb;
  if (key.g >= key.r && key.g >= key.b) col.g = min(col.g, mix(col.g, max(col.r, col.b), spill));
  else if (key.b >= key.r) col.b = min(col.b, mix(col.b, max(col.r, col.g), spill));
  // Se respeta la transparencia original: el resultado nunca es más opaco que el archivo.
  float a = k * c.a;
  gl_FragColor = vec4(col * a, a);
}`;

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Estima el color del fondo promediando las esquinas del fotograma actual (ignora píxeles ya transparentes). */
export function detectKeyColor(source: ChromaSource): string | null {
  if (!sourceReady(source)) return null;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, 64, 36);
  let r = 0, g = 0, b = 0, n = 0;
  for (const [x0, y0] of [[0, 0], [58, 0], [0, 30], [58, 30]]) {
    const d = ctx.getImageData(x0, y0, 6, 6).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
      n++;
    }
  }
  if (!n) return null;
  const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function ChromaCanvas({ source, opts, onPick }: { source: ChromaSource; opts: ChromaOptions; onPick?: (hex: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const cv = canvas.current!;
    const gl = cv.getContext('webgl', { premultipliedAlpha: true });
    if (!gl) return;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const uKey = gl.getUniformLocation(prog, 'key');
    const uTol = gl.getUniformLocation(prog, 'tol');
    const uSoft = gl.getUniformLocation(prog, 'soft');
    const uSpill = gl.getUniformLocation(prog, 'spill');
    // Se dibuja SOLO cuando hay algo nuevo: un fotograma nuevo del vídeo (requestVideoFrameCallback) o un cambio
    // de opciones. Antes se subía el fotograma a la GPU en cada refresco de pantalla, aunque estuviera en pausa.
    let raf = 0;
    let vfc = 0;
    let lastOpts = '';
    let alive = true;
    const isVideo = source instanceof HTMLVideoElement;
    const render = () => {
      if (!alive || !sourceReady(source)) return;
      const [sw, sh2] = sourceSize(source);
      const w = Math.min(sw, 1280);
      const h = Math.max(1, Math.round((sh2 * w) / sw));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      const o = optsRef.current;
      gl.uniform3fv(uKey, hexToRgb(o.color));
      gl.uniform1f(uTol, o.tolerance);
      gl.uniform1f(uSoft, o.softness);
      gl.uniform1f(uSpill, o.spill);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const v = source as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (id: number) => void };
    const onFrame = () => {
      render();
      if (alive) vfc = v.requestVideoFrameCallback!(onFrame);
    };
    // Vigilante ligero: redibuja si cambian las opciones (sliders), al buscar estando en pausa o si no hay
    // requestVideoFrameCallback; para imágenes animadas, a 30 fps como máximo.
    let lastT = -1;
    let lastDraw = 0;
    const watch = (now: number) => {
      if (!alive) return;
      raf = requestAnimationFrame(watch);
      const key = JSON.stringify(optsRef.current);
      const t = isVideo ? (source as HTMLVideoElement).currentTime : -2;
      const needsVideo = isVideo && (!v.requestVideoFrameCallback || ((source as HTMLVideoElement).paused && t !== lastT));
      const needsImage = !isVideo && now - lastDraw > 33;
      if (key !== lastOpts || needsVideo || needsImage) {
        lastOpts = key;
        lastT = t;
        lastDraw = now;
        render();
      }
    };
    if (isVideo && v.requestVideoFrameCallback) vfc = v.requestVideoFrameCallback(onFrame);
    raf = requestAnimationFrame(watch);
    render();
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      if (vfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(vfc);
      // Liberar la GPU: Chromium limita los contextos WebGL activos (~16); sin esto se acumulaban al cambiar de archivo.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [source]);

  // Cuentagotas: toma el color del fotograma original en el punto clicado.
  const pick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!onPick || !sourceReady(source)) return;
    const [sw, sh] = sourceSize(source);
    const r = e.currentTarget.getBoundingClientRect();
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(source, ((e.clientX - r.left) / r.width) * sw, ((e.clientY - r.top) / r.height) * sh, 1, 1, 0, 0, 1, 1);
    const [R, G, B] = ctx.getImageData(0, 0, 1, 1).data;
    onPick('#' + [R, G, B].map((v) => v.toString(16).padStart(2, '0')).join(''));
  };

  return <canvas ref={canvas} className="chroma-canvas" onClick={pick} title={onPick ? 'Clic para tomar el color clave' : undefined} />;
}

/** Estado del chroma compartido por todos los visores. */
export function useChroma(resetKey: unknown) {
  const [enabled, setEnabled] = useState(false);
  const [opts, setOpts] = useState<ChromaOptions>(DEFAULT_CHROMA);
  const [bg, setBg] = useState<ChromaBackground>({ kind: 'checker' });
  const autoKeyed = useRef(false);
  useEffect(() => {
    setEnabled(false);
    autoKeyed.current = false;
  }, [resetKey]);
  const autoKey = (source: ChromaSource | null) => {
    if (!source) return;
    const tryNow = () => {
      const c = detectKeyColor(source);
      if (c) {
        setOpts((o) => ({ ...o, color: c }));
        autoKeyed.current = true;
      }
      return !!c;
    };
    if (!tryNow() && !(source instanceof HTMLCanvasElement)) {
      source.addEventListener(source instanceof HTMLVideoElement ? 'loadeddata' : 'load', tryNow, { once: true });
    }
  };
  return { enabled, setEnabled, opts, setOpts, bg, setBg, autoKey, autoKeyed };
}

export type ChromaState = ReturnType<typeof useChroma>;

/** Detecta el color al activar el chroma por primera vez para este recurso. */
export function useAutoKeyOnEnable(chroma: ChromaState, source: ChromaSource | null): void {
  useEffect(() => {
    if (chroma.enabled && source && !chroma.autoKeyed.current) chroma.autoKey(source);
  }, [chroma.enabled, source]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function chromaStageClass(chroma: ChromaState): string {
  return chroma.enabled && chroma.bg.kind === 'checker' ? 'checker' : '';
}
export function chromaStageStyle(chroma: ChromaState): CSSProperties | undefined {
  return chroma.enabled && chroma.bg.kind === 'color' ? { background: chroma.bg.color } : undefined;
}

const BG_PRESETS = ['#000000', '#ffffff', '#e11d2e', '#1d4ed8'];

export function ChromaControls({ chroma, source }: { chroma: ChromaState; source: ChromaSource | null }) {
  const { opts, setOpts, bg, setBg } = chroma;
  return (
    <div className="chroma-panel">
      <div className="chroma-note">
        <b>Solo vista previa.</b> El chroma no modifica el archivo original y no se aplica al archivo que arrastras.
      </div>
      <div className="chroma-row">
        <label>Color a eliminar</label>
        <input type="color" value={opts.color} onChange={(e) => setOpts({ ...opts, color: e.target.value })} aria-label="Color a eliminar" />
        <button className="chip" onClick={() => chroma.autoKey(source)} title="Detectar el color del fondo en el fotograma actual">Auto</button>
        <button className="chip" onClick={() => setOpts({ ...opts, color: '#00ff00' })}>Verde</button>
        <button className="chip" onClick={() => setOpts({ ...opts, color: '#0047bb' })}>Azul</button>
      </div>
      <div className="tiny muted chroma-tip">También puedes hacer clic en la imagen para elegir el color exacto.</div>
      {(['tolerance', 'softness', 'spill'] as const).map((k) => (
        <div className="chroma-row" key={k}>
          <label>{{ tolerance: 'Tolerancia', softness: 'Suavizado de bordes', spill: 'Quitar derrame' }[k]}</label>
          <input type="range" min={0} max={1} step={0.01} value={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: Number(e.target.value) })} />
          <span className="tiny mono">{Math.round(opts[k] * 100)}</span>
        </div>
      ))}
      <div className="chroma-row">
        <label>Fondo de prueba</label>
        <button className={`chip ${bg.kind === 'checker' ? 'on' : ''}`} onClick={() => setBg({ kind: 'checker' })}>Transparencia</button>
        {BG_PRESETS.map((c) => (
          <button
            key={c}
            className={`swatch ${bg.kind === 'color' && bg.color === c ? 'on' : ''}`}
            style={{ background: c }}
            onClick={() => setBg({ kind: 'color', color: c })}
            title={c}
          />
        ))}
        <input
          type="color"
          value={bg.kind === 'color' ? bg.color : '#202020'}
          onChange={(e) => setBg({ kind: 'color', color: e.target.value })}
          title="Elegir color de fondo"
          aria-label="Color de fondo"
        />
      </div>
    </div>
  );
}

interface DecodedFrame {
  image: VideoFrame;
}
interface ImageDecoderLike {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(o: { frameIndex: number }): Promise<DecodedFrame>;
  close(): void;
}

/**
 * Fotogramas de GIF/WebP animados dibujados en un <canvas> mediante ImageDecoder (WebCodecs de Chromium).
 * texImage2D de un <img> animado solo entrega el primer fotograma; así el chroma se ve con la animación.
 */
export function useAnimatedImageCanvas(url: string | null, enabled: boolean): HTMLCanvasElement | null {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const Ctor = (window as unknown as { ImageDecoder?: new (o: { data: ArrayBuffer; type: string }) => ImageDecoderLike }).ImageDecoder;
    if (!url || !enabled || !Ctor) {
      setCanvas(null);
      return;
    }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dec: ImageDecoderLike | null = null;
    const cv = document.createElement('canvas');
    (async () => {
      try {
        const res = await fetch(url);
        const type = (res.headers.get('content-type') ?? 'image/gif').split(';')[0];
        dec = new Ctor({ data: await res.arrayBuffer(), type });
        await dec.tracks.ready;
        const count = dec.tracks.selectedTrack?.frameCount ?? 1;
        const ctx = cv.getContext('2d')!;
        let i = 0;
        const next = async () => {
          if (stop || !dec) return;
          const { image } = await dec.decode({ frameIndex: i });
          if (cv.width !== image.displayWidth || cv.height !== image.displayHeight) {
            cv.width = image.displayWidth;
            cv.height = image.displayHeight;
          }
          ctx.clearRect(0, 0, cv.width, cv.height);
          ctx.drawImage(image, 0, 0);
          if (i === 0) setCanvas(cv);
          const ms = Math.max(20, (image.duration ?? 100_000) / 1000);
          image.close();
          i = (i + 1) % count;
          timer = setTimeout(next, ms);
        };
        await next();
      } catch {
        setCanvas(null);
      }
    })();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      try {
        dec?.close();
      } catch {
        /* ya cerrado */
      }
    };
  }, [url, enabled]);
  return canvas;
}
