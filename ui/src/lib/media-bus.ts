import { useSyncExternalStore } from 'react';
// Garantiza que solo un elemento de audio/vídeo suene a la vez y permite liberar la reproducción
// (en Windows, un archivo abierto por el reproductor no se puede mover a la Papelera ni relocalizar).
let current: HTMLMediaElement | null = null;
const registry = new Set<HTMLMediaElement>();

export function registerMedia(el: HTMLMediaElement): () => void {
  registry.add(el);
  return () => {
    // Se pausa al momento; el archivo se suelta solo si el elemento salió de verdad de la pantalla
    // (un remontaje del mismo elemento no debe dejarlo sin fuente).
    try {
      el.pause();
    } catch {
      /* ignorar */
    }
    setTimeout(() => {
      if (el.isConnected) return;
      registry.delete(el);
      releaseElement(el);
    }, 0);
  };
}

/** Como registerMedia, pero sin pausar ni soltar al quitarlo (lo gestiona quien lo llama). */
export function trackMedia(el: HTMLMediaElement): () => void {
  registry.add(el);
  return () => {
    registry.delete(el);
    releasePlayback(el);
  };
}

export function claimPlayback(el: HTMLMediaElement): void {
  for (const other of registry) if (other !== el && !other.paused) other.pause();
  current = el;
}

export function releasePlayback(el: HTMLMediaElement): void {
  if (current === el) current = null;
}

/** Detiene y suelta el archivo (cierra la conexión con el disco). */
export function releaseElement(el: HTMLMediaElement): void {
  try {
    el.pause();
    if (el.getAttribute('src')) {
      el.removeAttribute('src');
      el.load();
    }
  } catch {
    /* elemento ya desmontado */
  }
  releasePlayback(el);
}

/** Antes de borrar o relocalizar archivos: suelta cualquier reproducción en curso. */
export function releaseAll(): void {
  for (const el of registry) {
    try {
      el.pause();
    } catch {
      /* ignorar */
    }
  }
}

export function togglePlayback(): boolean {
  if (!current || !current.isConnected) return false;
  if (current.paused) void current.play().catch(() => undefined);
  else current.pause();
  return true;
}

export function pauseAll(): void {
  for (const el of registry) if (!el.paused) el.pause();
}

// ---------------------------------------------------------------------------
// "Qué suena ahora": compartido por el reproductor lateral y los botones de cada archivo (siempre sincronizados).
// ---------------------------------------------------------------------------

type NowPlaying = { assetId: number | null; playing: boolean };
let now: NowPlaying = { assetId: null, playing: false };
const listeners = new Set<() => void>();
const byAsset = new Map<number, HTMLMediaElement>();
let pendingPlay: number | null = null;

function emit(next: NowPlaying): void {
  if (next.assetId === now.assetId && next.playing === now.playing) return;
  now = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Estado de reproducción de un archivo concreto ('playing' | 'paused' | null si no es el activo). */
export function usePlayState(assetId: number): 'playing' | 'paused' | null {
  return useSyncExternalStore(subscribe, () => (now.assetId === assetId ? (now.playing ? 'playing' : 'paused') : null));
}
export const getNowPlaying = (): NowPlaying => now;
export const isAnythingPlaying = (): boolean => now.playing;

/** El reproductor lateral se identifica con su archivo y publica sus cambios. */
export function bindAsset(el: HTMLMediaElement, assetId: number): () => void {
  byAsset.set(assetId, el);
  const onPlay = () => emit({ assetId, playing: true });
  const onStop = () => {
    if (now.assetId === assetId) emit({ assetId, playing: false });
  };
  const tryPending = () => {
    if (pendingPlay !== assetId) return;
    pendingPlay = null;
    void el.play().catch(() => undefined);
  };
  el.addEventListener('play', onPlay);
  el.addEventListener('pause', onStop);
  el.addEventListener('ended', onStop);
  el.addEventListener('canplay', tryPending);
  el.addEventListener('loadedmetadata', tryPending);
  if (now.assetId !== assetId) emit({ assetId, playing: !el.paused });
  if (el.readyState >= 2) tryPending();
  return () => {
    el.removeEventListener('play', onPlay);
    el.removeEventListener('pause', onStop);
    el.removeEventListener('ended', onStop);
    el.removeEventListener('canplay', tryPending);
    el.removeEventListener('loadedmetadata', tryPending);
    if (byAsset.get(assetId) === el) byAsset.delete(assetId);
    if (now.assetId === assetId) emit({ assetId: null, playing: false });
  };
}

/** Pide reproducir un archivo: si su reproductor ya existe, suena ya; si no, en cuanto se cargue. */
export function requestPlay(assetId: number): void {
  const el = byAsset.get(assetId);
  if (el && el.isConnected && el.getAttribute('src')) {
    pendingPlay = null;
    if (el.paused) void el.play().catch(() => undefined);
    return;
  }
  pendingPlay = assetId;
}

/** Botón de un archivo: pausa si es el que suena; si no, lo reproduce. */
export function togglePlay(assetId: number): 'play' | 'pause' {
  const el = byAsset.get(assetId);
  if (el && el.isConnected && !el.paused) {
    el.pause();
    return 'pause';
  }
  requestPlay(assetId);
  return 'play';
}
