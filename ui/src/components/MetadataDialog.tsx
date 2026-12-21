// Editor de metadatos REALES del archivo (se guardan dentro del archivo, no solo en Krea).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, MetaField, MetadataInfo } from '../../shared/types';
import { useApp } from '../App';
import { Modal, useUi } from './Overlays';
import { releaseAll } from '../lib/media-bus';
import { stopCardPreview } from '../lib/card-preview';
import { formatShortDate } from '../lib/format';

const api = window.krea;

const LABELS: Record<MetaField, string> = {
  title: 'Título',
  artist: 'Artista',
  album: 'Álbum',
  album_artist: 'Artista del álbum',
  genre: 'Género',
  date: 'Año',
  track: 'Número de pista',
  disc: 'Número de disco',
  composer: 'Compositor',
  comment: 'Comentarios',
  copyright: 'Copyright',
  description: 'Descripción',
};
const ORDER: MetaField[] = ['title', 'artist', 'album', 'album_artist', 'genre', 'date', 'track', 'disc', 'composer', 'copyright', 'comment', 'description'];
const LONG = new Set<MetaField>(['comment', 'description']);
const HINT: Partial<Record<MetaField, string>> = { track: 'p. ej. 3 o 3/12', disc: 'p. ej. 1 o 1/2', date: 'p. ej. 2026' };

