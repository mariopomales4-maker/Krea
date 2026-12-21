// Controles comunes de reproducción (vídeo y audio) y diagnóstico de errores de reproducción.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Asset } from '../../../shared/types';
import { bindAsset, claimPlayback, registerMedia } from '../../lib/media-bus';
import { formatClock } from '../../lib/format';
import { IconLoop, IconMute, IconPause, IconPlay, IconVolume } from '../Icons';

let savedVolume = 0.8;
let savedMuted = false;
/** Volumen elegido por el usuario en los reproductores (lo usan también las vistas previas con sonido). */
export const getSavedVolume = () => ({ volume: savedVolume, muted: savedMuted });

/** Conecta UNA vez el elemento al bus global (solo uno suena a la vez) y lo libera al desmontar. */
export function useMediaBinding(el: HTMLMediaElement | null, assetId?: number): void {
  // Publica qué archivo suena (para el botón de reproducir de la lista/cuadrícula).
  useEffect(() => {
    if (!el || assetId === undefined) return;
    return bindAsset(el, assetId);
  }, [el, assetId]);
  useEffect(() => {
    if (!el) return;
    el.volume = savedVolume;
    el.muted = savedMuted;
    const unregister = registerMedia(el);
    const onPlay = () => claimPlayback(el);
    const onVolume = () => {
      savedVolume = el.volume;
      savedMuted = el.muted;
    };
    el.addEventListener('play', onPlay);
    el.addEventListener('volumechange', onVolume);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('volumechange', onVolume);
      unregister(); // pausa y suelta el archivo
    };
  }, [el]);
}

/** Vuelve a dibujar con el estado del elemento (fluido mientras reproduce). */
export function useMediaTick(el: HTMLMediaElement | null): void {
  const [, force] = useState(0);
  useEffect(() => {
    if (!el) return;
    let raf = 0;
    let last = 0;
    const rerender = () => force((x) => x + 1);
    // Mientras suena, la barra se actualiza ~15 veces por segundo (suficiente para verse fluida) en lugar de en
    // cada refresco de pantalla: menos trabajo en el hilo principal mientras se decodifica el vídeo.
    const loop = (now: number) => {
      if (now - last >= 66) {
        last = now;
        rerender();
      }
      if (!el.paused) raf = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };
    const evs = ['pause', 'durationchange', 'volumechange', 'loadedmetadata', 'ended', 'seeking', 'seeked', 'waiting', 'playing', 'canplay', 'emptied', 'timeupdate', 'ratechange', 'error'];
    el.addEventListener('play', onPlay);
    evs.forEach((ev) => el.addEventListener(ev, rerender));
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('play', onPlay);
      evs.forEach((ev) => el.removeEventListener(ev, rerender));
    };
  }, [el]);
}

/** Duración real: la del elemento o, si el archivo no la declara (algunos WebM), la medida por FFmpeg. */
export function mediaDuration(el: HTMLMediaElement | null, fallback: number | null): number {
  if (el && Number.isFinite(el.duration) && el.duration > 0) return el.duration;
  return fallback && fallback > 0 ? fallback : 0;
}

/**
 * Barra de progreso propia (no <input type=range>):
 *  - captura el puntero, así funciona aunque se suelte el ratón fuera de la barra (antes se quedaba "trabada");
 *  - mientras se arrastra muestra la posición del dedo/ratón y busca como mucho cada 150 ms;
 *  - al soltar, mantiene la posición pedida hasta que el reproductor confirma el salto (antes "saltaba de vuelta");
 *  - teclado: ← → (5 s), Inicio, Fin.
 */
/** ¿Se puede saltar a t? (el navegador ya conoce esa zona del archivo) */
function canSeekTo(el: HTMLMediaElement, t: number): boolean {
  const r = el.seekable;
  for (let i = 0; i < r.length; i++) if (t >= r.start(i) - 0.05 && t <= r.end(i) + 0.05) return true;
  return false;
}

