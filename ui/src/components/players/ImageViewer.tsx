import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../../shared/types';
import { browserImage, imageUrl, thumbUrl } from '../../lib/format';
import { IconChroma, IconZoomIn, IconZoomOut } from '../Icons';
import { ChromaCanvas, ChromaControls, chromaStageClass, chromaStageStyle, useAnimatedImageCanvas, useAutoKeyOnEnable, useChroma, type ChromaSource } from './ChromaCanvas';

const BGS = ['checker', 'dark', 'light'] as const;

export function ImageViewer({ asset, chromaAllowed = false, height }: { asset: Asset; chromaAllowed?: boolean; height?: number }) {
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [bg, setBg] = useState<(typeof BGS)[number]>('checker');
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const chroma = useChroma(asset.id);
  useEffect(() => {
    setZoom('fit');
    setFailed(false);
    setNatural(null);
  }, [asset.id]);
  // Formatos que Chromium no muestra (TIFF, PSD, HEIC, TGA, EXR…): se usa la miniatura generada por FFmpeg.
  const usingThumb = !(browserImage(asset.ext) && !failed);
  const src = !usingThumb ? imageUrl(asset) : asset.hasThumb ? thumbUrl(asset) : null;
  const animated = (asset.ext === 'gif' || asset.ext === 'webp') && !usingThumb;
  const frames = useAnimatedImageCanvas(animated ? src : null, chroma.enabled);
  const source: ChromaSource | null = animated ? frames ?? imgEl : imgEl;
  useAutoKeyOnEnable(chroma, source);

  const scale = zoom === 'fit' ? undefined : zoom;
  const step = (dir: 1 | -1) => {
    const cur = zoom === 'fit' ? (natural && box.current ? Math.min(box.current.clientWidth / natural.w, box.current.clientHeight / natural.h) : 1) : zoom;
    setZoom(Math.min(16, Math.max(0.05, cur * (dir > 0 ? 1.25 : 0.8))));
  };
  const stageBg = chroma.enabled ? chromaStageClass(chroma) : `bg-${bg}`;
  return (
    <div className="player image">
      <div
        ref={box}
        className={`img-stage ${stageBg} ${zoom === 'fit' ? 'fit' : 'zoomed'}`}
        style={{ ...(height ? { height } : {}), ...chromaStageStyle(chroma) }}
        onWheel={(e) => {
          if (!e.ctrlKey) return;
          e.preventDefault();
          step(e.deltaY < 0 ? 1 : -1);
        }}
      >
        {src ? (
          <img
            key={src}
            ref={setImgEl}
            src={src}
            draggable={false}
            crossOrigin="anonymous"
            className={chroma.enabled ? 'hidden-under' : ''}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            style={scale && natural ? { width: natural.w * scale, height: natural.h * scale, maxWidth: 'none', maxHeight: 'none' } : undefined}
            alt={asset.displayName}
          />
        ) : (
          <div className="stage-error"><p>Este formato no se puede previsualizar aquí. Usa «Abrir externamente».</p></div>
        )}
        {chroma.enabled && source && <ChromaCanvas source={source} opts={chroma.opts} onPick={(color) => chroma.setOpts((o) => ({ ...o, color }))} />}
        {chroma.enabled && <span className="stage-badge chroma">Chroma · solo vista previa</span>}
        {usingThumb && src && <span className="stage-badge">Vista reducida (miniatura) · el original no se modifica</span>}
      </div>
      <div className="media-controls">
        <button className="icon-btn" onClick={() => step(-1)} title="Alejar (Ctrl+rueda)" disabled={chroma.enabled}><IconZoomOut /></button>
        <button className="btn small ghost" onClick={() => setZoom('fit')} disabled={chroma.enabled}>Ajustar</button>
        <button className="btn small ghost" onClick={() => setZoom(1)} disabled={chroma.enabled}>100%</button>
        <button className="icon-btn" onClick={() => step(1)} title="Acercar (Ctrl+rueda)" disabled={chroma.enabled}><IconZoomIn /></button>
        <span className="tiny muted">{zoom === 'fit' ? 'Ajustado' : `${Math.round(zoom * 100)}%`}</span>
        <div className="fb-spacer" />
        {!chroma.enabled &&
          BGS.map((b) => (
            <button key={b} className={`swatch sw-${b} ${bg === b ? 'on' : ''}`} onClick={() => setBg(b)} title={{ checker: 'Cuadrícula de transparencia', dark: 'Fondo oscuro', light: 'Fondo claro' }[b]} />
          ))}
        {chromaAllowed && (
          <button className={`icon-btn ${chroma.enabled ? 'on' : ''}`} onClick={() => chroma.setEnabled(!chroma.enabled)} title="Vista previa de chroma key (activar/desactivar)">
            <IconChroma />
          </button>
        )}
      </div>
      {chroma.enabled && <ChromaControls chroma={chroma} source={source} />}
    </div>
  );
}
