// Bandeja de preparación: reúne recursos para un vídeo concreto y permite arrastrarlos todos de una vez.
import { useEffect, useState } from 'react';
import type { Asset } from '../../shared/types';
import { useApp } from '../App';
import { formatBytes, formatDuration } from '../lib/format';
import { Thumb } from './LibraryView';
import { IconCopy, IconFolder, IconLayers, IconTray, IconX } from './Icons';
import { DragHandle } from './DragHandle';

const api = window.krea;

export function Tray() {
  const { state, actions } = useApp();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Asset[]>([]);
  const ids = state.tray;

  useEffect(() => {
    let alive = true;
    api.library.get(ids).then((list) => alive && setItems(list));
    return () => {
      alive = false;
    };
  }, [ids, state.assets]);

  useEffect(() => {
    if (ids.length && !open) setOpen(true);
    if (!ids.length) setOpen(false);
  }, [ids.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = items.reduce((n, a) => n + a.size, 0);
  const missing = items.filter((a) => a.missing).length;

  return (
    <div className={`tray ${open ? 'open' : ''}`}>
      <div className="tray-bar">
        <button className="tray-toggle" onClick={() => setOpen((o) => !o)}>
          <IconTray size={16} />
          <strong>Bandeja de preparación</strong>
          <span className="nav-count">{ids.length}</span>
          <span className="muted tiny">{ids.length ? `${formatBytes(total)}${missing ? ` · ${missing} no encontrado(s)` : ''}` : 'Doble clic o Ctrl+B para añadir'}</span>
          <span className="caret">{open ? '▾' : '▴'}</span>
        </button>
        {ids.length > 0 && (
          <div className="tray-actions">
            <DragHandle compact ids={ids} revision={items.map((a) => `${a.id}:${a.missing}`).join()} label={`Arrastrar todo (${ids.length})`} hint="Arrastra todos los archivos de la bandeja a tu editor" />
            <button className="btn small" onClick={() => actions.exportToFolder(ids)} title="Copia los originales conservando nombres y sin sobrescribir">
              <IconFolder size={14} /> Copiar a carpeta de proyecto…
            </button>
            <button className="btn small" onClick={() => actions.newCollection(ids)}>
              <IconLayers size={14} /> Guardar como colección
            </button>
            <button className="btn small ghost" onClick={() => actions.copyPaths(ids)}>
              <IconCopy size={14} /> Copiar rutas
            </button>
            <button className="btn small ghost" onClick={() => actions.clearTray()}>Vaciar</button>
          </div>
        )}
      </div>
      {open && ids.length > 0 && (
        <div className="tray-items">
          {items.map((a) => (
            <div
              key={a.id}
              className={`tray-item ${state.selection.has(a.id) && state.selection.size === 1 ? 'selected' : ''}`}
              onClick={() => actions.select([a.id], a.id)}
              draggable={!a.missing}
              data-krea-drag=""
              onDragStart={(e) => {
                e.preventDefault();
                if (!a.missing) actions.dragFiles([a.id]);
              }}
              title={a.missing ? `${a.path}\nNo disponible: el archivo no está en el disco` : a.path}
            >
              <Thumb asset={a} />
              <div className="ti-name">{a.displayName}</div>
              <div className="ti-sub tiny muted">{a.duration ? formatDuration(a.duration) : `.${a.ext}`}</div>
              <button
                className="ti-remove"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.removeFromTray([a.id]);
                }}
                title="Quitar de la bandeja"
              >
                <IconX size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