export function SeekBar({ el, dur, onSeekProblem }: { el: HTMLMediaElement; dur: number; onSeekProblem?: (msg: string | null) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const lastSeek = useRef(0);
  const retried = useRef(false);
  // La posición pedida se mantiene hasta que el reproductor confirma el salto. Después se COMPRUEBA dónde quedó:
  // si un archivo no admite saltos y vuelve al inicio, se reintenta una vez y, si sigue, se avisa (no en silencio).
  useEffect(() => {
    if (pending === null) return;
    const target = pending;
    const check = () => {
      if (el.seeking) return;
      const landed = el.currentTime;
      if (target > 1 && landed < Math.min(0.5, target - 1)) {
        if (!retried.current) {
          retried.current = true;
          try {
            el.currentTime = target;
          } catch {
            /* ignorar */
          }
          return;
        }
        onSeekProblem?.('Este archivo no permite cambiar de posición en el reproductor integrado.');
      } else onSeekProblem?.(null);
      retried.current = false;
      setPending(null);
    };
    el.addEventListener('seeked', check);
    const timer = setTimeout(() => {
      retried.current = false;
      setPending(null);
    }, 4000);
    return () => {
      el.removeEventListener('seeked', check);
      clearTimeout(timer);
    };
  }, [pending, el]); // eslint-disable-line react-hooks/exhaustive-deps
  const timeAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))) * dur;
  };
  // Mientras se arrastra solo se mueve la barra; el salto real se hace al soltar (un único salto preciso).
  // Así las actualizaciones de la reproducción no "pelean" con el movimiento del usuario.
  const seek = (t: number) => {
    lastSeek.current = performance.now();
    retried.current = false;
    try {
      el.currentTime = t;
    } catch {
      /* sin metadatos aún */
    }
  };
  const commit = (t: number) => {
    const clamped = Math.max(0, Math.min(t, Math.max(0, dur - 0.05)));
    setDrag(null);
    setPending(clamped);
    seek(clamped);
  };
  const usable = dur > 0 && el.readyState >= 1 && (el.seekable.length > 0 || canSeekTo(el, 0));
  const pos = drag ?? pending ?? Math.min(el.currentTime, dur || el.currentTime);
  const pct = dur ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
  return (
    <div
      ref={track}
      className={`seekbar ${usable ? '' : 'disabled'} ${drag !== null ? 'dragging' : ''}`}
      role="slider"
      tabIndex={usable ? 0 : -1}
      aria-label="Posición de reproducción"
      aria-valuemin={0}
      aria-valuemax={Math.round(dur)}
      aria-valuenow={Math.round(pos)}
      aria-valuetext={`${formatClock(pos)} de ${formatClock(dur)}`}
      onPointerDown={(e) => {
        if (!usable || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(timeAt(e.clientX));
      }}
      onPointerMove={(e) => {
        if (drag === null) return;
        setDrag(timeAt(e.clientX));
      }}
      onPointerUp={(e) => {
        if (drag === null) return;
        commit(timeAt(e.clientX));
      }}
      onPointerCancel={() => drag !== null && commit(drag)}
      onLostPointerCapture={() => drag !== null && commit(drag)}
      onKeyDown={(e) => {
        if (!usable) return;
        const keys: Record<string, number> = { ArrowRight: 5, ArrowLeft: -5, ArrowUp: 5, ArrowDown: -5 };
        const step = keys[e.key];
        let t: number | null = null;
        if (step) t = Math.max(0, Math.min(dur, el.currentTime + step));
        if (e.key === 'Home') t = 0;
        if (e.key === 'End') t = Math.max(0, dur - 0.05);
        if (t === null) return;
        e.preventDefault();
        e.stopPropagation();
        commit(t);
      }}
    >
      <div className="seek-track">
        <div className="seek-fill" style={{ width: `${pct}%` }} />
        <div className="seek-thumb" style={{ left: `${pct}%` }} />
      </div>
    </div>
  );
}

