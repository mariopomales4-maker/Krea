// Vista previa interactiva de modelos 3D (glb, gltf, obj, stl, ply). Otros formatos muestran una ficha, sin simular un visor.
import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../../../shared/types';
import { createViewerIn, type Viewer3D } from '../../lib/gl3d/renderer';
import { canPreviewModel, loadAssetModel, MAX_PREVIEW_BYTES } from '../../lib/gl3d/source';
import { sceneStats, type SceneStats } from '../../lib/gl3d/types';
import { formatBytes } from '../../lib/format';
import { IconAlert, IconCube, IconRefresh } from '../Icons';

const api = window.krea;

export function ModelViewer({ asset }: { asset: Asset }) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer3D | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'unsupported' | 'toobig'>('loading');
  const [error, setError] = useState('');
  const [stats, setStats] = useState<SceneStats | null>(null);
  const [format, setFormat] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [bg, setBg] = useState<'dark' | 'light' | 'checker'>('dark');
  const [spin, setSpin] = useState(false);

  useEffect(() => {
    if (!canPreviewModel(asset)) return setState('unsupported');
    if (asset.size > MAX_PREVIEW_BYTES) return setState('toobig');
    let alive = true;
    setState('loading');
    setWarnings([]);
    let v: Viewer3D | null = null;
    (async () => {
      try {
        v = createViewerIn(host.current!);
        viewer.current = v;
        const scene = await loadAssetModel(asset);
        if (!alive) return;
        const w = await v.setScene(scene);
        if (!alive) return;
        setStats(sceneStats(scene));
        setFormat(scene.format);
        setWarnings([...scene.warnings, ...w]);
        setState('ready');
        // Si aún no hay miniatura, se aprovecha la carga para crearla.
        if (!asset.hasThumb) {
          requestAnimationFrame(() => {
            if (!alive || !v) return;
            api.media.saveThumbnail(asset.id, v.snapshot()).catch(() => undefined);
          });
        }
      } catch (e) {
        if (!alive) return;
        const msg = (e as Error).message;
        setError(/HTTP 404/.test(msg) ? 'el archivo no está en el disco (movido, borrado o en una unidad desconectada).' : msg);
        setState('error');
      }
    })();
    return () => {
      alive = false;
      v?.dispose();
      viewer.current = null;
    };
  }, [asset.id, asset.mtimeMs]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (viewer.current) viewer.current.autoRotate = spin;
  }, [spin, state]);

  if (state === 'unsupported' || state === 'toobig') {
    return (
      <div className="model-card">
        <IconCube size={34} />
        <div className="mc-ext">.{asset.ext}</div>
        <h4>{state === 'toobig' ? 'Archivo demasiado grande para la vista previa' : 'Sin vista previa 3D para este formato'}</h4>
        <p className="small muted">
          {state === 'toobig'
            ? `Pesa ${formatBytes(asset.size)}. Se cataloga y se puede arrastrar igualmente.`
            : 'Krea puede previsualizar GLB, glTF, OBJ, STL y PLY. Este archivo se cataloga, se busca y se puede arrastrar, pero no se dibuja aquí.'}
        </p>
      </div>
    );
  }

  return (
    <div className="player model">
      <div className={`model-stage bg-${bg}`}>
        <div ref={host} className="model-host" />
        {state === 'loading' && <div className="stage-overlay muted small">Cargando modelo…</div>}
        {state === 'error' && (
          <div className="stage-error">
            <IconAlert size={24} />
            <p>No se pudo mostrar el modelo: {error}</p>
            <p className="tiny muted">
              {/disco/.test(error) ? 'Relocalízalo desde el menú «…» para volver a usarlo.' : 'El archivo no se modifica. Puedes seguir arrastrándolo o abrirlo en tu programa 3D.'}
            </p>
          </div>
        )}
      </div>
      <div className="media-controls">
        <button className="icon-btn" onClick={() => viewer.current?.resetView()} title="Restablecer vista"><IconRefresh /></button>
        <button className={`btn small ghost ${spin ? 'on' : ''}`} onClick={() => setSpin((s) => !s)}>Girar solo</button>
        <span className="tiny muted model-help">Arrastra para girar · rueda para zoom · Mayús o clic derecho para mover</span>
        <div className="fb-spacer" />
        {(['dark', 'light', 'checker'] as const).map((b) => (
          <button key={b} className={`swatch sw-${b} ${bg === b ? 'on' : ''}`} onClick={() => setBg(b)} title={{ dark: 'Fondo oscuro', light: 'Fondo claro', checker: 'Cuadrícula' }[b]} />
        ))}
      </div>
      {stats && (
        <div className="model-stats tiny">
          <span>{format}</span>
          <span>{stats.meshes} malla(s)</span>
          <span>{stats.vertices.toLocaleString('es')} vértices</span>
          <span>{stats.triangles.toLocaleString('es')} triángulos</span>
          <span>
            {stats.size.map((x) => (Math.round(x * 100) / 100).toLocaleString('es')).join(' × ')} u
          </span>
        </div>
      )}
      {warnings.length > 0 && <div className="notice warn small">{warnings.join(' · ')}</div>}
    </div>
  );
}
