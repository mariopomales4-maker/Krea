// De dónde lee el reproductor cada archivo. Cadena con respaldo automático:
//   1. "http":  servidor local 127.0.0.1 (saltos por tramos estándar).
//   2. "blob":  si el servidor local no carga en este equipo, se lee el archivo por krea:// y se reproduce desde
//               memoria (siempre admite saltos). Límite de tamaño para no agotar la memoria.
//   3. "krea":  último recurso: krea:// directo (en Windows NO admite saltos; se avisa en la barra).
import { KREA_BASE } from './base';
import { useEffect, useState } from 'react';
import type { Asset } from '../../shared/types';
import { mediaUrl, proxyUrl } from './format';

export type MediaMode = 'http' | 'blob' | 'krea';
export const BLOB_MAX_BYTES = 800 * 1024 * 1024;

let httpBroken = false; // si el servidor local falló una vez en esta sesión, se salta directamente al respaldo

export const firstMode = (): MediaMode => (!httpBroken && mediaUrl({ id: 0, mtimeMs: 0 }).startsWith('http') ? 'http' : 'blob');
export function nextMode(m: MediaMode, size: number): MediaMode | null {
  if (m === 'http') return size <= BLOB_MAX_BYTES ? 'blob' : 'krea';
  if (m === 'blob') return 'krea';
  return null;
}
export function markHttpBroken(): void {
  httpBroken = true;
}

/**
 * Un archivo que no se puede reproducir (códec no admitido, dañado) NO significa que el servidor local esté roto.
 * Solo se da por roto (para toda la sesión) si de verdad no responde a una petición.
 */
export async function confirmHttpBroken(a: Pick<Asset, 'id' | 'mtimeMs'>): Promise<boolean> {
  try {
    const r = await fetch(mediaUrl(a), { headers: { Range: 'bytes=0-1' } });
    await r.body?.cancel().catch(() => undefined);
    if (r.status === 206 || r.status === 200) return false;
  } catch {
    /* sin respuesta: el servidor local no es accesible desde la interfaz */
  }
  markHttpBroken();
  return true;
}

const kreaUrl = (a: Pick<Asset, 'id' | 'mtimeMs'>, proxy: boolean, rev = 0) => (proxy ? `${KREA_BASE}/proxy/${a.id}?r=${rev}` : `${KREA_BASE}/media/${a.id}?m=${a.mtimeMs}`);

/**
 * Fuente ligera para la vista previa dentro de una tarjeta: se reproduce de principio a fin sin saltos,
 * así que NUNCA se carga el archivo entero en memoria (modo "blob").
 */
export function previewSrc(a: Pick<Asset, 'id' | 'mtimeMs' | 'size'>, proxy: boolean, rev = 0): string {
  return firstMode() === 'http' ? (proxy ? proxyUrl(a, rev) : mediaUrl(a)) : kreaUrl(a, proxy, rev);
}

/** Fuente para un modo. En "blob" descarga el archivo por krea:// (devuelve también cómo liberarlo). */
export async function sourceFor(a: Pick<Asset, 'id' | 'mtimeMs' | 'size'>, mode: MediaMode, proxy = false, rev = 0): Promise<{ src: string; release?: () => void }> {
  if (mode === 'http') return { src: proxy ? proxyUrl(a, rev) : mediaUrl(a) };
  if (mode === 'krea') return { src: kreaUrl(a, proxy, rev) };
  if (a.size > BLOB_MAX_BYTES) throw new Error('Archivo demasiado grande para cargarlo en memoria');
  const r = await fetch(kreaUrl(a, proxy, rev));
  if (!r.ok) throw new Error(`No se pudo leer el archivo (${r.status})`);
  const url = URL.createObjectURL(await r.blob());
  return { src: url, release: () => URL.revokeObjectURL(url) };
}

/**
 * Prueba de saltos con la MISMA cadena que el reproductor (la usa la autoprueba del .exe en Windows).
 * Devuelve qué modo funcionó y las posiciones alcanzadas.
 */
export async function probeSeeking(a: Pick<Asset, 'id' | 'mtimeMs' | 'size'>, tag: 'audio' | 'video') {
  const tried: { mode: MediaMode; error?: string }[] = [];
  for (let mode: MediaMode | null = firstMode(); mode; mode = nextMode(mode, a.size)) {
    let release: (() => void) | undefined;
    const el = document.createElement(tag);
    el.muted = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    try {
      const s = await sourceFor(a, mode);
      release = s.release;
      el.src = s.src;
      document.body.appendChild(el);
      await new Promise<void>((ok, no) => {
        el.onloadedmetadata = () => ok();
        el.onerror = () => no(new Error(`error ${el.error?.code ?? '?'}`));
        setTimeout(() => no(new Error('sin metadatos en 15 s')), 15000);
      });
      const go = async (t: number) => {
        el.currentTime = t;
        await new Promise<void>((ok) => {
          el.onseeked = () => ok();
          setTimeout(ok, 5000);
        });
        await new Promise((r) => setTimeout(r, 400));
        return Math.round(el.currentTime * 10) / 10;
      };
      await el.play();
      const playing = [await go(9), await go(3), await go(12)];
      el.pause();
      const pausedAt = await go(6);
      await new Promise((r) => setTimeout(r, 500));
      const result = { mode, tried, playing, pausedAt, still: Math.round(el.currentTime * 10) / 10, paused: el.paused, dur: Math.round(el.duration) };
      return result;
    } catch (err) {
      tried.push({ mode, error: (err as Error).message });
      if (mode === 'http') await confirmHttpBroken(a);
    } finally {
      el.removeAttribute('src');
      el.load();
      el.remove();
      release?.();
    }
  }
  return { mode: null, tried, playing: [] as number[], pausedAt: -1, still: -1, paused: false, dur: 0 };
}

