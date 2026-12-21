// Vista previa de vídeo dentro de la tarjeta de la biblioteca (botón ▶ o al pasar el cursor).
// No toca el reproductor principal: doble clic sigue abriendo el vídeo en el panel lateral como siempre.
import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../shared/types';
import { previewSrc } from '../lib/media-source';
import { videoCodecUnsupported } from '../lib/playability';
import { claimPlayback, releaseElement, trackMedia } from '../lib/media-bus';
import { getCardPreview, setCardPreviewPlaying, startCardPreview, stopCardPreview, useCardPreview, type PreviewMode } from '../lib/card-preview';
import { getSavedVolume } from './players/Controls';
import { IconPause, IconPlay, IconStop } from './Icons';

/** ¿Se puede previsualizar este vídeo dentro de la tarjeta? (códecs no admitidos solo si ya tienen proxy) */
export function canCardPreview(a: Asset): boolean {
  return a.kind === 'video' && !a.missing && (!videoCodecUnsupported(a) || a.hasProxy);
}

// Un único temporizador global para el hover: pasar rápido por encima de muchas tarjetas no acumula nada.
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let hoverTarget: number | null = null;
const HOVER_DELAY_MS = 350;

export function hoverEnter(assetId: number): void {
  if (hoverTimer) clearTimeout(hoverTimer);
  hoverTarget = assetId;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (hoverTarget === assetId) startCardPreview(assetId, 'hover');
  }, HOVER_DELAY_MS);
}
export function hoverLeave(assetId: number): void {
  if (hoverTarget === assetId) {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    hoverTarget = null;
  }
  stopCardPreview(assetId, 'hover');
}

/** Botón ▶/⏸ de un vídeo (mismo aspecto que el de la música). */
export function VideoPlayButton({ asset }: { asset: Asset }) {
  const st = useCardPreview(asset.id);
  const playing = !!st?.playing && st.mode === 'click';
  return (
    <button
      type="button"
      className={`play-btn ${st?.mode === 'click' ? 'active' : ''} ${playing ? 'playing' : ''}`}
      aria-label={playing ? `Pausar vista previa de ${asset.displayName}` : `Reproducir vista previa de ${asset.displayName}`}
      title={playing ? 'Pausar vista previa' : 'Reproducir aquí (vista previa)'}
      draggable={false}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (st?.mode === 'click') setCardPreviewPlaying(asset.id, !st.playing);
        else startCardPreview(asset.id, 'click'); // también convierte un hover en reproducción con sonido
      }}
    >
      {playing ? <IconPause size={16} /> : <IconPlay size={16} />}
    </button>
  );
}

/** Capa con el vídeo sobre la miniatura. Solo existe mientras la vista previa está activa. */
export function CardVideoPreview({ asset, mode, playing }: { asset: Asset; mode: PreviewMode; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [progress, setProgress] = useState(0);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const proxy = videoCodecUnsupported(asset) && asset.hasProxy;
  const src = previewSrc(asset, proxy, asset.thumbRev);

  // Al desmontar: se suelta el archivo (en Windows, un archivo abierto no se puede mover ni borrar).
  useEffect(() => {
    const el = ref.current;
    return () => {
      // Si la tarjeta desaparece (desplazamiento, cambio de carpeta) la vista previa se da por terminada.
      setTimeout(() => {
        if (!el || el.isConnected) return; // remontaje del mismo elemento
        releaseElement(el);
        stopCardPreview(asset.id);
      }, 0);
    };
  }, [asset.id]);

  // Con sonido solo en modo "click": entra en el sistema de "solo suena uno a la vez".
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (mode === 'hover') {
      el.muted = true;
      return;
    }
    const v = getSavedVolume();
    el.volume = v.volume;
    el.muted = v.muted;
    const untrack = trackMedia(el); // otro reproductor que empiece a sonar la pausará
    if (!el.paused) claimPlayback(el);
    return untrack;
  }, [mode]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (playing && el.paused) void el.play().catch(() => undefined);
    if (!playing && !el.paused) el.pause();
  }, [playing]);

  return (
    <div className="card-preview">
      <video
        ref={ref}
        src={src}
        preload="auto"
        playsInline
        autoPlay
        muted={mode === 'hover'}
        disablePictureInPicture
        draggable={false}
        className={shown ? 'shown' : ''}
        onLoadedData={() => setShown(true)}
        onPlay={(e) => {
          if (mode === 'click') claimPlayback(e.currentTarget);
          setCardPreviewPlaying(asset.id, true);
        }}
        onPause={(e) => {
          if (!e.currentTarget.ended && getCardPreview().assetId === asset.id) setCardPreviewPlaying(asset.id, false);
        }}
        onEnded={() => stopCardPreview(asset.id)} // al terminar vuelve la miniatura
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration > 0) setProgress(v.currentTime / v.duration);
        }}
        onError={() => {
          setProblem('No se puede previsualizar aquí. Doble clic para abrirlo.');
          setTimeout(() => stopCardPreview(asset.id), 2500);
        }}
      />
      {!shown && !problem && <span className="card-preview-loading" />}
      {problem && <span className="card-preview-problem">{problem}</span>}
      {mode === 'hover' && <span className="card-preview-badge">Vista previa · sin sonido</span>}
      {mode === 'click' && (
        <button
          type="button"
          className="card-preview-stop"
          title="Detener vista previa"
          aria-label="Detener vista previa"
          draggable={false}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            stopCardPreview(asset.id);
          }}
        >
          <IconStop size={12} />
        </button>
      )}
      <div className="card-preview-progress">
        <span style={{ width: `${progress * 100}%` }} />
      </div>
    </div>
  );
}
