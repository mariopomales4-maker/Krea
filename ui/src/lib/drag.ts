// Arrastrar en Krea: un solo mecanismo, el arrastre del sistema operativo (como el Explorador).
//  · Fuera de Krea (Premiere, DaVinci, el Explorador…) llegan los archivos originales.
//  · Dentro de Krea, al soltar sobre una carpeta, se mueven de verdad en el disco.
// En Windows el arrastre HTML no sirve para ninguna de las dos cosas con la recepción de archivos de
// Tauri activada, así que nunca se usa: la interfaz recibe eventos HTML sintéticos (ver bridge.ts).
import { Channel } from '@tauri-apps/api/core';
import { call } from './v2';
// «?inline»: el icono va dentro del código como data:image/png;base64 y se pasa tal cual.
// (Antes se leía con fetch(), y la política de seguridad bloqueaba leer «data:» → «Failed to fetch».)
import dragIconInline from '../../build-assets/drag.png?inline';

export type InternalDrag = { kind: 'assets'; ids: number[] } | { kind: 'folder'; id: number };

/** PNG transparente de 1×1 por si el icono no estuviera disponible: el arrastre nunca depende de él. */
const FALLBACK_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export function dragIcon(): string {
  return typeof dragIconInline === 'string' && dragIconInline.startsWith('data:image/png;base64,') ? dragIconInline : FALLBACK_ICON;
}

let current: InternalDrag | null = null;
let consumed = false;

/** Lo que se está arrastrando desde Krea (null si no hay arrastre o viene de fuera). */
export function internalDrag(): InternalDrag | null {
  return current;
}

/** Krea soltó el arrastre sobre sí misma (mover a una carpeta): ya no cuenta como «usado». */
export function consumeInternalDrag(): InternalDrag | null {
  const d = current;
  consumed = true;
  current = null;
  return d;
}

export function clearInternalDrag() {
  current = null;
}

/**
 * Inicia el arrastre del sistema con estas rutas. Debe llamarse con el botón del ratón pulsado.
 * `onDroppedOutside` se llama si se soltó en otro programa (para marcar los recursos como usados).
 */
export async function startSystemDrag(paths: string[], internal: InternalDrag | null, onDroppedOutside?: () => void): Promise<void> {
  current = internal;
  consumed = false;
  const mine = internal;
  const onEvent = new Channel<{ result?: string }>();
  onEvent.onmessage = (m) => {
    // El aviso de «soltado» de Krea y el final del arrastre llegan casi a la vez; se espera un poco
    // para que el soltar dentro de Krea lea primero lo que se arrastraba.
    setTimeout(() => {
      const dropped = String(m?.result ?? '').toLowerCase() === 'dropped';
      if (dropped && !consumed && onDroppedOutside) onDroppedOutside();
      if (current === mine) current = null;
      window.dispatchEvent(new Event('krea-drag-end'));
    }, 400);
  };
  try {
    await call('plugin:drag|start_drag', { item: paths, image: dragIcon(), options: { mode: 'copy' }, onEvent });
  } catch (e) {
    if (current === mine) current = null;
    throw e;
  }
}
