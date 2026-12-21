// Vista previa de un material PBR aplicado a una esfera, un plano o un cubo, a partir de sus mapas reales.
import { useEffect, useRef, useState } from 'react';
import type { Asset, MapRole } from '../../../shared/types';
import { createViewerIn, type MapSlot, type Viewer3D } from '../../lib/gl3d/renderer';
import { cube, plane, sphere } from '../../lib/gl3d/primitives';
import { browserImage, MAP_ROLE_LABEL, imageUrl, thumbUrl } from '../../lib/format';
import { IconCube, IconRefresh, IconSphere } from '../Icons';

const SLOT: Partial<Record<MapRole, MapSlot>> = {
  basecolor: 'base', normal: 'normal', roughness: 'rough', metallic: 'metal', ao: 'ao', displacement: 'disp', packed: 'packed',
};
type Shape = 'sphere' | 'plane' | 'cube';

/** URL utilizable por WebGL: el original si el navegador lo decodifica; si no (TGA, TIFF, EXR…), la miniatura. */
export function textureUrl(a: Asset): { url: string; reduced: boolean } | null {
  if (browserImage(a.ext)) return { url: imageUrl(a), reduced: false };
  if (a.hasThumb) return { url: thumbUrl(a), reduced: true };
  return null;
}

export function MaterialPreview({ members }: { members: Asset[] }) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(0);
  const viewer = useRef<Viewer3D | null>(null);
  const [shape, setShape] = useState<Shape>('sphere');
  const [disabled, setDisabled] = useState<Set<number>>(new Set());
  const [disp, setDisp] = useState(0.04);
  const [tiling, setTiling] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const key = members.map((m) => `${m.id}:${m.thumbRev}`).join(',');

  useEffect(() => {
    try {
      viewer.current = createViewerIn(host.current!);
      viewer.current.autoRotate = true;
      setReady((r) => r + 1);
    } catch (e) {
      setError((e as Error).message);
    }
    return () => {
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    const mesh = shape === 'sphere' ? sphere() : shape === 'plane' ? plane() : cube();
    void v.setScene({ meshes: [mesh], warnings: [], format: '' }).then(() => {
      if (shape === 'plane') {
        v.pitch = 0.9;
        v.distance *= 0.85;
      }
    });
  }, [shape, ready]);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    let alive = true;
    const n: string[] = [];
    (async () => {
      const used = new Set<MapSlot>();
      for (const m of members) {
        const slot = m.mapRole ? SLOT[m.mapRole] : undefined;
        if (!slot) {
          if (m.mapRole) n.push(`${MAP_ROLE_LABEL[m.mapRole]} no se aplica en la vista previa`);
          continue;
        }
        if (used.has(slot) || disabled.has(m.id)) continue;
        const t = textureUrl(m);
        if (!t) {
          n.push(`${m.fileName}: formato sin vista previa`);
          continue;
        }
        if (t.reduced) n.push(`${MAP_ROLE_LABEL[m.mapRole!]} se muestra a resolución reducida`);
        used.add(slot);
        try {
          await v.setMap(slot, { url: t.url });
          if (slot === 'normal') v.normalFlipY = /(^|[_\-\s.])dx([_\-\s.]|$)|directx/i.test(m.fileName) ? -1 : 1;
        } catch {
          n.push(`No se pudo cargar ${m.fileName}`);
        }
        if (!alive) return;
      }
      for (const s of ['base', 'normal', 'rough', 'metal', 'ao', 'disp', 'packed'] as MapSlot[]) if (!used.has(s)) await v.setMap(s, null);
      if (alive) setNotes([...new Set(n)]);
    })();
    return () => {
      alive = false;
    };
  }, [key, disabled, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!viewer.current) return;
    viewer.current.dispScale = disp;
    viewer.current.uvScale = [tiling, tiling];
    viewer.current.requestRender();
  }, [disp, tiling, ready]);

  const hasDisp = members.some((m) => m.mapRole === 'displacement');
  return (
    <div className="player material">
      <div className="model-stage bg-dark">
        <div ref={host} className="model-host" />
        {error && <div className="stage-error"><p>{error}</p></div>}
      </div>
      <div className="media-controls">
        <div className="seg small">
          <button className={shape === 'sphere' ? 'on' : ''} onClick={() => setShape('sphere')} title="Esfera"><IconSphere size={14} /></button>
          <button className={shape === 'plane' ? 'on' : ''} onClick={() => setShape('plane')} title="Plano">▭</button>
          <button className={shape === 'cube' ? 'on' : ''} onClick={() => setShape('cube')} title="Cubo"><IconCube size={14} /></button>
        </div>
        <button className="icon-btn" onClick={() => viewer.current?.resetView()} title="Restablecer vista"><IconRefresh /></button>
        <label className="tiny muted mat-slider">
          Repetición
          <input type="range" min={1} max={6} step={1} value={tiling} onChange={(e) => setTiling(Number(e.target.value))} />
        </label>
        {hasDisp && (
          <label className="tiny muted mat-slider">
            Relieve
            <input type="range" min={0} max={0.2} step={0.005} value={disp} onChange={(e) => setDisp(Number(e.target.value))} />
          </label>
        )}
      </div>
      <div className="map-toggles">
        {members.filter((m) => m.mapRole && SLOT[m.mapRole]).map((m) => (
          <label key={m.id} className="check tiny">
            <input
              type="checkbox"
              checked={!disabled.has(m.id)}
              onChange={(e) =>
                setDisabled((d) => {
                  const nd = new Set(d);
                  if (e.target.checked) nd.delete(m.id);
                  else nd.add(m.id);
                  return nd;
                })
              }
            />
            {MAP_ROLE_LABEL[m.mapRole!]}
          </label>
        ))}
      </div>
      <p className="tiny muted mat-note">
        Aproximación de vista previa con iluminación de estudio; cada programa (Blender, Unreal, etc.) lo renderizará a su manera.
        {notes.length > 0 && <> {notes.join(' · ')}.</>}
      </p>
    </div>
  );
}
