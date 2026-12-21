// Clasificación de música: sugerencias automáticas (locales) que el usuario confirma o descarta.
import { useEffect, useState } from 'react';
import { MOOD_NAMES, MOOD_UNCLASSIFIED, SFX_TYPE_NAMES, type Asset, type MusicSuggestion } from '../../shared/types';
import { useApp } from '../App';
import { IconCheck, IconRefresh, IconX } from './Icons';

const api = window.krea;
const KIND_LABEL: Record<MusicSuggestion['kind'], string> = { genre: 'Género', mood: 'Ambiente', energy: 'Energía', vocals: 'Voz' };
const SOURCE_LABEL: Record<MusicSuggestion['source'], string> = {
  metadatos: 'según las etiquetas del archivo',
  nombre: 'según el nombre del archivo',
  audio: 'según el análisis del sonido (aproximado)',
};
const UNCLASSIFIED = 'Sin clasificar';

export function MusicPanel({ asset }: { asset: Asset }) {
  const { actions, state } = useApp();
  const rootName = asset.categoryId ? (() => {
    let c = state.categories.find((x) => x.id === asset.categoryId);
    while (c && c.parentId !== null) c = state.categories.find((x) => x.id === c!.parentId);
    return c?.name;
  })() : undefined;
  const isSfx = rootName === 'Efectos de sonido' || (!asset.musicInfo?.mood && !!asset.musicInfo?.sfx);
  if (isSfx) return <SfxPanel asset={asset} />;
  const [items, setItems] = useState<MusicSuggestion[] | null>(null);
  const reload = () => api.music.suggestions(asset.id).then(setItems).catch(() => setItems([]));
  useEffect(() => {
    reload();
  }, [asset.id, asset.musicStatus, asset.musicInfo?.analyzedSeconds, asset.tags.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  if (asset.musicStatus === 'none' && !items?.length) {
    return (
      <div className="music-panel">
        <div className="mp-head">
          <strong className="small">Clasificación de música</strong>
          <button className="btn small ghost" onClick={() => actions.run(() => api.music.analyze([asset.id]))}>Analizar</button>
        </div>
        <p className="tiny muted">Los audios cortos (efectos) no se analizan automáticamente. Puedes pedir un análisis si es una canción.</p>
      </div>
    );
  }
  const info = asset.musicInfo;
  const byKind = (k: MusicSuggestion['kind']) => (items ?? []).filter((s) => s.kind === k);
  const act = async (fn: () => Promise<void>) => {
    await actions.run(fn);
    reload();
  };
  return (
    <div className="music-panel">
      <div className="mp-head">
        <strong className="small">Clasificación de música</strong>
        <button className="icon-btn" title="Volver a analizar (respeta lo que ya confirmaste o descartaste)" onClick={() => act(() => api.music.analyze([asset.id]))}>
          <IconRefresh size={14} />
        </button>
      </div>
      {asset.musicStatus === 'pending' && <p className="tiny muted">Analizando en segundo plano…</p>}
      {info?.error && <p className="tiny err-text">No se pudo analizar el sonido: {info.error}</p>}
      {info && !info.error && (
        <div className="mp-facts tiny muted">
          {info.bpm ? <span>{info.bpm} BPM</span> : <span>Tempo: sin determinar</span>}
          <span>Volumen medio {info.rmsDb} dB</span>
          <span>Dinámica {info.dynamicRangeDb} dB</span>
          {info.tags?.genre && <span>Etiqueta del archivo: «{info.tags.genre}»</span>}
        </div>
      )}
      <MoodSelector asset={asset} />
      {!!asset.musicInfo?.mood?.secondary?.length && (
        <div className="mood-row">
          <span className="mp-kind">También</span>
          <div className="mood-info">
            {asset.musicInfo.mood.secondary.join(', ')} · añadidas como etiquetas (si quitas una, Krea no la volverá a poner)
          </div>
        </div>
      )}
      {(['genre', 'energy', 'vocals'] as const).map((k) => {
        const list = byKind(k);
        if (!list.length) return null;
        return (
          <div className="mp-row" key={k}>
            <span className="mp-kind">{KIND_LABEL[k]}</span>
            <div className="mp-chips">
              {list.map((sg) =>
                sg.value === UNCLASSIFIED ? (
                  <span key={sg.id} className="sugg none" title="No hay información suficiente para sugerir nada">{UNCLASSIFIED}</span>
                ) : sg.status === 'accepted' ? (
                  <span key={sg.id} className="sugg accepted" title="Confirmada: es una etiqueta del recurso">
                    <IconCheck size={11} /> {sg.value}
                    <button onClick={() => act(() => api.music.reject(sg.id))} title="Quitar esta etiqueta"><IconX size={10} /></button>
                  </span>
                ) : (
                  <span key={sg.id} className="sugg" title={`Sugerencia ${SOURCE_LABEL[sg.source]}`}>
                    {sg.value}
                    <span className="sugg-src">{sg.source === 'audio' ? '≈' : sg.source === 'nombre' ? 'nombre' : 'archivo'}</span>
                    <button onClick={() => act(() => api.music.accept(sg.id))} title="Confirmar como etiqueta"><IconCheck size={11} /></button>
                    <button onClick={() => act(() => api.music.reject(sg.id))} title="Descartar"><IconX size={10} /></button>
                  </span>
                ),
              )}
            </div>
          </div>
        );
      })}
      <p className="tiny muted">
        Las sugerencias (borde discontinuo) no son etiquetas hasta que las confirmas con ✓. «≈» indica una estimación por el sonido.
        La licencia o el copyright nunca se deducen: usa el campo «Licencia».
      </p>
    </div>
  );
}

/** Ambiente de la canción = su subcarpeta en Música. Elegirlo a mano es una corrección que Krea respeta siempre. */
function MoodSelector({ asset }: { asset: Asset }) {
  const { state, actions } = useApp();
  const mood = asset.musicInfo?.mood;
  const folder = asset.categoryId ? state.categories.find((c) => c.id === asset.categoryId) : undefined;
  const parent = folder?.parentId ? state.categories.find((c) => c.id === folder.parentId) : undefined;
  const inMusicMood = parent?.name === 'Música' && parent.parentId === null;
  const manualValue = asset.moodManual && inMusicMood
    ? ([...MOOD_NAMES, MOOD_UNCLASSIFIED] as string[]).find((m) => m.localeCompare(folder!.name, 'es', { sensitivity: 'base' }) === 0) ?? ''
    : '';
  const value = asset.moodManual ? manualValue || 'manual-otro' : 'auto';
  const set = async (v: string) => {
    const r = await actions.run(() => api.music.setMood(asset.id, v));
    if (r) actions.refresh();
  };
  return (
    <div className="mood-row">
      <span className="mp-kind">Ambiente</span>
      <div>
        <select value={value} onChange={(e) => set(e.target.value)} aria-label="Ambiente de la canción">
          <option value="auto">Automático{mood ? ` (Krea: ${mood.value})` : ''}</option>
          {asset.moodManual && !manualValue && <option value="manual-otro">Colocada a mano en «{folder?.name ?? 'Sin categoría'}»</option>}
          {[...MOOD_NAMES, MOOD_UNCLASSIFIED].map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <div className="mood-info">
          {asset.moodManual
            ? 'Elegido por ti: Krea no lo cambiará en futuros análisis. Elige «Automático» para que vuelva a decidir Krea.'
            : mood
              ? mood.value === MOOD_UNCLASSIFIED
                ? `Sin confianza suficiente para clasificarla. ${mood.reason}.`
                : `Estimado por el sonido · confianza ${Math.round(mood.confidence * 100)}% · ${mood.reason}${mood.key ? ` · ${mood.key}` : ''}`
              : asset.musicStatus === 'pending'
                ? 'Analizando…'
                : 'Aún sin analizar.'}
        </div>
      </div>
    </div>
  );
}

/** Efecto de sonido: tipo (= subcarpeta de Efectos) y emociones (= etiquetas automáticas). */
function SfxPanel({ asset }: { asset: Asset }) {
  const { state, actions } = useApp();
  const sfx = asset.musicInfo?.sfx;
  const folder = asset.categoryId ? state.categories.find((c) => c.id === asset.categoryId) : undefined;
  const manualValue = asset.moodManual && folder ? ([...SFX_TYPE_NAMES, MOOD_UNCLASSIFIED] as string[]).find((t) => t.localeCompare(folder.name, 'es', { sensitivity: 'base' }) === 0) ?? '' : '';
  const value = asset.moodManual ? manualValue || 'manual-otro' : 'auto';
  const set = async (v: string) => {
    const r = await actions.run(() => api.music.setMood(asset.id, v));
    if (r) actions.refresh();
  };
  return (
    <div className="music-panel">
      <div className="mp-head">
        <strong className="small">Clasificación del efecto</strong>
        <button className="icon-btn" title="Volver a analizar (respeta tus correcciones)" onClick={() => actions.run(() => api.music.analyze([asset.id]))}>
          <IconRefresh size={14} />
        </button>
      </div>
      <div className="mood-row">
        <span className="mp-kind">Tipo</span>
        <div>
          <select value={value} onChange={(e) => set(e.target.value)} aria-label="Tipo de efecto">
            <option value="auto">Automático{sfx ? ` (Krea: ${sfx.type})` : ''}</option>
            {asset.moodManual && !manualValue && <option value="manual-otro">Colocado a mano en «{folder?.name ?? 'Sin categoría'}»</option>}
            {[...SFX_TYPE_NAMES, MOOD_UNCLASSIFIED].map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <div className="mood-info">
            {asset.moodManual
              ? 'Elegido por ti: Krea no lo cambiará. Elige «Automático» para que vuelva a decidir Krea.'
              : sfx
                ? sfx.type === MOOD_UNCLASSIFIED
                  ? `Sin confianza suficiente. ${sfx.reason}.`
                  : `Estimado por el sonido · confianza ${Math.round(sfx.confidence * 100)}% · ${sfx.reason}`
                : asset.musicStatus === 'pending'
                  ? 'Analizando…'
                  : 'Aún sin analizar.'}
          </div>
        </div>
      </div>
      <div className="mood-row">
        <span className="mp-kind">Emoción</span>
        <div className="mood-info">
          {sfx?.emotions?.length ? `${sfx.emotions.join(', ')} · añadidas como etiquetas` : 'Ninguna (no todos los efectos la necesitan, p. ej. clics o pasos).'}
        </div>
      </div>
      <p className="tiny muted">Organización interna de Krea: el archivo no se mueve ni se modifica.</p>
    </div>
  );
}
