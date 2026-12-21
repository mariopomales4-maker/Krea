// Funciones nuevas de Krea 2 (Rust + Tauri): carpetas reales, operaciones de archivos, deshacer,
// migración desde 1.x, actualizaciones y Claude. La API heredada de 1.x vive en ../bridge.ts.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export class KreaError extends Error {
  code: string;
  constructor(message: string, code = 'error') {
    super(message);
    this.code = code;
  }
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === 'object' && 'message' in e) {
      const o = e as { message: string; code?: string };
      throw new KreaError(o.message, o.code);
    }
    throw new KreaError(String(e));
  }
}

/** Suscripción a un evento del núcleo; devuelve la función para darse de baja. */
export function on<T>(event: string, cb: (payload: T) => void): () => void {
  let off: (() => void) | null = null;
  let dead = false;
  listen<T>(event, (e) => cb(e.payload)).then((u) => {
    if (dead) u();
    else off = u;
  });
  return () => {
    dead = true;
    off?.();
  };
}

export interface RootDto {
  id: number;
  path: string;
  name: string;
  available: boolean;
  watching: boolean;
  watch: boolean;
  files: number;
  folderId: number | null;
  /** Biblioteca creada por Krea (sus carpetas se muestran directamente). */
  created?: boolean;
}

/** Qué es cada cosa que se va a importar (ver import_inspect). */
export interface InspectItem {
  path: string;
  name: string;
  isDir: boolean;
  status: 'new' | 'inside' | 'missing';
  folderId: number | null;
  absorbs: string[];
}

export interface Conflict {
  src: string;
  dst: string;
  name: string;
  srcSize: number;
  dstSize: number;
  srcModified: number;
  dstModified: number;
  isDir: boolean;
}

export interface OpReport {
  groupId: number;
  label: string;
  done: number;
  skipped: number;
  failed: { path: string; code: string; message: string }[];
  notes: string[];
  results: string[];
}

export interface OpProgress {
  itemsDone: number;
  itemsTotal: number;
  bytesDone: number;
  bytesTotal: number;
}

export type OnConflict = 'ask' | 'rename' | 'skip' | 'replace';

export interface LegacySummary {
  path: string;
  schema: number;
  assets: number;
  foundOnDisk: number;
  favorites: number;
  tagged: number;
  tags: number;
  collections: number;
  categories: [string, number][];
  roots: { path: string; exists: boolean }[];
  managedDir: string | null;
  imported: boolean;
}

export interface OrganizePlan {
  items: { src: string; destDir: string; category: string }[];
  alreadyInPlace: number;
  missing: number;
  uncategorized: number;
  bytes: number;
}

export interface AiStatus {
  enabled: boolean;
  hasKey: boolean;
  consent: boolean;
  model: string;
}

export interface ChatResult {
  reply: string;
  results: number[];
  proposals: { ids: number[]; folder_id: number; reason?: string }[];
  tagProposals: { id: number; tags: string[] }[];
  localOnly: boolean;
}

let jobSeq = 0;
export const newJob = (p: string) => `${p}-${Date.now()}-${++jobSeq}`;

export const v2 = {
  roots: () => call<RootDto[]>('roots_list'),
  addRoot: (path: string) => call<void>('root_add', { path }),
  inspect: (paths: string[]) => call<InspectItem[]>('import_inspect', { paths }),
  createLibrary: (parent: string, name: string, withFolders: boolean) => call<void>('root_create', { parent, name, withFolders }),
  removeRoot: (id: number) => call<void>('root_remove', { id }),
  setRootWatch: (id: number, on: boolean) => call<void>('root_set_watch', { id, on }),
  setSyncEnabled: (on: boolean) => call<void>('sync_set_enabled', { on }),
  notes: () => call<string[]>('app_notes'),
  ready: () => call<void>('app_ready'),
  kvGet: (key: string) => call<string | null>('kv_get', { key }),
  kvSet: (key: string, value: string) => call<void>('kv_set', { key, value }),

  plan: (paths: string[], folderId: number | null, destPath?: string) => call<Conflict[]>('fs_plan', { paths, folderId, destPath: destPath ?? null }),
  transfer: (paths: string[], folderId: number | null, mode: 'move' | 'copy', onConflict: OnConflict, destPath?: string) =>
    call<OpReport>('fs_transfer', { paths, folderId, destPath: destPath ?? null, mode, onConflict, job: newJob('op') }),
  trash: (ids: number[], paths: string[] = []) => call<OpReport>('fs_trash', { ids, paths }),
  undo: (group?: number) => call<OpReport>('fs_undo', { group: group ?? null }),
  history: () => call<{ id: number; label: string; createdAt: number; undone: boolean; items: number }[]>('fs_history'),
  cancel: (job: string) => call<boolean>('fs_cancel', { job }),
  paths: (ids: number[]) => call<string[]>('assets_paths', { ids }),
  onProgress: (cb: (p: { job: string; progress: OpProgress }) => void) => on('krea://op-progress', cb),
  findDuplicates: () => call<number>('duplicates_find'),

  legacyFind: () => call<string | null>('legacy_find'),
  legacyInspect: (path: string) => call<LegacySummary>('legacy_inspect', { path }),
  legacyImport: (path: string) => call<number>('legacy_import', { path }),
  legacyPlan: (path: string, rootId: number) => call<OrganizePlan>('legacy_plan', { path, rootId }),
  legacyOrganize: (path: string, rootId: number, mode: 'copy' | 'move') => call<OpReport>('legacy_organize', { path, rootId, mode, job: newJob('legacy') }),

  aiStatus: () => call<AiStatus>('ai_status'),
  aiSetKey: (key: string) => call<void>('ai_set_key', { key }),
  aiClearKey: () => call<void>('ai_clear_key'),
  aiChat: (messages: { role: 'user' | 'assistant'; content: string }[]) => call<ChatResult>('ai_chat', { messages }),
};

/** Resumen corto de un informe de operación para un aviso. */
export function reportText(r: OpReport): { ok: boolean; title: string; detail?: string } {
  const parts = [r.done && `${r.done} hecho(s)`, r.skipped && `${r.skipped} omitido(s)`, r.failed.length && `${r.failed.length} con error`].filter(Boolean);
  const detail = [
    ...r.failed.slice(0, 3).map((f) => `${f.path.split(/[\\/]/).pop()}: ${f.message}`),
    ...r.notes,
  ].join(' · ');
  return { ok: r.failed.length === 0, title: `${r.label}: ${parts.join(', ') || 'nada que hacer'}`, detail: detail || undefined };
}
