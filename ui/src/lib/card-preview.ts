// Vista previa de vídeo dentro de la propia tarjeta. Solo UNA a la vez en toda la app.
//   - "click": botón ▶ de la tarjeta, con sonido (pausa lo que esté sonando; respeta el volumen guardado).
//   - "hover": al pasar el cursor (si el ajuste está activado), siempre en silencio, se detiene al salir.
import { useSyncExternalStore } from 'react';

export type PreviewMode = 'click' | 'hover';
type State = { assetId: number | null; mode: PreviewMode; playing: boolean };
let state: State = { assetId: null, mode: 'click', playing: false };
const listeners = new Set<() => void>();

function set(next: State): void {
  if (next.assetId === state.assetId && next.mode === state.mode && next.playing === state.playing) return;
  state = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const getCardPreview = (): State => state;

/** Estado de la vista previa de una tarjeta concreta (null si no es la activa). */
export function useCardPreview(assetId: number): { mode: PreviewMode; playing: boolean } | null {
  const key = useSyncExternalStore(subscribe, () => (state.assetId === assetId ? `${state.mode}:${state.playing ? 1 : 0}` : ''));
  if (!key) return null;
  const [mode, playing] = key.split(':');
  return { mode: mode as PreviewMode, playing: playing === '1' };
}

export function startCardPreview(assetId: number, mode: PreviewMode): void {
  // Un hover no interrumpe una vista previa con sonido que el usuario inició a propósito.
  if (mode === 'hover' && state.assetId !== null && state.assetId !== assetId && state.mode === 'click' && state.playing) return;
  if (mode === 'hover' && state.assetId === assetId && state.mode === 'click') return;
  set({ assetId, mode, playing: true });
}

export function setCardPreviewPlaying(assetId: number, playing: boolean): void {
  if (state.assetId === assetId) set({ ...state, playing });
}

/** Detiene la vista previa (de esa tarjeta, o la que haya) y vuelve a la miniatura. */
export function stopCardPreview(assetId?: number, onlyMode?: PreviewMode): void {
  if (state.assetId === null) return;
  if (assetId !== undefined && state.assetId !== assetId) return;
  if (onlyMode && state.mode !== onlyMode) return;
  set({ assetId: null, mode: 'click', playing: false });
}
