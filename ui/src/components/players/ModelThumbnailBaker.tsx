// Genera en segundo plano las miniaturas de los modelos 3D que aún no tienen (una a una, en un canvas oculto).
// FFmpeg no puede renderizar 3D; por eso se hace con el mismo visor WebGL de la interfaz.
import { useEffect, useRef, useState } from 'react';
import { isAnythingPlaying } from '../../lib/media-bus';
import type { Asset } from '../../../shared/types';
import { Viewer3D } from '../../lib/gl3d/renderer';
import { canPreviewModel, loadAssetModel } from '../../lib/gl3d/source';

const api = window.krea;
const MAX_BYTES = 80 * 1024 * 1024; // los modelos muy pesados reciben miniatura al abrirlos en el visor

export function ModelThumbnailBaker({ assets }: { assets: Asset[] }) {
  const tried = useRef(new Set<number>());
  const [busy, setBusy] = useState(false);
  // No compite con la reproducción: mientras suena audio o vídeo, espera.
  const [, recheck] = useState(0);
  useEffect(() => {
    const t = setInterval(() => isAnythingPlaying() || recheck((x) => x + 1), 3000);
    return () => clearInterval(t);
  }, []);
  const next = busy || isAnythingPlaying() ? undefined : assets.find((a) => canPreviewModel(a) && !a.hasThumb && !a.missing && a.size <= MAX_BYTES && !tried.current.has(a.id));

  useEffect(() => {
    if (!next) return;
    tried.current.add(next.id);
    setBusy(true);
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:-10000px;top:0;width:480px;height:270px;pointer-events:none';
    document.body.appendChild(canvas);
    let v: Viewer3D | null = null;
    (async () => {
      try {
        v = new Viewer3D(canvas, { preserve: true, interactive: false });
        await v.setScene(await loadAssetModel(next));
        await new Promise((r) => requestAnimationFrame(r));
        await api.media.saveThumbnail(next.id, v.snapshot());
      } catch {
        /* sin miniatura: la tarjeta muestra el icono del formato */
      } finally {
        v?.dispose(true);
        canvas.remove();
        setTimeout(() => setBusy(false), 150); // pequeña pausa para no competir con la interfaz
      }
    })();
  }, [next?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
