import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../../shared/types';
import { usePlayableSource } from '../../lib/media-source';
import { codecName, videoCodecUnsupported } from '../../lib/playability';
import { PlaybackStatsPanel } from './PlaybackStats';
import { useApp } from '../../App';
import { MediaControls, describeMediaError, useMediaBinding } from './Controls';
import { ChromaCanvas, ChromaControls, chromaStageClass, chromaStageStyle, useAutoKeyOnEnable, useChroma } from './ChromaCanvas';
import { IconAlert, IconChroma, IconExternal } from '../Icons';

const api = window.krea;

export function VideoPlayer({ asset, chromaAllowed }: { asset: Asset; chromaAllowed: boolean }) {
  const { actions } = useApp();
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [error, setError] = useState<{ kind: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showStats, setShowStats] = useState(false);
  const [useProxy, setUseProxy] = useState(false);
  const [proxyProgress, setProxyProgress] = useState<number | null>(null);
  const chroma = useChroma(asset.id);
  const reported = useRef(false);
  useAutoKeyOnEnable(chroma, el);
  useMediaBinding(el, asset.id);

  // Códec que Chromium no puede decodificar (ProRes, Animation…): no se intenta cargar el original
  // (antes esto acababa leyendo el archivo entero en memoria). Si ya hay proxy, se usa directamente.
  const unsupported = videoCodecUnsupported(asset);
  useEffect(() => {
    setError(null);
    setLoading(!unsupported || asset.hasProxy);
    setUseProxy(unsupported && asset.hasProxy);
    setProxyProgress(null);
    reported.current = false;
  }, [asset.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (unsupported && asset.hasProxy) setUseProxy(true);
  }, [unsupported, asset.hasProxy]);

  useEffect(() => api.media.onProxyProgress((p) => p.id === asset.id && setProxyProgress(p.fraction)), [asset.id]);

  const source = usePlayableSource(asset, useProxy && asset.hasProxy, asset.thumbRev, !unsupported || (useProxy && asset.hasProxy));
  const unsupportedMsg =
    unsupported && !(useProxy && asset.hasProxy)
      ? `El reproductor integrado no puede decodificar ${codecName(asset.videoCodec)} (.${asset.ext}). Tu archivo está bien: se arrastra a Premiere sin cambios.` +
        (asset.hasAlpha ? ' Para verlo aquí, Krea puede crear una vista previa que conserva la transparencia.' : ' Para verlo aquí, Krea puede crear una vista previa.')
      : null;
  const src = source.src ?? undefined;
  const shownError = error ?? (unsupportedMsg ? { kind: 'codec', message: unsupportedMsg } : null);

  const makeProxy = async () => {
    setProxyProgress(0);
    const r = await api.media.makeProxy(asset.id);
    setProxyProgress(null);
    if (r.ok) {
      setUseProxy(true);
      setError(null);
    } else actions.run(async () => { throw new Error(`No se pudo generar el proxy: ${r.error}`); });
  };

  // Un vídeo con alfa (p. ej. WebM VP9 con transparencia) se muestra sobre cuadrícula aunque el chroma esté apagado.
  const stageClass = chroma.enabled ? chromaStageClass(chroma) : asset.hasAlpha ? 'checker' : '';

  return (
    <div className="player video">
      <div className={`stage ${stageClass}`} style={chromaStageStyle(chroma)}>
        <video
          key={src}
          ref={setEl}
          src={src}
          preload="metadata"
          playsInline
          crossOrigin="anonymous"
          className={chroma.enabled ? 'hidden-under' : ''}
          onError={(e) => {
            const target = e.currentTarget;
            if (!target.getAttribute('src')) return; // liberado a propósito
            const code = target.error?.code;
            void source.onMediaError(code).then((switched) => {
              if (switched) return; // probando la siguiente fuente (servidor local caído)
              setLoading(false);
              void describeMediaError(asset, target).then(setError);
            });
          }}
          onLoadedData={() => setLoading(false)}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setError(null);
            if (!reported.current && (asset.duration === null || asset.width === null)) {
              reported.current = true;
              api.library.reportClientMeta(asset.id, {
                duration: Number.isFinite(v.duration) ? v.duration : undefined,
                width: v.videoWidth || undefined,
                height: v.videoHeight || undefined,
              });
            }
          }}
        />
        {chroma.enabled && el && <ChromaCanvas source={el} opts={chroma.opts} onPick={(color) => chroma.setOpts((o) => ({ ...o, color }))} />}
        {chroma.enabled && <span className="stage-badge chroma">Chroma · solo vista previa</span>}
        {loading && !shownError && <div className="stage-overlay muted small">Cargando vídeo…</div>}
        {useProxy && <span className="stage-badge">PROXY de vista previa · al arrastrar se entrega el original</span>}
        {shownError && (
          <div className="stage-error">
            <IconAlert size={26} />
            <p>{shownError.message}</p>
            <div className="row-btns">
              {shownError.kind === 'missing' ? (
                <button className="btn small primary" onClick={() => actions.relocate(asset.id)}>Buscar el archivo…</button>
              ) : shownError.kind === 'read' ? (
                <button className="btn small primary" onClick={() => { setError(null); setLoading(true); el?.load(); }}>Reintentar</button>
              ) : asset.metaStatus === 'error' ? null : asset.hasProxy && !useProxy ? (
                <button className="btn small primary" onClick={() => setUseProxy(true)}>Usar proxy existente</button>
              ) : (
                <button className="btn small primary" disabled={proxyProgress !== null} onClick={makeProxy}>
                  {proxyProgress !== null
                    ? `Generando vista previa… ${Math.round(proxyProgress * 100)}%`
                    : asset.hasAlpha ? 'Generar vista previa (conserva la transparencia)' : 'Generar proxy de vista previa'}
                </button>
              )}
              <button className="btn small" onClick={() => actions.run(async () => { const r = await api.files.openExternal(asset.id); if (!r.ok) throw new Error(r.error); })}>
                <IconExternal size={14} /> Abrir externamente
              </button>
            </div>
            <p className="tiny muted">
              {asset.hasAlpha
                ? 'La vista previa (WebM VP9 con transparencia, ≤720p) solo se usa dentro de Krea. El original nunca se modifica ni se reemplaza.'
                : 'El proxy (H.264, ≤720p) solo se usa para previsualizar. El original nunca se modifica ni se reemplaza.'}
            </p>
          </div>
        )}
      </div>
      <MediaControls
        el={el}
        fallbackDuration={asset.duration}
        title={asset.displayName}
        extra={
          <>
            <button className={`icon-btn ${showStats ? 'on' : ''}`} title="Diagnóstico de reproducción (fluidez)" aria-label="Diagnóstico de reproducción" onClick={() => setShowStats((x) => !x)}>
              <span style={{ fontWeight: 700, fontSize: 12 }}>i</span>
            </button>
            {chromaAllowed && (
              <button className={`icon-btn ${chroma.enabled ? 'on' : ''}`} onClick={() => chroma.setEnabled(!chroma.enabled)} title="Vista previa de chroma key (activar/desactivar)">
                <IconChroma />
              </button>
            )}
          </>
        }
      />
      {showStats && <PlaybackStatsPanel el={el} nominalFps={asset.fps} mode={source.mode} chroma={chroma.enabled} onClose={() => setShowStats(false)} />}
      {asset.hasProxy && !shownError && (
        <label className="check tiny">
          <input type="checkbox" checked={useProxy} onChange={(e) => setUseProxy(e.target.checked)} /> Previsualizar con proxy
        </label>
      )}
      {chromaAllowed && !chroma.enabled && !shownError && (
        <button className="btn small ghost chroma-hint" onClick={() => chroma.setEnabled(true)}>
          <IconChroma size={14} /> Previsualizar con chroma key
        </button>
      )}
      {chroma.enabled && <ChromaControls chroma={chroma} source={el} />}
    </div>
  );
}
