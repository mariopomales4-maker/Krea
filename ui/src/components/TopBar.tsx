import { useState } from 'react';
import { useApp, type Filters } from '../App';
import type { AssetKind } from '../../shared/types';
import { pathOf } from '../lib/folders';
import { IconFile, IconFolder, IconGrid, IconImport, IconList, IconRefresh, IconSearch, IconSort, IconX } from './Icons';

export function TopBar() {
  const { state, actions } = useApp();
  const [menu, setMenu] = useState(false);
  return (
    <header className="topbar">
      <div className="search">
        <IconSearch />
        <input
          id="search-input"
          placeholder="Buscar por nombre, etiqueta, categoría o notas…  (Ctrl+F)"
          value={state.text}
          onChange={(e) => actions.setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && actions.setText('')}
          spellCheck={false}
        />
        {state.text && (
          <button className="icon-btn tiny" onClick={() => actions.setText('')} title="Limpiar">
            <IconX size={14} />
          </button>
        )}
      </div>
      <div className="topbar-actions">
        <div className="split">
          <button className="btn primary" onClick={() => actions.pickImport('files')}>
            <IconImport /> Importar
          </button>
          <button className="btn primary split-toggle" onClick={() => setMenu((m) => !m)} aria-label="Más opciones de importación">
            ▾
          </button>
          {menu && (
            <div className="dropdown" onMouseLeave={() => setMenu(false)}>
              <button onClick={() => { setMenu(false); actions.pickImport('files'); }}>
                <IconFile /> Archivos…
              </button>
              <button onClick={() => { setMenu(false); actions.pickImport('folders'); }}>
                <IconFolder /> Carpetas (con subcarpetas)…
              </button>
            </div>
          )}
        </div>
        <span className="drag-tip" title="Arrastra cualquier miniatura a Premiere, Blender, el Explorador u otra app: se entrega el archivo original">
          Arrastra los recursos a tu editor
        </span>
      </div>
      <div className="titlebar-spacer" />
    </header>
  );
}

const KINDS: { k: AssetKind; label: string }[] = [
  { k: 'video', label: 'Vídeo' },
  { k: 'audio', label: 'Audio' },
  { k: 'image', label: 'Imagen' },
  { k: 'model', label: '3D' },
  { k: 'other', label: 'Otros' },
];

