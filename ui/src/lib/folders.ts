// Utilidades del árbol de carpetas (categorías con subcarpetas) para menús, selectores y rutas.
import type { Category, CategorySection } from '../../shared/types';

export function childrenOf(cats: Category[], parentId: number | null): Category[] {
  return cats.filter((c) => c.parentId === parentId);
}

export function pathOf(cats: Category[], id: number | null | undefined): Category[] {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const out: Category[] = [];
  let cur = id != null ? byId.get(id) : undefined;
  const seen = new Set<number>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId != null ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

export function pathLabel(cats: Category[], id: number | null | undefined): string {
  return pathOf(cats, id).map((c) => c.name).join(' › ');
}

/** Opciones para <select> y menús: las subcarpetas muestran su ruta completa (puede haber varias "Chill"). */
export function folderOptions(cats: Category[], section?: CategorySection): { id: number; label: string }[] {
  return cats.filter((c) => !section || c.section === section).map((c) => ({ id: c.id, label: c.depth ? pathLabel(cats, c.id) : c.name }));
}

/** ¿Está `id` dentro de `ancestor` (o es él)? */
export function isWithin(cats: Category[], id: number, ancestor: number): boolean {
  return pathOf(cats, id).some((c) => c.id === ancestor);
}