/**
 * Comprueba la transparencia REAL del proxy de un vídeo con alfa: lo reproduce como la interfaz, dibuja un
 * fotograma en un lienzo y devuelve el alfa medio de la mitad izquierda y derecha (0 = transparente, 255 = opaco).
 */
export async function probeAlpha(a: Pick<Asset, 'id' | 'mtimeMs' | 'size' | 'thumbRev'>): Promise<{ left: number; right: number; error?: string }> {
  const el = document.createElement('video');
  el.muted = true;
  el.crossOrigin = 'anonymous';
  el.preload = 'auto';
  try {
    el.src = previewSrc(a, true, a.thumbRev);
    document.body.appendChild(el);
    await new Promise<void>((ok, no) => {
      el.onloadeddata = () => ok();
      el.onerror = () => no(new Error(`error ${el.error?.code ?? '?'} ${el.error?.message ?? ''}`));
      setTimeout(() => no(new Error('sin datos en 15 s')), 15000);
    });
    el.currentTime = 0.5;
    await new Promise<void>((ok) => {
      el.onseeked = () => ok();
      setTimeout(ok, 3000);
    });
    const c = document.createElement('canvas');
    c.width = el.videoWidth;
    c.height = el.videoHeight;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(el, 0, 0);
    const half = (x0: number) => {
      const d = g.getImageData(x0, 0, Math.floor(c.width / 2), c.height).data;
      let sum = 0;
      for (let i = 3; i < d.length; i += 4) sum += d[i];
      return Math.round(sum / (d.length / 4));
    };
    return { left: half(0), right: half(Math.ceil(c.width / 2)) };
  } catch (err) {
    return { left: -1, right: -1, error: (err as Error).message };
  } finally {
    el.removeAttribute('src');
    el.load();
    el.remove();
  }
}

// Acceso para la autoprueba del .exe (no da ningún permiso: solo reproduce como lo hace la interfaz).
(window as unknown as { __kreaProbeSeeking?: typeof probeSeeking }).__kreaProbeSeeking = probeSeeking;
(window as unknown as { __kreaProbeAlpha?: typeof probeAlpha }).__kreaProbeAlpha = probeAlpha;

/** Fuente reproducible con respaldo automático. onMediaError() devuelve true si pasó a la siguiente fuente. */
export function usePlayableSource(a: Pick<Asset, 'id' | 'mtimeMs' | 'size'>, proxy: boolean, rev = 0, enabled = true) {
  const [mode, setMode] = useState<MediaMode>(firstMode());
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setMode(firstMode());
  }, [a.id, proxy]);
  useEffect(() => {
    let cancelled = false;
    let release: (() => void) | undefined;
    setSrc(null);
    if (!enabled) return;
    sourceFor(a, mode, proxy, rev)
      .then((s) => {
        if (cancelled) return s.release?.();
        release = s.release;
        setSrc(s.src);
      })
      .catch(() => {
        const next = nextMode(mode, a.size);
        if (!cancelled && next) setMode(next);
      });
    return () => {
      cancelled = true;
      // Se libera después de que el elemento haya soltado la fuente.
      if (release) setTimeout(release, 1000);
    };
    // La revisión solo afecta al proxy: regenerar la miniatura NO debe recargar el vídeo original en plena reproducción.
  }, [a.id, a.mtimeMs, mode, proxy, proxy ? rev : 0, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Error al reproducir. Devuelve true si se pasó a otra fuente. Un códec no admitido (error 3/4 con el servidor
   * local funcionando) NO es motivo para cargar el archivo entero en memoria: se informa al usuario.
   */
  const onMediaError = async (code?: number): Promise<boolean> => {
    const next = nextMode(mode, a.size);
    if (!next) return false;
    if (mode === 'http') {
      const broken = await confirmHttpBroken(a);
      if (!broken) return false; // el servidor responde: el problema es el archivo o su códec
    }
    if (mode === 'blob' && (code === 3 || code === 4)) return false; // en memoria tampoco: es el códec
    setMode(next);
    return true;
  };
  return { src, mode, onMediaError, seekLimited: mode === 'krea' };
}