export function MetadataDialog({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  useApp();
  const ui = useUi();
  const [info, setInfo] = useState<MetadataInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [values, setValues] = useState<Partial<Record<MetaField, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const pendingRef = useRef<Partial<Record<MetaField, string>>>({});
  const load = useCallback(async () => {
    try {
      const i = await api.metadata.read(asset.id);
      setInfo(i);
      // Lo que el usuario está escribiendo y aún no guardó se mantiene (p. ej. al cambiar la portada).
      setValues({ ...i.values, ...pendingRef.current });
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [asset.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const changes = useMemo(() => {
    const out: Partial<Record<MetaField, string>> = {};
    if (!info) return out;
    for (const f of info.fields) {
      const now = (values[f] ?? '').trim();
      if (now !== (info.values[f] ?? '')) out[f] = now;
    }
    return out;
  }, [info, values]);
  const dirty = Object.keys(changes).length > 0;
  pendingRef.current = changes;

  const doSave = async (what: string, req: Parameters<typeof api.metadata.save>[0]) => {
    setBusy(what);
    setError(null);
    setNotice(null);
    // El reproductor suelta el archivo antes de reescribirlo (en Windows un archivo en uso no se puede sustituir).
    releaseAll();
    stopCardPreview(asset.id);
    try {
      const r = await api.metadata.save(req);
      if (r.cancelled) return false;
      if (!r.ok) {
        setError(r.error ?? 'No se pudo guardar.');
        return false;
      }
      await load();
      const base = what === 'cover'
        ? `Portada ${req.cover === 'remove' ? 'quitada' : 'guardada'} en el archivo.${Object.keys(pendingRef.current).length ? ' Los demás cambios se guardan al pulsar «Guardar en el archivo».' : ''}`
        : 'Guardado en el archivo.';
      setNotice(r.warnings?.length ? `${base} El formato ajustó: ${r.warnings.join('; ')}` : base);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!dirty) return onClose();
    const ok = await doSave('save', { id: asset.id, changes });
    if (ok) pendingRef.current = {};
    if (ok) {
      ui.toast('ok', 'Metadatos guardados en el archivo');
      onClose();
    }
  };

  const restore = async (backupId: number) => {
    setBusy('restore');
    setError(null);
    releaseAll();
    stopCardPreview(asset.id);
    try {
      const r = await api.metadata.restore(asset.id, backupId);
      if (!r.ok) setError(r.error ?? 'No se pudo restaurar.');
      else {
        await load();
        setNotice('Archivo restaurado a como estaba antes de esa edición.');
      }
    } finally {
      setBusy(null);
    }
  };

  const fields = info ? ORDER.filter((f) => info.fields.includes(f)) : [];
  const unsupported = info ? ORDER.filter((f) => !info.fields.includes(f)) : [];

  return (
    <Modal
      title={`Metadatos · ${asset.displayName}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose} disabled={busy !== null}>Cancelar</button>
          <button className="btn primary" onClick={save} disabled={!info?.editable || busy !== null || !dirty}>
            {busy === 'save' ? 'Guardando…' : 'Guardar en el archivo'}
          </button>
        </>
      }
    >
      {loadError && <div className="callout warn">{loadError}</div>}
      {!info && !loadError && <p className="muted small">Leyendo metadatos del archivo…</p>}
      {info && (
        <div className="meta-editor">
          <p className="small muted">
            Formato: <b>{info.format}</b> · {asset.fileName}. Los cambios se guardan <b>dentro del archivo</b> (sin recodificar el audio ni el vídeo);
            antes se comprueba la copia y se guarda una copia del original.
          </p>
          {!info.editable && <div className="callout warn">{info.reason}</div>}
          {info.editable && (
            <div className="meta-layout">
              {asset.kind === 'audio' && (
                <div className="meta-cover">
                  <div className="meta-cover-img">
                    {info.cover.dataUrl ? <img src={info.cover.dataUrl} alt="Portada" /> : <span className="muted tiny">{info.cover.present ? 'Portada' : 'Sin portada'}</span>}
                  </div>
                  {info.cover.supported ? (
                    <>
                      <button className="btn small" disabled={busy !== null} onClick={() => void doSave('cover', { id: asset.id, changes: {}, cover: 'pick' })}>
                        {busy === 'cover' ? 'Guardando…' : info.cover.present ? 'Cambiar portada…' : 'Añadir portada…'}
                      </button>
                      {info.cover.present && (
                        <button className="btn small ghost" disabled={busy !== null} onClick={() => void doSave('cover', { id: asset.id, changes: {}, cover: 'remove' })}>
                          Quitar portada
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="tiny muted">Este formato no admite portada desde Krea.</span>
                  )}
                </div>
              )}
              <div className="meta-fields">
                {fields.map((f) => (
                  <label key={f} className={`field ${LONG.has(f) ? 'span2' : ''}`}>
                    <span>
                      {LABELS[f]}
                      {changes[f] !== undefined && <em className="meta-changed"> · modificado</em>}
                    </span>
                    {LONG.has(f) ? (
                      <textarea rows={2} value={values[f] ?? ''} maxLength={4000} onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))} />
                    ) : (
                      <input value={values[f] ?? ''} maxLength={4000} placeholder={HINT[f]} onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))} />
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}
          {info.editable && unsupported.length > 0 && (
            <p className="tiny muted">Este formato no puede guardar: {unsupported.map((f) => LABELS[f]).join(', ')}.</p>
          )}
          {info.other.length > 0 && (
            <details className="meta-other">
              <summary className="small">Otros datos del archivo ({info.other.length}) · se conservan siempre</summary>
              <dl>
                {info.other.map((o) => (
                  <div key={o.key}>
                    <dt>{o.key}</dt>
                    <dd>{o.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {info.backups && info.backups.length > 0 && (
            <div className="meta-backups small">
              <span className="muted">Copias del original antes de editar:</span>
              {info.backups.map((b) => (
                <button key={b.id} className="btn small ghost" disabled={busy !== null} onClick={() => void restore(b.id)} title="Devuelve el archivo exactamente a como estaba">
                  Restaurar la de {formatShortDate(b.createdAt)} {new Date(b.createdAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </button>
              ))}
            </div>
          )}
          {error && <div className="callout warn" role="alert">{error}</div>}
          {notice && <div className="callout ok">{notice}</div>}
        </div>
      )}
    </Modal>
  );
}