export function MediaControls({ el, fallbackDuration, title, extra }: { el: HTMLMediaElement | null; fallbackDuration: number | null; title?: string; extra?: ReactNode }) {
  useMediaTick(el);
  // El bucle no dispara eventos del elemento: se guarda en el estado para que el botón refleje lo real.
  const [loop, setLoop] = useState(false);
  const [seekProblem, setSeekProblem] = useState<string | null>(null);
  useEffect(() => {
    if (el) el.loop = loop;
  }, [el, loop]);
  if (!el) return null;
  const dur = mediaDuration(el, fallbackDuration);
  const ready = el.readyState >= 1;
  const ended = el.ended || (dur > 0 && el.paused && el.currentTime >= dur - 0.05);
  const buffering = !el.paused && el.readyState < 3;
  const toggle = () => {
    if (el.paused) {
      if (ended) el.currentTime = 0; // al terminar, "reproducir" vuelve a empezar
      void el.play().catch(() => undefined);
    } else el.pause();
  };
  // Dos filas: arriba el título y la barra de tiempo a todo el ancho; abajo los botones. Así la duración y el
  // volumen nunca compiten por el mismo espacio (antes se solapaban en paneles estrechos).
  return (
    <div className="media-controls mc-stack">
      {title && (
        <div className="mc-title" title={title}>
          <span className="mc-name">{title}</span>
          {ended && <span className="mc-state">Terminado</span>}
          {buffering && <span className="mc-state">Cargando…</span>}
          {seekProblem && <span className="mc-state warn" title={seekProblem}>Sin saltos</span>}
        </div>
      )}
      <div className="mc-seekrow">
        <SeekBar el={el} dur={dur} onSeekProblem={setSeekProblem} />
      </div>
      <div className="mc-buttons">
        <button className="icon-btn" onClick={toggle} disabled={!ready} title={el.paused ? (ended ? 'Volver a reproducir' : 'Reproducir (Espacio)') : 'Pausa (Espacio)'} aria-label={el.paused ? 'Reproducir' : 'Pausa'}>
          {el.paused ? <IconPlay /> : <IconPause />}
        </button>
        <span className="mc-time">
          <span className="time" aria-label="Tiempo transcurrido">{formatClock(Math.min(el.currentTime, dur || el.currentTime))}</span>
          <span className="time-sep">/</span>
          <span className="time" aria-label="Duración">{dur ? formatClock(dur) : '--:--'}</span>
        </span>
        <span className="mc-spacer" />
        <span className="mc-volume">
          <button className="icon-btn" onClick={() => (el.muted = !el.muted)} title={el.muted ? 'Activar sonido' : 'Silenciar'} aria-label={el.muted ? 'Activar sonido' : 'Silenciar'}>
            {el.muted || el.volume === 0 ? <IconMute /> : <IconVolume />}
          </button>
          <input
            className="vol"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={el.muted ? 0 : el.volume}
            onChange={(e) => {
              el.volume = Number(e.target.value);
              el.muted = el.volume === 0;
            }}
            aria-label="Volumen"
          />
        </span>
        <button className={`icon-btn ${loop ? 'on' : ''}`} onClick={() => setLoop((l) => !l)} title={loop ? 'Bucle activado' : 'Repetir en bucle'} aria-pressed={loop}>
          <IconLoop />
        </button>
        {extra}
      </div>
    </div>
  );
}

/** Mensaje claro según la causa real del error (archivo ausente, dañado o formato no compatible). */
export async function describeMediaError(asset: Asset, el: HTMLMediaElement | null): Promise<{ kind: 'missing' | 'damaged' | 'unsupported' | 'read'; message: string }> {
  try {
    const check = await window.krea.files.dragCheck([asset.id]);
    if (check.unavailable.length) return { kind: 'missing', message: 'El archivo no se encuentra en el disco (movido, borrado o en una unidad desconectada).' };
  } catch {
    /* seguimos con el código de error */
  }
  if (asset.metaStatus === 'error') return { kind: 'damaged', message: `El archivo parece dañado: ni el reproductor ni FFmpeg pueden leerlo. ${asset.metaError ?? ''}`.trim() };
  const code = el?.error?.code;
  const codec = [asset.videoCodec, asset.audioCodec].filter(Boolean).join(' / ');
  if (code === 2) return { kind: 'read', message: 'No se pudo leer el archivo. Si está en una unidad externa o de red, comprueba que siga conectada.' };
  if (code === 3) return { kind: 'damaged', message: `El reproductor no pudo decodificar el archivo: puede estar dañado o usar un códec no compatible${codec ? ` (${codec})` : ''}.` };
  return { kind: 'unsupported', message: `El reproductor integrado no admite este formato${codec ? ` (${codec}, .${asset.ext})` : ` (.${asset.ext})`}.` };
}
