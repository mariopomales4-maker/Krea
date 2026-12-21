import { useApp, type Nav } from '../App';
import { useUi } from './Overlays';
import { Avatar, BrandMark, PrStripe } from './Brand';
import { brandUrl } from '../lib/format';
import { IconAlert, IconChroma, IconClock, IconCollection, IconCopy, IconCube, IconLayers, IconPlus, IconSettings, IconStar } from './Icons';
import type { Category, CategorySection } from '../../shared/types';
import { useEffect, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { pathOf } from '../lib/folders';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { consumeInternalDrag, internalDrag } from '../lib/drag';
import { dragFolder } from '../bridge';
import { call, v2 } from '../lib/v2';
import { errorMessage } from '../lib/format';

const api = window.krea;
const PALETTE = ['#e11d2e', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#06b6d4', '#3b82f6', '#1d4ed8', '#a855f7', '#ec4899', '#9ca3af'];

type DropPos = 'before' | 'after' | 'inside';
const folderDragId = () => {
  const d = internalDrag();
  return d?.kind === 'folder' ? d.id : null;
};

function NavItem(p: {
  active: boolean; icon?: ReactNode; dot?: string; label: string; count?: number; badge?: ReactNode; onClick: () => void;
  onContext?: (e: MouseEvent) => void; warn?: boolean; depth?: number; folderId?: number | 'none'; caret?: 'open' | 'closed' | null; onCaret?: () => void;
  dnd?: { drop: DropPos | null; onStart: (e: DragEvent) => void; onOver: (e: DragEvent) => void; onLeave: (e: DragEvent) => void; onDrop: (e: DragEvent) => void; onEnd: () => void };
}) {
  return (
    <button
      className={`nav-item ${p.active ? 'active' : ''} ${p.warn ? 'warn' : ''} ${p.dnd?.drop ? `drop-${p.dnd.drop}` : ''}`}
      onClick={p.onClick}
      onContextMenu={p.onContext}
      draggable={!!p.dnd}
      data-krea-drag={p.dnd ? '' : undefined}
      onDragStart={p.dnd?.onStart}
      onDragOver={p.dnd?.onOver}
      onDragLeave={p.dnd?.onLeave}
      onDrop={p.dnd?.onDrop}
      onDragEnd={p.dnd?.onEnd}
      title={p.label}
      data-folder-id={p.folderId}
      style={p.depth ? { paddingLeft: 8 + p.depth * 14 } : undefined}
    >
      {p.caret !== undefined && (
        <span
          className={`nav-caret ${p.caret ?? 'none'}`}
          onClick={(e) => {
            e.stopPropagation();
            p.onCaret?.();
          }}
          aria-label={p.caret === 'open' ? 'Contraer' : 'Desplegar'}
        >
          {p.caret === 'open' ? '▾' : p.caret === 'closed' ? '▸' : ''}
        </span>
      )}
      {p.icon ?? <span className="dot" style={{ background: p.dot }} />}
      <span className="nav-label">{p.label}</span>
      {p.badge && <span className="nav-badge">{p.badge}</span>}
      {p.count !== undefined && <span className="nav-count">{p.count}</span>}
    </button>
  );
}

export function Sidebar() {
  const { state, actions } = useApp();
  const ui = useUi();
  const { nav, counts, categories, collections, settings } = state;
  const is = (n: Partial<Nav>) =>
    nav.view === (n.view ?? 'all') && nav.categoryId === n.categoryId && nav.collectionId === n.collectionId && nav.tag === n.tag && nav.section === n.section;

  // Carpetas desplegadas: se guardan (siguen igual al reabrir o actualizar Krea).
  const expanded = new Set(state.expanded);
  const setExpanded = (fn: (x: Set<number>) => Set<number>) => actions.setExpanded([...fn(new Set(state.expanded))]);
  // La carpeta abierta siempre queda visible en el árbol.
  useEffect(() => {
    if (typeof nav.categoryId !== 'number') return;
    const chain = pathOf(categories, nav.categoryId).slice(0, -1).map((c) => c.id);
    if (chain.some((id) => !expanded.has(id))) setExpanded((x) => new Set([...x, ...chain]));
  }, [nav.categoryId, categories]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id: number) => setExpanded((x) => {
    const n = new Set(x);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const categoryMenu = (e: MouseEvent, c: Category) => {
    const { id } = c;
    e.preventDefault();
    const reveal = c.path ? [{ label: 'Abrir en el Explorador', onClick: () => actions.run(() => call('files_reveal', { id: null, path: c.path })) }] : [];
    if (c.isRoot) {
      ui.menu(e, [
        ...reveal,
        { label: 'Crear subcarpeta…', onClick: () => { setExpanded((x) => new Set([...x, id])); actions.createFolder(id); } },
        { label: 'Subir', onClick: () => nudge(c, -1) },
        { label: 'Bajar', onClick: () => nudge(c, 1) },
        {
          label: c.ownChroma ? 'Quitar la vista previa de chroma key' : 'Mostrar la vista previa de chroma key',
          onClick: () => actions.run(() => api.categories.setChroma(id, !c.ownChroma)),
        },
        { label: 'Color', submenu: PALETTE.map((col) => ({ label: col, onClick: () => actions.run(() => api.categories.recolor(id, col)) })) },
        { separator: true },
        { label: 'Quitar de Krea (no se borra nada)…', danger: true, onClick: () => void unlinkRoot(c) },
      ]);
      return;
    }
    ui.menu(e, [
      ...reveal,
      { label: 'Crear subcarpeta…', onClick: () => { setExpanded((x) => new Set([...x, id])); actions.createFolder(id); } },
      { label: 'Subir', onClick: () => nudge(c, -1) },
      { label: 'Bajar', onClick: () => nudge(c, 1) },
      { label: 'Renombrar…', onClick: () => actions.renameFolder(id) },
      ...(c.parentId === null
        ? [{
            label: c.ownChroma ? 'Quitar la vista previa de chroma key' : 'Mostrar la vista previa de chroma key',
            onClick: () => actions.run(() => api.categories.setChroma(id, !c.ownChroma)),
          }]
        : []),
      { label: 'Color', submenu: PALETTE.map((col) => ({ label: col, onClick: () => actions.run(() => api.categories.recolor(id, col)) })) },
      { separator: true },
      { label: c.parentId ? 'Eliminar subcarpeta…' : 'Eliminar categoría…', danger: true, onClick: () => actions.deleteFolder(id) },
    ]);
  };

  /** Quitar una carpeta añadida: Krea deja de mostrarla; los archivos siguen en tu PC. */
  const unlinkRoot = async (c: Category) => {
    const ok = await ui.confirm({
      title: `Quitar «${c.name}» de Krea`,
      message: (
        <>
          Krea dejará de mostrar esta carpeta. <b>No se borra ni se mueve ningún archivo</b>: sigue en tu PC en {c.path}.
          <br />
          Puedes volver a añadirla cuando quieras.
        </>
      ),
      confirmLabel: 'Quitar de Krea',
    });
    if (!ok || c.rootId === undefined) return;
    await actions.run(() => v2.removeRoot(c.rootId!), `«${c.name}» ya no está en Krea (los archivos siguen en tu PC)`);
    if (nav.categoryId !== undefined && pathOf(categories, nav.categoryId ?? -1).some((x) => x.id === c.id)) actions.setNav({ view: 'all' });
  };

  /** Añadir carpetas de tu PC tal cual (no se copia ni se mueve nada). */
  const linkFolders = async () => {
    const picked = await openDialog({ directory: true, multiple: true, title: 'Elige las carpetas que quieres ver en Krea' });
    const dirs = typeof picked === 'string' ? [picked] : (picked ?? []);
    let added = 0;
    for (const d of dirs) {
      try {
        await v2.addRoot(d);
        added++;
      } catch (err) {
        ui.toast('error', 'No se pudo añadir la carpeta', { detail: errorMessage(err) });
      }
    }
    if (added) ui.toast('ok', added === 1 ? 'Carpeta añadida a Krea' : `${added} carpetas añadidas a Krea`, { detail: 'Se quedan donde están. Lo que muevas en Krea se mueve en el Explorador.' });
  };

  const collectionMenu = (e: MouseEvent, id: number, name: string) => {
    e.preventDefault();
    ui.menu(e, [
      { label: 'Añadir todo a la bandeja', onClick: async () => actions.addToTray((await api.library.query({ collectionId: id })).map((a) => a.id)) },
      {
        label: 'Renombrar…',
        onClick: async () => {
          const n = await ui.prompt({ title: 'Renombrar colección', label: 'Nombre', initial: name });
          if (n) actions.run(() => api.collections.rename(id, n));
        },
      },
      { separator: true },
      {
        label: 'Eliminar colección…',
        danger: true,
        onClick: async () => {
          const ok = await ui.confirm({
            title: 'Eliminar colección',
            message: `Se eliminará la colección "${name}". Los recursos siguen en la biblioteca.`,
            confirmLabel: 'Eliminar colección',
            danger: true,
          });
          if (ok) {
            await actions.run(() => api.collections.remove(id));
            if (nav.collectionId === id) actions.setNav({ view: 'all' });
          }
        },
      },
    ]);
  };

  const newCategory = async (section: CategorySection) => {
    const name = await ui.prompt({ title: section === '3d' ? 'Nueva categoría en 3D y texturas' : 'Nueva carpeta', label: 'Nombre', confirmLabel: 'Crear' });
    if (name) actions.run(() => api.categories.create(name, PALETTE[Math.floor(Math.random() * PALETTE.length)], section));
  };
  const addMenu = (e: MouseEvent) => {
    e.preventDefault();
    ui.menu(e, [
      { label: 'Añadir carpetas de tu PC…', onClick: () => void linkFolders() },
      { label: 'Nueva carpeta…', onClick: () => void newCategory('media') },
    ]);
  };
  // Las carpetas recién añadidas aparecen desplegadas (una sola vez; luego se respeta lo que elijas).
  useEffect(() => {
    const roots = categories.filter((c) => c.isRoot).map((c) => c.id);
    if (!roots.length) return;
    let seen: number[] = [];
    try {
      seen = JSON.parse(localStorage.getItem('krea.seenRoots') ?? '[]') as number[];
    } catch {
      seen = [];
    }
    const fresh = roots.filter((id) => !seen.includes(id));
    if (!fresh.length) return;
    setExpanded((x) => new Set([...x, ...fresh]));
    try {
      localStorage.setItem('krea.seenRoots', JSON.stringify([...seen, ...fresh]));
    } catch {
      /* sin almacenamiento: no pasa nada */
    }
  }, [categories]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasKids = (id: number) => categories.some((x) => x.parentId === id);
  // Árbol: se muestran las carpetas cuyos antecesores están desplegados.
  const visible = (c: Category) => pathOf(categories, c.id).slice(0, -1).every((p) => expanded.has(p.id));
  // ---- Mover y ordenar carpetas arrastrándolas (arrastre del sistema, ver lib/drag.ts) ----
  // Solo reacciona a arrastres de CARPETAS: los recursos soltados sobre una carpeta los mueve App.tsx.
  const [drop, setDrop] = useState<{ id: number; pos: DropPos } | null>(null);
  useEffect(() => {
    const end = () => setDrop(null);
    window.addEventListener('krea-drag-end', end);
    return () => window.removeEventListener('krea-drag-end', end);
  }, []);
  const byId = (id: number) => categories.find((x) => x.id === id);
  const isInside = (id: number, ancestor: number) => pathOf(categories, id).some((x) => x.id === ancestor);
  const siblingsOf = (c: Category) => categories.filter((x) => x.parentId === c.parentId && x.section === c.section);
  /** Dónde se puede soltar la carpeta `dragId` sobre `target` (null = no se puede). */
  const dropPos = (dragId: number, target: Category, wanted: DropPos): DropPos | null => {
    if (dragId === target.id || isInside(target.id, dragId)) return null;
    const dragged = byId(dragId);
    if (!dragged) return null;
    // Las carpetas añadidas se quedan donde están en el PC: solo se ordenan entre ellas.
    if (dragged.isRoot) return target.parentId === null ? (wanted === 'before' ? 'before' : 'after') : null;
    // Encima de una carpeta añadida, siempre «dentro» (fuera no hay carpeta real donde ponerla).
    if (target.isRoot) return 'inside';
    return wanted;
  };
  const applyDrop = async (dragId: number, target: Category, pos: DropPos) => {
    let parentId: number | null, beforeId: number | null;
    if (pos === 'inside') {
      const dragged = byId(dragId);
      if (dragged && dragged.parentId !== target.id) return actions.moveFolderInto(dragId, target.id);
      parentId = target.id;
      beforeId = null;
    } else {
      parentId = target.parentId;
      const sib = siblingsOf(target).filter((x) => x.id !== dragId);
      const i = sib.findIndex((x) => x.id === target.id);
      beforeId = pos === 'before' ? target.id : (sib[i + 1]?.id ?? null);
    }
    await actions.run(() => api.categories.reorder(dragId, parentId, beforeId, target.section));
  };
  const dndFor = (c: Category) => ({
    drop: drop?.id === c.id ? drop.pos : null,
    onStart: (e: DragEvent) => {
      e.preventDefault();
      dragFolder(c.id);
    },
    onOver: (e: DragEvent) => {
      const dragId = folderDragId();
      if (dragId === null) return;
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const y = (e.clientY - r.top) / r.height;
      const pos = dropPos(dragId, c, y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside');
      e.stopPropagation(); // la barra lateral decide (antes, después o dentro)
      if (!pos) {
        setDrop(null);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      if (drop?.id !== c.id || drop.pos !== pos) setDrop({ id: c.id, pos });
    },
    onLeave: (e: DragEvent) => {
      if (!e.nativeEvent.isTrusted) setDrop((d) => (d?.id === c.id ? null : d));
    },
    onDrop: (e: DragEvent) => {
      const dragId = folderDragId();
      if (dragId === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.nativeEvent.isTrusted) return; // se procesa con el evento de Tauri (una sola vez)
      consumeInternalDrag();
      const pos = drop?.id === c.id ? drop.pos : dropPos(dragId, c, 'inside');
      setDrop(null);
      if (pos) void applyDrop(dragId, c, pos);
    },
    onEnd: () => setDrop(null),
  });
  /** Alternativa con teclado/ratón al arrastre: subir o bajar una posición. */
  const nudge = (c: Category, dir: -1 | 1) => {
    const sib = siblingsOf(c);
    const i = sib.findIndex((x) => x.id === c.id);
    const j = i + dir;
    if (j < 0 || j >= sib.length) return;
    const beforeId = dir === -1 ? sib[j].id : (sib[j + 1]?.id ?? null);
    void actions.run(() => api.categories.reorder(c.id, c.parentId, beforeId, c.section));
  };

  const catItem = (c: Category) => (
    <NavItem
      dnd={dndFor(c)}
      key={c.id}
      active={is({ categoryId: c.id })}
      dot={c.color}
      label={c.name}
      count={c.count}
      depth={c.depth}
      folderId={c.id}
      caret={hasKids(c.id) ? (expanded.has(c.id) ? 'open' : 'closed') : null}
      onCaret={() => toggle(c.id)}
      badge={c.ownChroma ? <span title="Con vista previa de chroma key"><IconChroma size={12} /></span> : undefined}
      onClick={() => actions.setNav({ view: 'all', categoryId: c.id })}
      onContext={(e) => categoryMenu(e, c)}
    />
  );
  const media = categories.filter((c) => c.section !== '3d' && visible(c));
  const threeD = categories.filter((c) => c.section === '3d' && visible(c));
  const count3d = categories.filter((c) => c.section === '3d' && c.parentId === null).reduce((n, c) => n + c.count, 0);

  return (
    <aside className="sidebar">
      <div className="brand" style={settings?.brand.banner ? { backgroundImage: `linear-gradient(180deg, rgba(10,10,12,.35), rgba(10,10,12,.92)), url("${brandUrl('banner', settings.brand.rev)}")` } : undefined}>
        <div className="brand-row">
          <BrandMark settings={settings} size={40} />
          <div className="brand-text">
            <div className="brand-name">Krea</div>
            <div className="brand-sub">TheAndreusPR Creator Hub</div>
          </div>
        </div>
        {settings?.showPrAccents !== false && <PrStripe />}
      </div>

      <nav className="nav-scroll">
        <div className="nav-group">
          <NavItem active={is({})} icon={<IconLayers />} label="Toda la biblioteca" count={counts?.all} onClick={() => actions.setNav({ view: 'all' })} />
          <NavItem active={is({ view: 'favorites' })} icon={<IconStar />} label="Favoritos" count={counts?.favorites} onClick={() => actions.setNav({ view: 'favorites' })} />
          <NavItem active={is({ view: 'recent' })} icon={<IconClock />} label="Usados recientemente" count={counts?.recent} onClick={() => actions.setNav({ view: 'recent' })} />
          <NavItem active={is({ view: 'duplicates' })} icon={<IconCopy />} label="Posibles duplicados" count={counts?.duplicates} onClick={() => actions.setNav({ view: 'duplicates' })} />
          {!!counts?.missing && (
            <NavItem active={is({ view: 'missing' })} icon={<IconAlert />} warn label="Archivos no encontrados" count={counts.missing} onClick={() => actions.setNav({ view: 'missing' })} />
          )}
        </div>

        <div className="nav-head">
          <span>Carpetas</span>
          <button className="icon-btn tiny" title="Añadir carpetas de tu PC o crear una carpeta" onClick={addMenu}>
            <IconPlus size={14} />
          </button>
        </div>
        <div className="nav-group">
          {media.map(catItem)}
          {!!counts?.uncategorized && (
            <NavItem active={is({ categoryId: null })} dot="transparent" label="Sin categoría" folderId="none" caret={null} count={counts.uncategorized} onClick={() => actions.setNav({ view: 'all', categoryId: null })} />
          )}
        </div>

        <div className="nav-head">
          <span>3D y texturas</span>
          <button className="icon-btn tiny" title="Nueva categoría en 3D y texturas" onClick={() => newCategory('3d')}>
            <IconPlus size={14} />
          </button>
        </div>
        <div className="nav-group">
          <NavItem active={is({ section: '3d' })} icon={<IconCube />} label="Todo 3D y texturas" count={count3d} onClick={() => actions.setNav({ view: 'all', section: '3d' })} />
          {threeD.map(catItem)}
        </div>

        <div className="nav-head">
          <span>Colecciones</span>
          <button className="icon-btn tiny" title="Nueva colección" onClick={() => actions.newCollection()}>
            <IconPlus size={14} />
          </button>
        </div>
        <div className="nav-group">
          {collections.length === 0 && <div className="nav-empty">Guarda selecciones como colecciones para cada vídeo o serie.</div>}
          {collections.map((c) => (
            <NavItem
              key={c.id}
              active={is({ collectionId: c.id })}
              icon={<IconCollection />}
              label={c.name}
              count={c.count}
              onClick={() => actions.setNav({ view: 'all', collectionId: c.id })}
              onContext={(e) => collectionMenu(e, c.id, c.name)}
            />
          ))}
        </div>
      </nav>

      <div className="sidebar-foot">
        <Avatar settings={settings} />
        <div className="foot-text">
          <div className="foot-name">TheAndreusPR</div>
          <div className="muted tiny">Biblioteca local · sin cuenta</div>
        </div>
        <button className="icon-btn" title="Ajustes" onClick={() => actions.openSettings()}>
          <IconSettings />
        </button>
      </div>
    </aside>
  );
}
