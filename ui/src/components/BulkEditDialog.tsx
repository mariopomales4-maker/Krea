import { useState } from 'react';
import { useApp } from '../App';
import { Modal } from './Overlays';
import { TagEditor } from './PreviewPanel';
import { folderOptions } from '../lib/folders';

const api = window.krea;

export function BulkEditDialog({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const { state, actions } = useApp();
  const selected = state.assets.filter((a) => ids.includes(a.id));
  const existing = [...new Set(selected.flatMap((a) => a.tags))].sort((a, b) => a.localeCompare(b, 'es'));
  const [category, setCategory] = useState('keep');
  const [add, setAdd] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [fav, setFav] = useState<'keep' | 'yes' | 'no'>('keep');

  const save = async () => {
    await actions.run(
      () =>
        api.library.bulkEdit({
          ids,
          ...(category === 'keep' ? {} : { categoryId: category === 'none' ? null : Number(category) }),
          ...(add.length ? { addTags: add } : {}),
          ...(remove.length ? { removeTags: remove } : {}),
          ...(fav === 'keep' ? {} : { favorite: fav === 'yes' }),
        }),
      `${ids.length} recurso(s) actualizados`,
    );
    onClose();
  };

  return (
    <Modal
      title={`Editar ${ids.length} recurso(s)`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancelar</button>
          <button className="btn primary" onClick={save}>Aplicar cambios</button>
        </>
      }
    >
      <p className="small muted">Solo se cambia lo que modifiques. Los nombres de archivo en el disco no se tocan.</p>
      <label className="field">
        <span>Carpeta</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="keep">— Sin cambios —</option>
          <option value="none">Sin categoría</option>
          {folderOptions(state.categories).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <div className="field">
        <span>Añadir etiquetas</span>
        <TagEditor tags={add} onChange={setAdd} suggestions={state.tags.map((t) => t.name)} />
      </div>
      {existing.length > 0 && (
        <div className="field">
          <span>Quitar etiquetas (clic para marcar)</span>
          <div className="tag-pick">
            {existing.map((t) => (
              <button key={t} className={`tag ${remove.includes(t) ? 'strike' : ''}`} onClick={() => setRemove((r) => (r.includes(t) ? r.filter((x) => x !== t) : [...r, t]))}>
                #{t}
              </button>
            ))}
          </div>
        </div>
      )}
      <label className="field">
        <span>Favorito</span>
        <select value={fav} onChange={(e) => setFav(e.target.value as typeof fav)}>
          <option value="keep">— Sin cambios —</option>
          <option value="yes">Marcar como favoritos</option>
          <option value="no">Quitar de favoritos</option>
        </select>
      </label>
    </Modal>
  );
}
