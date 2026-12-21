// Conecta los cargadores con el protocolo krea:// (archivo principal y archivos relacionados del modelo).
import { KREA_BASE } from '../base';
import type { Asset } from '../../../shared/types';
import { loadModel, type Resolver } from './loaders';
import type { SceneData } from './types';
import { MODEL_PREVIEWABLE_EXT } from '../format';

export const depUrl = (id: number, rel: string) => `${KREA_BASE}/dep/${id}/${rel.split('/').map(encodeURIComponent).join('/')}`;

export function canPreviewModel(a: Pick<Asset, 'kind' | 'ext'>): boolean {
  return a.kind === 'model' && MODEL_PREVIEWABLE_EXT.has(a.ext.toLowerCase());
}

/** Tamaño máximo para la vista previa: los archivos enormes se catalogan pero no se cargan en el visor. */
export const MAX_PREVIEW_BYTES = 400 * 1024 * 1024;

export async function loadAssetModel(a: Asset): Promise<SceneData> {
  const get = async (url: string) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  };
  const res: Resolver = {
    url: (rel) => depUrl(a.id, rel),
    buffer: async (rel) => (await get(depUrl(a.id, rel))).arrayBuffer(),
    text: async (rel) => (await get(depUrl(a.id, rel))).text(),
  };
  return loadModel(a.ext, async () => (await get(`${KREA_BASE}/media/${a.id}?m=${a.mtimeMs}`)).arrayBuffer(), res);
}