export function FilterBar() {
  const { state, actions } = useApp();
  const f = state.filters;
  const settings = state.settings;
  const toggleKind = (k: AssetKind) =>
    actions.setFilters({ kinds: f.kinds.includes(k) ? f.kinds.filter((x) => x !== k) : [...f.kinds, k] });
  const active = f.kinds.length || f.duration !== 'any' || f.res !== 'any' || f.imported !== 'any' || state.nav.tag;
  const title =
    state.nav.collectionId !== undefined
      ? state.collections.find((c) => c.id === state.nav.collectionId)?.name
      : state.nav.categoryId === null
        ? 'Sin categoría'
        : state.nav.categoryId !== undefined
          ? state.categories.find((c) => c.id === state.nav.categoryId)?.name
          : state.nav.section === '3d'
            ? '3D y texturas'
            : { all: 'Toda la biblioteca', favorites: 'Favoritos', recent: 'Usados recientemente', duplicates: 'Posibles duplicados', missing: 'Archivos no encontrados' }[state.nav.view];
  const crumbs = typeof state.nav.categoryId === 'number' ? pathOf(state.categories, state.nav.categoryId) : [];
  return (
    <div className="filterbar">
      <div className="fb-title">
        {crumbs.length > 1 ? (
          <nav className="crumbs" aria-label="Ubicación">
            <button
              className="icon-btn crumb-back"
              title="Volver a la carpeta superior"
              onClick={() => actions.setNav({ view: 'all', categoryId: crumbs[crumbs.length - 2].id })}
            >
              ←
            </button>
            {crumbs.map((c, i) => (
              <span key={c.id} className="crumb-wrap">
                {i > 0 && <span className="crumb-sep">›</span>}
                {i < crumbs.length - 1 ? (
                  <button className="crumb" data-folder-id={c.id} onClick={() => actions.setNav({ view: 'all', categoryId: c.id })}>
                    {c.name}
                  </button>
                ) : (
                  <h1>{c.name}</h1>
                )}
              </span>
            ))}
          </nav>
        ) : (
          <h1>{title}</h1>
        )}
        <span className="muted">{state.total} recurso(s)</span>
        <div className="fb-spacer" />
        <div className="fb-view">
        <input
          type="range"
          min={120}
          max={340}
          step={10}
          value={settings?.gridSize ?? 190}
          onChange={(e) => settings && actions.setSettings({ ...settings, gridSize: Number(e.target.value) })}
          onMouseUp={(e) => actions.updateSettings({ gridSize: Number((e.target as HTMLInputElement).value) })}
          title="Tamaño de miniaturas"
          className="size-slider"
          disabled={state.viewMode === 'list'}
        />
        <button
          className={`icon-btn sync-btn ${state.syncing ? 'spinning' : ''}`}
          onClick={() => actions.syncNow()}
          disabled={state.syncing}
          title="Actualizar: revisar las carpetas del disco (archivos movidos, renombrados, eliminados o nuevos)"
          aria-label="Actualizar desde el disco"
        >
          <IconRefresh size={16} />
        </button>
        <div className="seg">
          <button className={state.viewMode !== 'list' ? 'on' : ''} onClick={() => actions.setView('grid')} title="Cuadrícula (solo en este lugar)" aria-pressed={state.viewMode !== 'list'}>
            <IconGrid />
          </button>
          <button className={state.viewMode === 'list' ? 'on' : ''} onClick={() => actions.setView('list')} title="Lista (solo en este lugar)" aria-pressed={state.viewMode === 'list'}>
            <IconList />
          </button>
        </div>
        </div>
      </div>
      <div className="fb-controls">
        <div className="chips">
          {KINDS.map(({ k, label }) => (
            <button key={k} className={`chip ${f.kinds.includes(k) ? 'on' : ''}`} onClick={() => toggleKind(k)}>
              {label}
            </button>
          ))}
        </div>
        <select value={f.duration} onChange={(e) => actions.setFilters({ duration: e.target.value as Filters['duration'] })} title="Duración">
          <option value="any">Cualquier duración</option>
          <option value="short">Menos de 5 s</option>
          <option value="medium">5 – 30 s</option>
          <option value="long">30 s – 3 min</option>
          <option value="xlong">Más de 3 min</option>
        </select>
        <select value={f.res} onChange={(e) => actions.setFilters({ res: e.target.value as Filters['res'] })} title="Resolución">
          <option value="any">Cualquier resolución</option>
          <option value="720">720p o más</option>
          <option value="1080">1080p o más</option>
          <option value="2160">4K</option>
        </select>
        <select value={f.imported} onChange={(e) => actions.setFilters({ imported: e.target.value as Filters['imported'] })} title="Fecha de importación">
          <option value="any">Cualquier fecha</option>
          <option value="1">Últimas 24 h</option>
          <option value="7">Últimos 7 días</option>
          <option value="30">Últimos 30 días</option>
        </select>
        <select
          value={state.nav.tag ?? ''}
          onChange={(e) => actions.setNav({ ...state.nav, tag: e.target.value || undefined })}
          title="Etiqueta"
        >
          <option value="">Todas las etiquetas</option>
          {state.tags.map((t) => (
            <option key={t.name} value={t.name}>
              #{t.name} ({t.count})
            </option>
          ))}
        </select>
        <button
          className={`chip ${settings?.groupMaterials !== false ? 'on' : ''}`}
          onClick={() => actions.updateSettings({ groupMaterials: settings?.groupMaterials === false })}
          title="Muestra los mapas de un mismo material (color, normal, rugosidad…) como una sola tarjeta"
        >
          Agrupar materiales
        </button>
        {active ? (
          <button
            className="btn ghost small"
            onClick={() => {
              actions.setFilters({ kinds: [], duration: 'any', res: 'any', imported: 'any' });
              if (state.nav.tag) actions.setNav({ ...state.nav, tag: undefined });
            }}
          >
            Limpiar filtros
          </button>
        ) : null}
        <div className="sort">
          <IconSort />
          <select value={f.sort} onChange={(e) => actions.setFilters({ sort: e.target.value as Filters['sort'] })} title="Ordenar por">
            <option value="imported">Fecha de importación</option>
            <option value="name">Nombre</option>
            <option value="duration">Duración</option>
            <option value="recent">Uso reciente</option>
            <option value="size">Tamaño</option>
          </select>
          <button className="icon-btn" onClick={() => actions.setFilters({ dir: f.dir === 'asc' ? 'desc' : 'asc' })} title={f.dir === 'asc' ? 'Ascendente' : 'Descendente'}>
            {f.dir === 'asc' ? '↑' : '↓'}
          </button>
        </div>
      </div>
    </div>
  );
}
