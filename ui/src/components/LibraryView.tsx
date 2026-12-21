// Biblioteca virtualizada: solo se renderizan las filas visibles, así funciona con miles de recursos.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactElement } from 'react';
import type { Asset, Category } from '../../shared/types';
import { useApp } from '../App';
import { useUi, type MenuItem } from './Overlays';
import { useElementSize } from '../lib/hooks';
import { formatBytes, formatShortDate, formatDuration, KIND_LABEL, resolutionLabel, thumbUrl } from '../lib/format';
import { IconAlert, IconCopy, IconFolder, IconImport, IconLayers, IconPause, IconPlay, IconPlus, IconStar, KindIcon } from './Icons';
import { usePlayState } from '../lib/media-bus';
import { folderOptions } from '../lib/folders';
import { useCardPreview } from '../lib/card-preview';
import { CardVideoPreview, VideoPlayButton, canCardPreview, hoverEnter, hoverLeave } from './CardPreview';

const api = window.krea;
const GAP = 12;
const LIST_ROW = 46;

function Waveless({ seed }: { seed: number }) {
  // Barras decorativas deterministas mientras no hay forma de onda real.
  const bars = Array.from({ length: 28 }, (_, i) => 0.25 + 0.6 * Math.abs(Math.sin(seed * 0.7 + i * 1.3)));
  return (
    <div className="fake-wave">
      {bars.map((h, i) => (
        <span key={i} style={{ height: `${h * 100}%` }} />
      ))}
    </div>
  );
}

export const Thumb = memo(function Thumb({ asset, category }: { asset: Asset; category?: Category }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [asset.thumbRev]);
  if (asset.missing)
    return (
      <div className="thumb missing">
        <IconAlert size={28} />
        <span>No encontrado</span>
      </div>
    );
  if (asset.hasThumb && !failed) {
    return (
      <div className={`thumb ${asset.hasAlpha ? 'checker' : ''}`}>
        <img src={thumbUrl(asset)} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} alt="" />
      </div>
    );
  }
  if (asset.kind === 'audio')
    return (
      <div className="thumb audio" style={{ ['--cat' as string]: category?.color ?? 'var(--accent)' }}>
        <Waveless seed={asset.id} />
      </div>
    );
  return (
    <div className="thumb placeholder">
      <KindIcon kind={asset.kind} size={30} />
      {asset.metaStatus === 'pending' && <span className="tiny muted">Analizando…</span>}
      {(asset.kind === 'other' || asset.kind === 'model') && <span className="ext-badge">.{asset.ext || '?'}</span>}
    </div>
  );
});

/** Elemento de la biblioteca: un recurso o un material agrupado (varios mapas). */
interface Item {
  asset: Asset; // representante (el color base si existe)
  members: Asset[] | null;
  ids: number[];
}

interface CardProps {
  item: Item;
  selected: boolean;
  inTray: boolean;
  category?: Category;
  style: CSSProperties;
  list: boolean;
  onMouseDown: (e: MouseEvent, it: Item) => void;
  onContext: (e: MouseEvent, it: Item) => void;
  onDragStart: (e: DragEvent, it: Item) => void;
  onDouble: (it: Item) => void;
  onClickItem: (e: MouseEvent, it: Item) => void;
  onTogglePlay: (id: number) => void;
  /** Ajuste "Reproducción automática al pasar el cursor" */
  hoverPreview: boolean;
}

const materialName = (it: Item) => it.asset.materialKey?.split('|').pop()?.replace(/_/g, ' ') ?? it.asset.displayName;

/** Botón ▶/⏸ de un archivo de audio (sincronizado con el reproductor lateral). */
function PlayButton({ asset, onToggle, inRow }: { asset: Asset; onToggle: (id: number) => void; inRow?: boolean }) {
  const st = usePlayState(asset.id);
  const playing = st === 'playing';
  return (
    <button
      type="button"
      className={`play-btn ${inRow ? 'in-row' : ''} ${st ? 'active' : ''} ${playing ? 'playing' : ''}`}
      aria-label={playing ? `Pausar ${asset.displayName}` : `Reproducir ${asset.displayName}`}
      title={playing ? 'Pausar' : 'Reproducir'}
      draggable={false}
      // El botón no selecciona, ni arrastra, ni cuenta como doble clic de la tarjeta: solo reproduce/pausa.
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(asset.id);
      }}
    >
      {playing ? <IconPause size={inRow ? 13 : 16} /> : <IconPlay size={inRow ? 13 : 16} />}
    </button>
  );
}

