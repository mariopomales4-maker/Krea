// Asa de arrastre: inicia un arrastre NATIVO de Windows con los archivos originales.
// Antes comprueba que existen en el disco; si alguno no está disponible, lo indica y no se arrastra.
import { useEffect, useState, type ReactNode } from 'react';
import type { DragCheck } from '../../shared/types';
import { useApp } from '../App';
import { IconAlert, IconDrag } from './Icons';

const api = window.krea;

export function DragHandle(props: {
  ids: number[];
  withDependencies?: boolean;
  label?: ReactNode;
  hint?: string;
  compact?: boolean;
  /** cambia cuando cambian los recursos, para volver a comprobar */
  revision?: string;
}) {
  const { actions } = useApp();
  const [check, setCheck] = useState<DragCheck | null>(null);
  const key = props.ids.join(',') + (props.withDependencies ? '+d' : '') + (props.revision ?? '');
  useEffect(() => {
    let alive = true;
    setCheck(null);
    if (props.ids.length) api.files.dragCheck(props.ids, props.withDependencies).then((c) => alive && setCheck(c)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !!check && check.files.length > 0;
  const partial = !!check && check.unavailable.length > 0 && check.files.length > 0;
  const none = !!check && check.files.length === 0;
  const status = !check
    ? 'Comprobando archivos…'
    : none
      ? `No disponible: ${check.unavailable[0]?.reason ?? 'sin archivos'}`
      : partial
        ? `${check.unavailable.length} no disponible(s); se arrastrarán ${check.files.length}`
        : `${check.files.length} archivo(s) listos`;

  return (
    <div
      className={`drag-handle ${props.compact ? 'compact' : ''} ${ready ? 'ready' : ''} ${none ? 'blocked' : ''}`}
      draggable={ready}
      data-krea-drag=""
      onDragStart={(e) => {
        e.preventDefault();
        if (ready) actions.dragFiles(props.ids, props.withDependencies);
      }}
      title={`${props.hint ?? 'Arrastra a Premiere, Blender, el Explorador u otra app'}\n${status}`}
      aria-disabled={!ready}
    >
      {none ? <IconAlert size={16} /> : <IconDrag size={16} />}
      <span className="dh-text">
        <span className="dh-label">{props.label ?? 'Arrastrar archivo'}</span>
        {!props.compact && <span className="dh-status">{status}</span>}
      </span>
    </div>
  );
}
