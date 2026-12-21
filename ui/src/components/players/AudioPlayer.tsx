import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../../shared/types';
import { usePlayableSource } from '../../lib/media-source';
import { useApp } from '../../App';
import { MediaControls, describeMediaError, mediaDuration, useMediaBinding, useMediaTick } from './Controls';
import { IconAlert, IconExternal } from '../Icons';

const api = window.krea;

function Waveform({ peaks, el, fallback }: { peaks: number[] | null; el: HTMLAudioElement | null; fallback: number | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useMediaTick(el);
  const dur = mediaDuration(el, fallback);
  const progress = el && dur > 0 ? Math.min(1, el.currentTime / dur) : 0;
  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth * dpr;
    const h = cv.clientHeight * dpr;
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);
    const styles = getComputedStyle(cv);
    const played = styles.getPropertyValue('--accent').trim() || '#e11d2e';
    const rest = 'rgba(255,255,255,0.28)';
    const data = peaks ?? [];
    const bars = Math.max(1, Math.floor(w / (3 * dpr)));
    for (let i = 0; i < bars; i++) {
      const p = data.length ? data[Math.floor((i / bars) * data.length)] : 0.04;
      const bh = Math.max(2 * dpr, p * h * 0.92);
      ctx.fillStyle = i / bars < progress ? played : rest;
      ctx.fillRect(i * 3 * dpr, (h - bh) / 2, 2 * dpr, bh);
    }
  }, [peaks, progress]);
  return (
    <canvas
      ref={canvas}
      className="waveform"
      onClick={(e) => {
        if (!el || !dur || el.readyState < 1) return;
        const r = e.currentTarget.getBoundingClientRect();
        el.currentTime = Math.max(0, Math.min(dur, ((e.clientX - r.left) / r.width) * dur));
      }}
      title="Clic para desplazarte"
    />
  );
}

export function AudioPlayer({ asset }: { asset: Asset }) {
  const { actions } = useApp();
  const [el, setEl] = useState<HTMLAudioElement | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [error, setError] = useState<{ kind: string; message: string } | null>(null);
  const [useProxy, setUseProxy] = useState(false);
  const [proxyBusy, setProxyBusy] = useState(false);
  useMediaBinding(el, asset.id);
  const source = usePlayableSource(asset, useProxy, asset.thumbRev);

  useEffect(() => {
    let alive = true;
    setPeaks(null);
    setError(null);
    setUseProxy(false);
    if (asset.hasWaveform) api.media.waveform(asset.id).then((p) => alive && setPeaks(p));
    else if (asset.metaStatus !== 'error') api.media.prioritize(asset.id);
    return () => {
      alive = false;
    };
  }, [asset.id, asset.hasWaveform, asset.metaStatus]);

  return (
    <div className="player audio">
      <div className="wave-stage">
        <Waveform peaks={peaks} el={el} fallback={asset.duration} />
        {!peaks && !error && <span className="wave-note tiny muted">{asset.metaStatus === 'error' ? 'Forma de onda no disponible' : 'Generando forma de onda…'}</span>}
        {error && (
          <div className="stage-error">
            <IconAlert size={22} />
            <p>{error.message}</p>
            <div className="row-btns">
              {error.kind === 'missing' && <button className="btn small primary" onClick={() => actions.relocate(asset.id)}>Buscar el archivo…</button>}
              {error.kind === 'unsupported' && asset.metaStatus === 'ok' && (
                <button
                  className="btn small primary"
                  disabled={proxyBusy}
                  onClick={async () => {
                    setProxyBusy(true);
                    const r = await api.media.makeProxy(asset.id);
                    setProxyBusy(false);
                    if (r.ok) {
                      setError(null);
                      setUseProxy(true);
                    } else actions.run(async () => { throw new Error(r.error); });
                  }}
                >
                  {proxyBusy ? 'Convirtiendo…' : 'Convertir para escucharlo aquí'}
                </button>
              )}
              <button className="btn small" onClick={() => actions.run(async () => { const r = await api.files.openExternal(asset.id); if (!r.ok) throw new Error(r.error); })}>
                <IconExternal size={14} /> Abrir externamente
              </button>
            </div>
          </div>
        )}
      </div>
      <audio
        key={`${asset.id}:${useProxy}:${source.mode}`}
        ref={setEl}
        src={source.src ?? undefined}
        preload="metadata"
        onError={(e) => {
          const target = e.currentTarget;
          if (!target.getAttribute('src')) return;
          const code = target.error?.code;
          void source.onMediaError(code).then((switched) => {
            if (!switched) void describeMediaError(asset, target).then(setError);
          });
        }}
        onLoadedMetadata={(e) => {
          if (asset.duration === null && Number.isFinite(e.currentTarget.duration))
            api.library.reportClientMeta(asset.id, { duration: e.currentTarget.duration });
        }}
      />
      {useProxy && <div className="tiny muted proxy-note">Escuchando una copia convertida solo para la vista previa. Al arrastrar se entrega el original.</div>}
      <MediaControls el={el} fallbackDuration={asset.duration}
        title={asset.displayName} />
    </div>
  );
}