const Card = memo(function Card({ item, selected, inTray, category, style, list, onMouseDown, onContext, onDragStart, onDouble, onClickItem, onTogglePlay, hoverPreview }: CardProps) {
  const a = item.asset;
  // En lista, el ▶ de un vídeo lo abre y reproduce en el panel lateral (la miniatura de la fila es muy pequeña).
  const playable = !item.members && !a.missing && (a.kind === 'audio' || (list && a.kind === 'video'));
  const videoPreview = !list && !item.members && canCardPreview(a);
  const preview = useCardPreview(a.id);
  const mat = item.members;
  const unavailable = mat ? mat.every((m) => m.missing) : a.missing;
  const name = mat ? materialName(item) : a.displayName;
  const badges = (
    <>
      {mat && <span className="badge mat" title={`Material con ${mat.length} mapas`}><IconLayers size={12} /> {mat.length}</span>}
      {!mat && a.favorite && <span className="badge fav" title="Favorito"><IconStar size={12} /></span>}
      {!mat && a.duplicateCount > 0 && <span className="badge dup" title={`${a.duplicateCount} duplicado(s)`}><IconCopy size={12} /></span>}
      {!mat && a.metaStatus === 'error' && <span className="badge err" title={a.metaError ?? ''}>!</span>}
      {inTray && <span className="badge tray" title="En la bandeja">B</span>}
      {unavailable && <span className="badge err" title="No disponible: el archivo no está en el disco">No disponible</span>}
    </>
  );
  const common = {
    draggable: !unavailable,
    'data-krea-drag': '',
    onMouseDown: (e: MouseEvent) => onMouseDown(e, item),
    onContextMenu: (e: MouseEvent) => onContext(e, item),
    onDragStart: (e: DragEvent) => onDragStart(e, item),
    onDoubleClick: () => onDouble(item),
    onClick: (e: MouseEvent) => onClickItem(e, item),
  };
  if (list) {
    return (
      <div className={`row ${selected ? 'selected' : ''} ${unavailable ? 'is-missing' : ''}`} style={style} {...common}>
        <div className="row-thumb">
          <Thumb asset={a} category={category} />
          {playable && <PlayButton asset={a} onToggle={onTogglePlay} inRow />}
        </div>
        <div className="row-name">
          <span className="name">{name}</span>
          <span className="muted tiny">{mat ? `${mat.length} mapas: ${mat.map((m) => m.mapRole).join(', ')}` : a.fileName}</span>
        </div>
        <div className="row-cat">{category && <><span className="dot" style={{ background: category.color }} /><span className="ellip">{category.name}</span></>}</div>
        <div className="row-kind"><KindIcon kind={a.kind} size={14} /> {mat ? 'Material' : KIND_LABEL[a.kind]}</div>
        <div className="row-dur">{formatDuration(a.duration)}</div>
        <div className="row-res">{a.width ? `${a.width}×${a.height}` : '—'}</div>
        <div className="row-size">{formatBytes(mat ? mat.reduce((n, m) => n + m.size, 0) : a.size)}</div>
        <div className="row-date">{formatShortDate(a.importedAt)}</div>
        <div className="row-badges">{badges}</div>
      </div>
    );
  }
  return (
    <div
      className={`card ${selected ? 'selected' : ''} ${unavailable ? 'is-missing' : ''} ${mat ? 'is-material' : ''}`}
      style={style}
      {...common}
      {...(videoPreview && hoverPreview ? { onMouseEnter: () => hoverEnter(a.id), onMouseLeave: () => hoverLeave(a.id) } : {})}
      title={unavailable ? `${name}\nNo disponible: el archivo no está en el disco` : `${name}\n${mat ? `Material · ${mat.length} mapas` : a.path}`}
    >
      <Thumb asset={a} category={category} />
      {videoPreview && preview && <CardVideoPreview asset={a} mode={preview.mode} playing={preview.playing} />}
      {playable && <PlayButton asset={a} onToggle={onTogglePlay} />}
      {videoPreview && <VideoPlayButton asset={a} />}
      <div className="card-badges">{badges}</div>
      {a.duration ? <span className="card-dur">{formatDuration(a.duration)}</span> : null}
      <div className="card-meta">
        <span className="dot" style={{ background: category?.color ?? 'var(--muted-2)' }} />
        <span className="name">{name}</span>
      </div>
      <div className="card-sub muted tiny">
        <KindIcon kind={a.kind} size={11} />
        {mat
          ? `Material · ${a.width ? `${a.width}×${a.height}` : `${mat.length} mapas`} · ${formatBytes(mat.reduce((n, m) => n + m.size, 0))}`
          : a.kind === 'other' || a.kind === 'model'
            ? `${a.kind === 'model' ? '3D · ' : ''}.${a.ext} · ${formatBytes(a.size)}`
            : `${a.width ? resolutionLabel(a).split(' ')[1]?.replace(/[()]/g, '') || `${a.width}×${a.height}` : KIND_LABEL[a.kind]} · ${formatBytes(a.size)}`}
        {!mat && a.tags.length > 0 && <span className="card-tags">#{a.tags.slice(0, 2).join(' #')}</span>}
      </div>
    </div>
  );
});

/** Agrupa los mapas de un mismo material presentes en la lista. */
function buildItems(assets: Asset[], group: boolean): Item[] {
  if (!group) return assets.map((a) => ({ asset: a, members: null, ids: [a.id] }));
  const groups = new Map<string, Asset[]>();
  for (const a of assets) if (a.materialKey) groups.set(a.materialKey, [...(groups.get(a.materialKey) ?? []), a]);
  const order = ['basecolor', 'normal', 'roughness', 'metallic', 'ao', 'displacement', 'packed', 'opacity', 'emissive', 'specular', 'gloss'];
  const out: Item[] = [];
  const emitted = new Set<string>();
  for (const a of assets) {
    const g = a.materialKey ? groups.get(a.materialKey)! : null;
    if (!g || g.length < 2) {
      out.push({ asset: a, members: null, ids: [a.id] });
      continue;
    }
    if (emitted.has(a.materialKey!)) continue;
    emitted.add(a.materialKey!);
    const members = [...g].sort((x, y) => order.indexOf(x.mapRole ?? '') - order.indexOf(y.mapRole ?? ''));
    out.push({ asset: members.find((m) => m.mapRole === 'basecolor') ?? members[0], members, ids: members.map((m) => m.id) });
  }
  return out;
}

export function LibraryView() {
  const { state, actions } = useApp();
  const ui = useUi();
  const { assets, selection, settings, categories, tray, collections, nav } = state;
  const [ref, size] = useElementSize<HTMLDivElement>();
  const [scrollTop, setScrollTop] = useState(0);
  const anchor = useRef<number | null>(null);
  const dragging = useRef(false);
  const list = state.viewMode === 'list';
  const cardW = settings?.gridSize ?? 190;
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const traySet = useMemo(() => new Set(tray), [tray]);
  // Carga por páginas: `groups` es el resultado completo (solo ids); las fichas se piden al verse.
  const groups = state.items;
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const index = useMemo(() => {
    const m = new Map<number, number>();
    groups.forEach((g, i) => g.forEach((id) => m.set(id, i)));
    return m;
  }, [groups]);
  const itemAt = useCallback(
    (i: number): Item | null => {
      const g = groups[i];
      if (!g) return null;
      if (g.length === 1) {
        const a = byId.get(g[0]);
        return a ? { asset: a, members: null, ids: g } : null;
      }
      const members = g.map((id) => byId.get(id)).filter((x): x is Asset => !!x);
      if (members.length < g.length) return null;
      const order = ['basecolor', 'normal', 'roughness', 'metallic', 'ao', 'displacement', 'packed', 'opacity', 'emissive', 'specular', 'gloss'];
      members.sort((x, y) => order.indexOf(x.mapRole ?? '') - order.indexOf(y.mapRole ?? ''));
      return { asset: members.find((m) => m.mapRole === 'basecolor') ?? members[0], members, ids: g };
    },
    [groups, byId],
  );
  const items = useMemo(() => ({ length: groups.length }), [groups]);

  const cols = list ? 1 : Math.max(1, Math.floor((size.width - GAP + GAP) / (cardW + GAP)));
  const colW = list ? size.width : (size.width - GAP * (cols + 1)) / cols;
  const rowH = list ? LIST_ROW : Math.round(colW * 0.5625) + 58 + GAP;
  const rows = Math.ceil(items.length / cols);
  const first = Math.max(0, Math.floor(scrollTop / rowH) - 2);
  const last = Math.min(rows, Math.ceil((scrollTop + size.height) / rowH) + 2);

  useEffect(() => {
    ref.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [nav, state.filters, state.text]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pedir las fichas de lo visible (y una pantalla más arriba y abajo).
  useEffect(() => {
    const rowsPerScreen = Math.max(1, Math.ceil(size.height / rowH));
    const from = Math.max(0, (first - rowsPerScreen) * cols);
    const to = Math.min(groups.length, (last + rowsPerScreen) * cols);
    const ids: number[] = [];
    for (let i = from; i < to; i++) for (const id of groups[i]) ids.push(id);
    if (ids.length) actions.need(ids);
  }, [first, last, cols, groups, size.height, rowH]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSelected = (it: Item) => it.ids.every((id) => selection.has(id));
  const selectItem = (it: Item) => actions.select(it.ids, it.asset.id, it.members ? it.asset.materialKey : null);

  // Clic simple en una canción: seleccionarla y reproducirla. No después de arrastrar (el navegador no genera
  // "click" tras un arrastre, y además se comprueba), ni con Ctrl/Mayús (selección múltiple).
  const onClickItem = useCallback(
    (e: MouseEvent, it: Item) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || dragging.current) return;
      if (it.members || it.asset.kind !== 'audio' || it.asset.missing) return;
      actions.playAudio(it.asset.id);
    },
    [actions],
  );
  const onTogglePlay = useCallback((id: number) => actions.togglePlayAsset(id), [actions]);

  const onMouseDown = useCallback(
    (e: MouseEvent, it: Item) => {
      if (e.button === 2) {
        if (!isSelected(it)) selectItem(it);
        return;
      }
      if (e.button !== 0) return;
      const i = index.get(it.asset.id)!;
      if (e.shiftKey && anchor.current !== null) {
        const [s0, t] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
        const ids = groups.slice(s0, t + 1).flat();
        actions.select(e.ctrlKey ? [...new Set([...selection, ...ids])] : ids, it.asset.id);
      } else if (e.ctrlKey || e.metaKey) {
        const next = new Set(selection);
        if (isSelected(it)) it.ids.forEach((id) => next.delete(id));
        else it.ids.forEach((id) => next.add(id));
        anchor.current = i;
        actions.select([...next], it.asset.id);
      } else if (!isSelected(it) || selection.size === it.ids.length) {
        anchor.current = i;
        selectItem(it);
      } else {
        // Clic sobre una selección múltiple: se decide al soltar para permitir arrastrar el grupo.
        anchor.current = i;
        actions.focus(it.asset.id);
        const up = () => {
          window.removeEventListener('mouseup', up);
          if (!dragging.current) selectItem(it);
          dragging.current = false;
        };
        window.addEventListener('mouseup', up);
      }
    },
    [groups, index, selection, actions], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onDragStart = useCallback(
    (e: DragEvent, it: Item) => {
      // Arrastre NATIVO del sistema: se cancela el arrastre HTML y el proceso principal llama a startDrag
      // con las rutas reales del disco; el programa de destino recibe los archivos originales.
      e.preventDefault();
      dragging.current = true;
      const ids = isSelected(it) && selection.size > it.ids.length ? [...selection] : it.ids;
      const byId = new Map(assets.map((a) => [a.id, a]));
      const usable = ids.filter((id) => !byId.get(id)?.missing);
      if (!usable.length) {
        ui.toast('error', 'No disponible', { detail: 'El archivo no está en el disco. Relocalízalo desde la vista previa.' });
        return;
      }
      actions.dragFiles(usable);
    },
    [selection, assets, actions, ui], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onContext = useCallback(
    (e: MouseEvent, it: Item) => {
      e.preventDefault();
      const ids = isSelected(it) && selection.size > it.ids.length ? [...selection] : it.ids;
      const a = it.asset;
      const single = ids.length === 1;
      const items: MenuItem[] = [
        { label: single ? 'Añadir a la bandeja' : `Añadir ${ids.length} a la bandeja`, hint: 'Ctrl+B', onClick: () => actions.addToTray(ids) },
        { separator: true },
        { label: 'Mostrar en carpeta', disabled: !single && !it.members, onClick: () => api.files.showInFolder(a.id) },
        { label: 'Abrir con la aplicación predeterminada', disabled: !single, onClick: () => actions.run(async () => { const r = await api.files.openExternal(a.id); if (!r.ok) throw new Error(r.error); }) },
        { label: single ? 'Copiar ruta' : 'Copiar rutas', onClick: () => actions.copyPaths(ids) },
        { label: 'Copiar a una carpeta…', onClick: () => actions.exportToFolder(ids) },
        ...(single && a.kind === 'model' ? [{ label: 'Copiar con archivos relacionados…', onClick: () => actions.exportModel(a.id) }] : []),
        { separator: true },
        { label: a.favorite && single ? 'Quitar de favoritos' : 'Marcar como favorito', onClick: () => actions.toggleFavorite(ids) },
        { label: 'Editar etiquetas y categoría…', onClick: () => actions.bulkEdit(ids) },
        {
          label: 'Mover a carpeta',
          submenu: [
            ...folderOptions(categories).map((f) => ({ label: f.label, onClick: () => actions.moveToFolder(ids, f.id) })),
            { separator: true } as const,
            { label: 'Carpeta principal', onClick: () => actions.moveToFolder(ids, null) },
          ],
        },
        {
          label: 'Añadir a colección',
          submenu: [
            ...collections.map((c) => ({ label: c.name, onClick: () => actions.addToCollection(ids, c.id) })),
            ...(collections.length ? [{ separator: true } as const] : []),
            { label: 'Nueva colección…', onClick: () => actions.newCollection(ids) },
          ],
        },
      ];
      if (nav.collectionId !== undefined) items.push({ label: 'Quitar de esta colección', onClick: () => actions.removeFromCollection(ids, nav.collectionId!) });
      items.push(
        { label: 'Volver a analizar', onClick: () => actions.reanalyze(ids) },
        { separator: true },
        { label: 'Enviar a la Papelera…', hint: 'Supr', danger: true, onClick: () => actions.trashFiles(ids) },
      );
      ui.menu(e, items);
    },
    [selection, actions, collections, nav, ui, categories], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Carpeta actual y sus subcarpetas (se muestran como tarjetas encima de los recursos).
  const currentFolder = typeof nav.categoryId === 'number' ? nav.categoryId : null;
  const subfolders = currentFolder !== null && !state.text ? categories.filter((c) => c.parentId === currentFolder) : [];
  const folderMenu = (e: MouseEvent, id: number) => {
    e.preventDefault();
    e.stopPropagation();
    ui.menu(e, [
      { label: 'Abrir', onClick: () => actions.setNav({ view: 'all', categoryId: id }) },
      { label: 'Crear subcarpeta…', onClick: () => actions.createFolder(id) },
      { label: 'Renombrar…', onClick: () => actions.renameFolder(id) },
      { separator: true },
      { label: 'Eliminar carpeta…', danger: true, onClick: () => actions.deleteFolder(id) },
    ]);
  };
  const emptyAreaMenu = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (!(t === e.currentTarget || t.classList.contains('lib-canvas') || t.closest('.empty') || t.classList.contains('folder-strip'))) return;
    e.preventDefault();
    const items: MenuItem[] = currentFolder !== null
      ? [
          { label: 'Crear subcarpeta…', onClick: () => actions.createFolder(currentFolder) },
          { label: 'Renombrar esta carpeta…', onClick: () => actions.renameFolder(currentFolder) },
          { separator: true },
          { label: 'Añadir archivos aquí…', onClick: () => actions.pickImport('files') },
        ]
      : [
          { label: 'Nueva categoría…', onClick: () => actions.createFolder(null, nav.section === '3d' ? '3d' : 'media') },
          { label: 'Importar archivos…', onClick: () => actions.pickImport('files') },
        ];
    ui.menu(e, items);
  };

  const onDouble = useCallback((it: Item) => actions.addToTray(it.ids), [actions]);

  // Navegación con flechas
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (document.querySelector('.modal-backdrop')) return;
      const deltas: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
      const delta = deltas[e.key];
      if (!delta || !items.length) return;
      e.preventDefault();
      const cur = state.focusedId !== null ? index.get(state.focusedId) ?? 0 : -1;
      const next = Math.max(0, Math.min(items.length - 1, cur + delta));
      const it = itemAt(next);
      const ids = groups[next];
      anchor.current = next;
      if (e.shiftKey) actions.select([...new Set([...selection, ...ids])], ids[0]);
      else if (it) selectItem(it);
      else actions.select(ids, ids[0]);
      const top = Math.floor(next / cols) * rowH;
      const el = ref.current;
      if (el && (top < el.scrollTop || top + rowH > el.scrollTop + el.clientHeight)) el.scrollTo({ top: top - el.clientHeight / 2 + rowH / 2 });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [groups, itemAt, cols, rowH, index, state.focusedId, selection, actions]); // eslint-disable-line react-hooks/exhaustive-deps

  const cards: ReactElement[] = [];
  for (let r = first; r < last; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (i >= groups.length) break;
      const style: CSSProperties = list
        ? { position: 'absolute', top: r * rowH, left: 0, right: 0, height: rowH }
        : { position: 'absolute', top: r * rowH + GAP, left: GAP + c * (colW + GAP), width: colW, height: rowH - GAP };
      const it = itemAt(i);
      if (!it) {
        // Aún no llegó la ficha: hueco con el mismo tamaño (sin saltos al desplazarse).
        cards.push(<div key={`s:${groups[i][0]}`} className={list ? 'card-skeleton row' : 'card-skeleton'} style={style} />);
        continue;
      }
      cards.push(
        <Card
          key={it.members ? `m:${it.asset.materialKey}` : it.asset.id}
          item={it}
          list={list}
          style={style}
          selected={isSelected(it)}
          inTray={it.ids.some((id) => traySet.has(id))}
          category={it.asset.categoryId ? catMap.get(it.asset.categoryId) : undefined}
          onMouseDown={onMouseDown}
          onContext={onContext}
          onDragStart={onDragStart}
          onDouble={onDouble}
          hoverPreview={settings?.hoverPreview === true}
          onClickItem={onClickItem}
          onTogglePlay={onTogglePlay}
        />,
      );
    }
  }

  const empty = !state.loading && items.length === 0;
  const libraryEmpty = state.counts?.all === 0;

  return (
    <section className="library">
      {list && (
        <div className="list-head">
          <div />
          <div>Nombre</div>
          <div>Categoría</div>
          <div>Tipo</div>
          <div>Duración</div>
          <div>Resolución</div>
          <div>Tamaño</div>
          <div>Importado</div>
          <div />
        </div>
      )}
      {currentFolder !== null && !state.text && (
        <div className="folder-strip" onContextMenu={emptyAreaMenu}>
          {subfolders.map((f) => (
            <button
              key={f.id}
              className="folder-tile"
              data-folder-id={f.id}
              onClick={() => actions.setNav({ view: 'all', categoryId: f.id })}
              onContextMenu={(e) => folderMenu(e, f.id)}
              title={`Abrir «${f.name}» · arrastra recursos aquí para moverlos`}
            >
              <span className="ft-icon" style={{ color: f.color }}><IconFolder size={20} /></span>
              <span className="ft-name">{f.name}</span>
              <span className="ft-count">{f.count}</span>
            </button>
          ))}
          <button className="folder-tile add" onClick={() => actions.createFolder(currentFolder)} title="Crear una subcarpeta aquí">
            <IconPlus size={16} /> <span className="ft-name">Subcarpeta</span>
          </button>
        </div>
      )}
      <div
        className="lib-scroll"
        onContextMenu={emptyAreaMenu}
        ref={ref}
        onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('lib-canvas')) actions.select([]);
        }}
      >
        <div className="lib-canvas" style={{ height: rows * rowH + (list ? 0 : GAP) }}>
          {cards}
        </div>
        {empty && (
          <div className="empty">
            {libraryEmpty ? (
              <>
                <div className="empty-icon"><IconImport size={40} /></div>
                <h2>Tu biblioteca está vacía</h2>
                <p>Arrastra aquí archivos o carpetas desde Windows: green screens, efectos, música, transiciones, overlays, modelos 3D y texturas.</p>
                <div className="row-btns">
                  <button className="btn primary" onClick={() => actions.pickImport('folders')}>Importar carpeta…</button>
                  <button className="btn" onClick={() => actions.pickImport('files')}>Importar archivos…</button>
                </div>
              </>
            ) : (
              currentFolder !== null && !state.text && subfolders.length > 0 ? (
                <>
                  <h2>Sin recursos sueltos aquí</h2>
                  <p>Abre una subcarpeta, o arrastra recursos a esta carpeta. Clic derecho para crear otra subcarpeta.</p>
                </>
              ) : currentFolder !== null && !state.text ? (
                <>
                  <h2>Carpeta vacía</h2>
                  <p>Arrastra recursos sobre esta carpeta (en la barra lateral) o usa «Mover a carpeta» con clic derecho en un recurso.</p>
                </>
              ) : (
                <>
                  <h2>Sin resultados</h2>
                  <p>No hay recursos que coincidan con la búsqueda o los filtros.</p>
                </>
              )
            )}
          </div>
        )}
      </div>
    </section>
  );
}
