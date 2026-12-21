import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { Asset } from '../../shared/types';
import { useApp } from '../App';
import { useUi } from './Overlays';
import { formatBytes, formatDate, formatDuration, KIND_LABEL, resolutionLabel } from '../lib/format';
import { VideoPlayer } from './players/VideoPlayer';
import { AudioPlayer } from './players/AudioPlayer';
import { ImageViewer } from './players/ImageViewer';
import { Thumb } from './LibraryView';
import {
  IconAlert, IconCopy, IconDots, IconExternal, IconFolder, IconLayers, IconStar, IconTag, IconTray, IconX, KindIcon,
} from './Icons';
import { DragHandle } from './DragHandle';
import { ModelViewer } from './players/ModelViewer';
import { MaterialPreview } from './players/MaterialPreview';
import type { DependencyInfo } from '../../shared/types';
import { MAP_ROLE_LABEL } from '../lib/format';
import { folderOptions } from '../lib/folders';
import { MusicPanel } from './MusicPanel';

const api = window.krea;

export function TagEditor({ tags, onChange, suggestions }: { tags: string[]; onChange: (t: string[]) => void; suggestions: string[] }) {
  const [input, setInput] = useState('');
  const add = (raw: string) => {
    const parts = raw.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
    const next = [...tags];
    for (const p of parts) if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) next.push(p.slice(0, 60));
    if (next.length !== tags.length) onChange(next);
    setInput('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(input);
    } else if (e.key === 'Backspace' && !input && tags.length) onChange(tags.slice(0, -1));
  };
  const listId = useMemo(() => `tags-${Math.random().toString(36).slice(2)}`, []);
  return (
    <div className="tag-editor">
      {tags.map((t) => (
        <span key={t} className="tag">
          #{t}
          <button onClick={() => onChange(tags.filter((x) => x !== t))} title="Quitar etiqueta">
            <IconX size={11} />
          </button>
        </span>
      ))}
      <input
        value={input}
        list={listId}
        placeholder={tags.length ? '' : 'Añadir etiqueta y Enter'}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => input.trim() && add(input)}
      />
      <datalist id={listId}>
        {suggestions.filter((s) => !tags.includes(s)).slice(0, 50).map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}

/** Campo de texto que guarda al salir (blur) o con Ctrl+Enter. */
function SaveField(p: { label: string; value: string; multiline?: boolean; placeholder?: string; max?: number; onSave: (v: string) => void }) {
  const [v, setV] = useState(p.value);
  useEffect(() => setV(p.value), [p.value]);
  const commit = () => v !== p.value && p.onSave(v);
  return (
    <label className="field">
      <span>{p.label}</span>
      {p.multiline ? (
        <textarea value={v} maxLength={p.max ?? 5000} placeholder={p.placeholder} rows={3} onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && commit()} />
      ) : (
        <input value={v} maxLength={p.max ?? 500} placeholder={p.placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
      )}
    </label>
  );
}

