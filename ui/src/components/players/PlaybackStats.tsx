// Diagnóstico de fluidez del vídeo: mide lo que de verdad se ve (no lo supone).
import { useEffect, useState } from 'react';

type V = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames: number }) => void) => number; cancelVideoFrameCallback?: (id: number) => void };

export interface StatsSnapshot {
  fps: number; // fotogramas mostrados por segundo (medidos)
  nominalFps: number | null;
  dropped: number;
  total: number;
  decoded: string;
  mode: string;
  chroma: boolean;
}

/** Cuenta los fotogramas realmente presentados en ventanas de 1 s. */
export function usePlaybackStats(el: HTMLVideoElement | null, active: boolean): { fps: number; dropped: number; total: number } {
  const [s, setS] = useState({ fps: 0, dropped: 0, total: 0 });
  useEffect(() => {
    if (!el || !active) return;
    const v = el as V;
    let frames = 0;
    let id = 0;
    let alive = true;
    const count = () => {
      frames++;
      if (alive && v.requestVideoFrameCallback) id = v.requestVideoFrameCallback(count);
    };
    if (v.requestVideoFrameCallback) id = v.requestVideoFrameCallback(count);
    const t = setInterval(() => {
      const q = el.getVideoPlaybackQuality?.();
      setS({ fps: el.paused ? 0 : frames, dropped: q?.droppedVideoFrames ?? 0, total: q?.totalVideoFrames ?? 0 });
      frames = 0;
    }, 1000);
    return () => {
      alive = false;
      clearInterval(t);
      if (id && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(id);
    };
  }, [el, active]);
  return s;
}

export function PlaybackStatsPanel({ el, nominalFps, mode, chroma, onClose }: { el: HTMLVideoElement | null; nominalFps: number | null; mode: string; chroma: boolean; onClose: () => void }) {
  const st = usePlaybackStats(el, true);
  const [gpu, setGpu] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    window.krea.app.gpu?.().then(setGpu).catch(() => setGpu({}));
  }, []);
  const ratio = st.total ? st.dropped / st.total : 0;
  const slow = nominalFps && st.fps > 0 && st.fps < nominalFps * 0.6;
  const hwDecode = gpu?.video_decode;
  return (
    <div className="pb-stats" role="dialog" aria-label="Diagnóstico de reproducción">
      <div className="pb-head">
        <strong>Diagnóstico de reproducción</strong>
        <button className="icon-btn" onClick={onClose} aria-label="Cerrar">×</button>
      </div>
      <dl>
        <dt>Fotogramas mostrados</dt>
        <dd className={slow ? 'err-text' : ''}>{el?.paused ? 'en pausa' : `${st.fps} por segundo`}{nominalFps ? ` (el archivo tiene ${Math.round(nominalFps)})` : ''}</dd>
        <dt>Perdidos</dt>
        <dd className={ratio > 0.1 ? 'err-text' : ''}>{st.dropped} de {st.total} ({Math.round(ratio * 100)}%)</dd>
        <dt>Resolución decodificada</dt>
        <dd>{el ? `${el.videoWidth}×${el.videoHeight}` : '—'}</dd>
        <dt>Fuente</dt>
        <dd>{mode === 'http' ? 'servidor local' : mode === 'blob' ? 'en memoria (respaldo)' : 'krea:// (sin saltos)'}</dd>
        <dt>Chroma</dt>
        <dd>{chroma ? 'activado (se dibuja con la GPU)' : 'desactivado'}</dd>
        <dt>Decodificación por GPU</dt>
        <dd className={hwDecode && !/enabled/.test(hwDecode) ? 'err-text' : ''}>{hwDecode ?? '…'}</dd>
        <dt>Composición por GPU</dt>
        <dd>{gpu?.gpu_compositing ?? '…'}</dd>
        <dt>WebGL</dt>
        <dd>{gpu?.webgl ?? '…'}</dd>
      </dl>
      <p className="tiny muted">
        {slow
          ? 'Se muestran bastantes menos fotogramas de los que tiene el archivo. Si la decodificación por GPU no está activada, es el equipo (controlador de vídeo); si lo está, envía esta captura.'
          : 'Si ves tirones, haz una captura de este panel: indica si el límite es el equipo o la aplicación.'}
      </p>
    </div>
  );
}