function Meta({ k, v }: { k: string; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

function SinglePreview({ asset }: { asset: Asset }) {
  const { state, actions } = useApp();
  const ui = useUi();
  const [showLicense, setShowLicense] = useState(!!(asset.source || asset.license || asset.attribution));
  useEffect(() => setShowLicense(!!(asset.source || asset.license || asset.attribution)), [asset.id]);
  const update = (patch: Parameters<typeof api.library.update>[1]) => actions.run(() => api.library.update(asset.id, patch));
  const inTray = state.tray.includes(asset.id);
  const category = state.categories.find((c) => c.id === asset.categoryId);
  const chromaAllowed = !!category?.chroma;
  const [deps, setDeps] = useState<DependencyInfo | null>(null);
  useEffect(() => {
    setDeps(null);
    if (asset.kind === 'model' && !asset.missing) api.files.dependencies(asset.id).then(setDeps).catch(() => undefined);
  }, [asset.id, asset.missing, asset.mtimeMs]);
  const depCount = deps?.files.filter((f) => f.exists).length ?? 0;

  const more = (e: MouseEvent) =>
    ui.menu(e, [
      { label: 'Abrir con la aplicación predeterminada', onClick: () => actions.run(async () => { const r = await api.files.openExternal(asset.id); if (!r.ok) throw new Error(r.error); }) },
      { label: 'Copiar a una carpeta…', onClick: () => actions.exportToFolder([asset.id]) },
      ...(asset.kind === 'model'
        ? [{ label: 'Copiar con archivos relacionados…', onClick: () => actions.exportModel(asset.id) }]
        : []),
      { label: 'Añadir a colección', submenu: [...state.collections.map((c) => ({ label: c.name, onClick: () => actions.addToCollection([asset.id], c.id) })), { label: 'Nueva colección…', onClick: () => actions.newCollection([asset.id]) }] },
      ...(!asset.missing && (asset.kind === 'audio' || asset.kind === 'video') ? [{ label: 'Editar metadatos del archivo…', onClick: () => actions.editMetadata(asset.id) }] : []),
      { label: 'Relocalizar archivo…', onClick: () => actions.relocate(asset.id) },
      { label: 'Volver a analizar', onClick: () => actions.reanalyze([asset.id]) },
      { separator: true },
      { label: 'Quitar de la biblioteca', onClick: () => actions.removeRecords([asset.id]) },
      { label: 'Borrar archivo físico…', danger: true, onClick: () => actions.trashFiles([asset.id]) },
    ]);

  return (
    <div className="preview-inner">
      <div className="preview-media">
        {asset.missing ? (
          <div className="missing-box">
            <IconAlert size={30} />
            <h3>Archivo no encontrado</h3>
            <p className="muted small">{asset.path}</p>
            <p className="small">Puede que lo hayas movido, renombrado o que esté en un disco desconectado. Tus etiquetas y notas se conservan.</p>
            <div className="row-btns">
              <button className="btn primary small" onClick={() => actions.relocate(asset.id)}>Buscar archivo…</button>
              <button className="btn small" onClick={() => actions.relocateFolder()}>Buscar en una carpeta…</button>
            </div>
          </div>
        ) : asset.kind === 'video' ? (
          <VideoPlayer asset={asset} chromaAllowed={chromaAllowed} />
        ) : asset.kind === 'audio' ? (
          <AudioPlayer asset={asset} />
        ) : asset.kind === 'image' ? (
          <ImageViewer asset={asset} chromaAllowed={chromaAllowed} />
        ) : asset.kind === 'model' ? (
          <ModelViewer asset={asset} />
        ) : (
          <div className="other-box">
            <Thumb asset={asset} />
            <p className="small muted">Este tipo de archivo se cataloga, pero no se previsualiza dentro de la app.</p>
            <button className="btn small" onClick={() => actions.run(async () => { const r = await api.files.openExternal(asset.id); if (!r.ok) throw new Error(r.error); })}>
              <IconExternal size={14} /> Abrir externamente
            </button>
          </div>
        )}
      </div>

      <div className="preview-title">
        <SaveField label="" value={asset.displayName} max={200} onSave={(v) => v.trim() && update({ displayName: v.trim() })} />
        <button className={`icon-btn fav-btn ${asset.favorite ? 'on' : ''}`} onClick={() => update({ favorite: !asset.favorite })} title={asset.favorite ? 'Quitar de favoritos' : 'Favorito'}>
          <IconStar />
        </button>
      </div>
      <div className="file-line" title={asset.path}>
        <KindIcon kind={asset.kind} size={13} /> <span>{asset.fileName}</span>
      </div>

      <div className="action-row">
        <DragHandle ids={[asset.id]} revision={`${asset.mtimeMs}:${asset.missing}`} label="Arrastrar archivo" hint="Arrastra el archivo original a Premiere, Blender, el Explorador u otra app" />
        <button className={`btn ${inTray ? 'on' : ''}`} onClick={() => (inTray ? actions.removeFromTray([asset.id]) : actions.addToTray([asset.id]))}>
          <IconTray size={15} /> {inTray ? 'En bandeja' : 'A la bandeja'}
        </button>
      </div>
      {asset.kind === 'model' && depCount > 0 && (
        <DragHandle ids={[asset.id]} withDependencies revision={`${asset.mtimeMs}:${depCount}`} label={`Arrastrar con ${depCount} archivo(s) relacionado(s)`}
          hint="Incluye .bin, .mtl y texturas. Cada programa decide si acepta varios archivos al soltar." />
      )}
      <div className="action-row secondary">
        <button className="btn ghost small" disabled={asset.missing} onClick={() => api.files.showInFolder(asset.id)}><IconFolder size={14} /> Mostrar en carpeta</button>
        <button className="btn ghost small" onClick={() => actions.copyPaths([asset.id])}><IconCopy size={14} /> Copiar ruta</button>
        <button className="icon-btn" onClick={more} title="Más acciones"><IconDots /></button>
      </div>
      <p className="drag-hint tiny muted">
        {asset.kind === 'model'
          ? 'Que el programa 3D acepte el archivo al soltarlo depende de él y del formato. Si no lo acepta, usa «Mostrar en carpeta» y su menú Importar.'
          : 'También puedes arrastrar la miniatura de la biblioteca. Se entrega siempre el archivo original, sin cambios.'}
      </p>
      {asset.kind === 'model' && deps && <DependencyList deps={deps} onExport={() => actions.exportModel(asset.id)} />}

      {asset.duplicateCount > 0 && (
        <div className="notice">
          <IconCopy size={14} /> Hay {asset.duplicateCount} recurso(s) con el mismo contenido.
          <button className="link" onClick={() => actions.setNav({ view: 'duplicates' })}>Ver duplicados</button>
        </div>
      )}
      {asset.metaError && (
        <div className="notice warn">
          <IconAlert size={14} /> {asset.metaError}
        </div>
      )}

      <section className="pp-section">
        <label className="field">
          <span>Carpeta</span>
          <select value={asset.categoryId ?? ''} onChange={(e) => update({ categoryId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Sin categoría</option>
            {folderOptions(state.categories).map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </label>
        <div className="field">
          <span><IconTag size={12} /> Etiquetas</span>
          <TagEditor tags={asset.tags} suggestions={state.tags.map((t) => t.name)} onChange={(tags) => actions.run(() => api.library.setTags(asset.id, tags))} />
        </div>
        {asset.kind === 'audio' && <MusicPanel asset={asset} />}
        <SaveField label="Notas" multiline value={asset.notes} placeholder="Ej.: usar en el clímax, cortar a los 3 s…" onSave={(notes) => update({ notes })} />
      </section>

      <section className="pp-section">
        <button className="section-toggle" onClick={() => setShowLicense((s) => !s)}>
          {showLicense ? '▾' : '▸'} Procedencia, licencia y atribución
        </button>
        {showLicense && (
          <>
            <p className="tiny muted">Campos opcionales que completas tú. Krea no detecta ni asume licencias.</p>
            <SaveField label="Procedencia (web, autor, pack…)" value={asset.source} onSave={(source) => update({ source })} />
            <SaveField label="Licencia" value={asset.license} placeholder="Ej.: CC BY 4.0, comprada, propia…" onSave={(license) => update({ license })} />
            <SaveField label="Texto de atribución" multiline value={asset.attribution} max={1000} onSave={(attribution) => update({ attribution })} />
          </>
        )}
      </section>

      <section className="pp-section">
        {!asset.missing && (asset.kind === 'audio' || asset.kind === 'video') && (
          <button className="btn small ghost meta-edit-btn" onClick={() => actions.editMetadata(asset.id)} title="Título, artista, álbum, portada… guardados dentro del archivo">
            Editar metadatos del archivo…
          </button>
        )}
        <dl className="meta">
          <Meta k="Tipo" v={`${KIND_LABEL[asset.kind]} · .${asset.ext}`} />
          {asset.format && <Meta k="Contenedor" v={asset.format.split(',')[0]} />}
          {(asset.videoCodec || asset.audioCodec) && <Meta k="Códecs" v={[asset.videoCodec, asset.audioCodec].filter(Boolean).join(' / ')} />}
          <Meta k="Tamaño" v={formatBytes(asset.size)} />
          {asset.duration !== null && <Meta k="Duración" v={formatDuration(asset.duration)} />}
          {asset.width !== null && <Meta k="Dimensiones" v={resolutionLabel(asset)} />}
          {asset.fps !== null && <Meta k="FPS" v={asset.fps} />}
          {(asset.kind === 'image' || asset.kind === 'video') && asset.metaStatus === 'ok' && <Meta k="Transparencia" v={asset.hasAlpha ? 'Sí (canal alfa)' : 'No'} />}
          {asset.mapRole && <Meta k="Mapa de material" v={MAP_ROLE_LABEL[asset.mapRole]} />}
          {asset.kind === 'video' && asset.metaStatus === 'ok' && <Meta k="Audio" v={asset.hasAudio ? 'Sí' : 'Sin pista de audio'} />}
          <Meta k="Almacenamiento" v={asset.managed ? 'Copia en carpeta administrada' : 'Referencia al original'} />
          <Meta k="Importado" v={formatDate(asset.importedAt)} />
          <Meta k="Último uso" v={asset.lastUsedAt ? `${formatDate(asset.lastUsedAt)} (${asset.useCount}×)` : 'Nunca'} />
          <Meta k="Ruta" v={<span className="path" title={asset.path}>{asset.path}</span>} />
          {asset.metaStatus === 'pending' && <Meta k="Análisis" v="Pendiente…" />}
        </dl>
      </section>
    </div>
  );
}

function DependencyList({ deps, onExport }: { deps: DependencyInfo; onExport: () => void }) {
  if (!deps.files.length && !deps.outside.length && !deps.note) return null;
  return (
    <section className="pp-section deps">
      <div className="deps-head">
        <strong className="small">Archivos relacionados</strong>
        {deps.files.length > 0 && <button className="btn small ghost" onClick={onExport}><IconFolder size={13} /> Copiar con dependencias…</button>}
      </div>
      {deps.files.map((f) => (
        <div key={f.path} className={`dep-row ${f.exists ? '' : 'missing'}`} title={f.path}>
          {f.exists ? '✔' : '✖'} <span className="mono">{f.rel}</span>
          {!f.exists && <span className="tiny"> no encontrado</span>}
        </div>
      ))}
      {deps.outside.length > 0 && (
        <div className="tiny muted">Referencias fuera de la carpeta del modelo (no se incluyen): {deps.outside.join(', ')}</div>
      )}
      {deps.note && <div className="tiny muted">{deps.note}</div>}
    </section>
  );
}

/** Material PBR: vista previa en esfera/plano y lista de mapas con su función. */
export function MaterialPanel({ members, focusId }: { members: Asset[]; focusId: number }) {
  const { state, actions } = useApp();
  const ids = members.map((m) => m.id);
  const name = members[0]?.materialKey?.split('|').pop()?.replace(/_/g, ' ') ?? 'Material';
  const folder = members[0]?.path.replace(/[\\/][^\\/]*$/, '') ?? '';
  return (
    <div className="preview-inner">
      <div className="preview-media">
        <MaterialPreview members={members} />
      </div>
      <div className="mat-head">
        <h3>{name}</h3>
        <span className="muted small">Material · {members.length} mapas</span>
      </div>
      <div className="file-line" title={folder}><IconFolder size={13} /> <span>{folder}</span></div>
      <div className="action-row">
        <DragHandle ids={ids} revision={members.map((m) => m.missing).join()} label="Arrastrar material completo" hint="Entrega todos los mapas del material (archivos originales)" />
        <button className="btn" onClick={() => actions.addToTray(ids)}><IconTray size={15} /> A la bandeja</button>
      </div>
      <div className="action-row secondary">
        <button className="btn ghost small" onClick={() => api.files.showInFolder(focusId)}><IconFolder size={14} /> Mostrar en carpeta</button>
        <button className="btn ghost small" onClick={() => actions.exportToFolder(ids)}><IconCopy size={14} /> Copiar a carpeta…</button>
      </div>
      <section className="pp-section">
        <strong className="small">Mapas del material</strong>
        <div className="map-list">
          {members.map((m) => (
            <div key={m.id} className={`map-row ${m.id === focusId ? 'focus' : ''} ${m.missing ? 'is-missing' : ''}`}>
              <div className="map-thumb"><Thumb asset={m} /></div>
              <div className="map-info">
                <span className="map-role">{m.mapRole ? MAP_ROLE_LABEL[m.mapRole] : 'Sin identificar'}</span>
                <span className="tiny muted ellip" title={m.path}>{m.fileName}</span>
                <span className="tiny muted">
                  {m.width ? `${m.width}×${m.height}` : '—'} · .{m.ext} · {formatBytes(m.size)}
                </span>
              </div>
              <DragHandle compact ids={[m.id]} revision={String(m.missing)} label="Arrastrar" hint={`Arrastrar solo ${m.fileName}`} />
              <button className="icon-btn" title="Ver solo este mapa" onClick={() => actions.focusSingle(m.id)}>›</button>
            </div>
          ))}
        </div>
        <p className="tiny muted">
          Los mapas se agrupan por carpeta y nombre (p. ej. «roca_diff», «roca_nor_gl», «roca_rough»).
          {state.settings?.groupMaterials === false && ' La agrupación en la biblioteca está desactivada.'}
        </p>
      </section>
    </div>
  );
}

function MultiPreview({ ids }: { ids: number[] }) {
  const { state, actions } = useApp();
  const selected = state.assets.filter((a) => ids.includes(a.id));
  const size = selected.reduce((n, a) => n + a.size, 0);
  const missing = selected.filter((a) => a.missing).length;
  return (
    <div className="preview-inner multi">
      <div className="multi-stack">
        {selected.slice(0, 4).map((a, i) => (
          <div key={a.id} className="stack-card" style={{ transform: `rotate(${(i - 1.5) * 4}deg) translateY(${i * 3}px)` }}>
            <Thumb asset={a} />
          </div>
        ))}
      </div>
      <h3>{ids.length} recursos seleccionados</h3>
      <p className="muted small">
        {formatBytes(size)}
        {missing ? ` · ${missing} no encontrado(s)` : ''}
      </p>
      <div className="multi-actions">
        <DragHandle ids={ids} revision={String(missing)} label={`Arrastrar ${ids.length} archivos`} />
        <button className="btn" onClick={() => actions.addToTray(ids)}><IconTray size={15} /> Añadir a la bandeja</button>
        <button className="btn" onClick={() => actions.bulkEdit(ids)}><IconTag size={15} /> Editar etiquetas y categoría…</button>
        <button className="btn" onClick={() => actions.toggleFavorite(ids)}><IconStar size={15} /> Alternar favorito</button>
        <button className="btn" onClick={() => actions.newCollection(ids)}><IconLayers size={15} /> Guardar como colección…</button>
        <button className="btn" onClick={() => actions.exportToFolder(ids)}><IconFolder size={15} /> Copiar a una carpeta…</button>
        <button className="btn" onClick={() => actions.copyPaths(ids)}><IconCopy size={15} /> Copiar rutas</button>
        <button className="btn ghost" onClick={() => actions.removeRecords(ids)}>Quitar de la biblioteca</button>
      </div>
      <p className="tiny muted">También puedes arrastrar la selección desde la biblioteca. Esc deselecciona.</p>
    </div>
  );
}

export function PreviewPanel() {
  const { state } = useApp();
  const ids = [...state.selection];
  const focused = state.assets.find((a) => a.id === state.focusedId && state.selection.has(a.id));
  const single = ids.length === 1 ? state.assets.find((a) => a.id === ids[0]) : undefined;
  const asset = single ?? (ids.length === 0 ? undefined : focused);
  // ¿La selección es exactamente un material agrupado?
  const [members, setMembers] = useState<Asset[] | null>(null);
  const matKey = state.selectionMaterial;
  useEffect(() => {
    let alive = true;
    setMembers(null);
    if (matKey) api.library.material(matKey).then((m) => alive && setMembers(m.length > 1 ? m : null));
    return () => {
      alive = false;
    };
  }, [matKey, state.assets]);
  return (
    <aside className="preview">
      {matKey && members ? (
        <MaterialPanel key={matKey} members={members} focusId={state.focusedId ?? members[0].id} />
      ) : ids.length > 1 ? (
        <MultiPreview ids={ids} />
      ) : asset ? (
        <SinglePreview key={asset.id} asset={asset} />
      ) : (
        <div className="preview-empty">
          <div className="pe-icon"><IconLayers size={34} /></div>
          <h3>Selecciona un recurso</h3>
          <p className="muted small">Haz clic para previsualizar. Ctrl+clic o Mayús+clic para elegir varios. Doble clic lo añade a la bandeja.</p>
          <ul className="shortcuts tiny muted">
            <li><kbd>Espacio</kbd> reproducir / pausar</li>
            <li><kbd>Ctrl</kbd>+<kbd>B</kbd> añadir a la bandeja</li>
            <li><kbd>Ctrl</kbd>+<kbd>A</kbd> seleccionar todo</li>
            <li><kbd>Supr</kbd> enviar a la Papelera</li>
          </ul>
        </div>
      )}
    </aside>
  );
}
