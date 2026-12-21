// Búsqueda en lenguaje natural. Sin Claude funciona en local (sin Internet); con Claude activado
// (Ajustes › Carpetas, actualizaciones y Claude) puede proponer movimientos y etiquetas, que se confirman aquí.
import { useState } from 'react';
import { useApp } from '../App';
import { useUi } from './Overlays';
import { v2, reportText, type ChatResult } from '../lib/v2';
import { errorMessage } from '../lib/format';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  result?: ChatResult;
}

export function AiPanel() {
  const { state, actions } = useApp();
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const folderName = (id: number) => state.categories.find((c) => c.id === id)?.name ?? `carpeta ${id}`;

  const send = async () => {
    const q = text.trim();
    if (!q) return;
    const next: Msg[] = [...log, { role: 'user', content: q }];
    setLog(next);
    setText('');
    setBusy(true);
    try {
      const r = await v2.aiChat(next.slice(-10).map(({ role, content }) => ({ role, content })));
      setLog([...next, { role: 'assistant', content: r.reply, result: r }]);
      if (r.results.length) actions.showResults(r.results);
    } catch (e) {
      setLog([...next, { role: 'assistant', content: errorMessage(e) }]);
    } finally {
      setBusy(false);
    }
  };

  const applyMove = async (p: ChatResult['proposals'][number]) => {
    const ok = await ui.confirm({
      title: 'Mover archivos (propuesta de Claude)',
      message: <>Se moverán {p.ids.length} archivo(s) a «{folderName(p.folder_id)}» en el disco. {p.reason}</>,
      confirmLabel: 'Mover',
    });
    if (ok) await actions.moveToFolder(p.ids, p.folder_id);
  };
  const applyTags = async (r: ChatResult) => {
    const ok = await ui.confirm({ title: 'Añadir etiquetas (propuesta de Claude)', message: <>Se añadirán etiquetas a {r.tagProposals.length} recurso(s).</>, confirmLabel: 'Añadir' });
    if (!ok) return;
    for (const t of r.tagProposals) await window.krea.library.bulkEdit({ ids: [t.id], addTags: t.tags });
    ui.toast('ok', 'Etiquetas añadidas');
  };

  return (
    <>
      {state.resultIds && (
        <div className="results-banner" style={{ position: 'fixed', top: 0, left: '50%', transform: 'translateX(-50%)', zIndex: 50, borderRadius: '0 0 10px 10px' }}>
          Mostrando {state.resultIds.length} resultado(s) de la búsqueda
          <button className="btn small ghost" onClick={() => actions.showResults(null)}>Ver todo</button>
        </div>
      )}
      <button className="btn ai-fab" onClick={() => setOpen((o) => !o)} title="Buscar con una frase (sin Internet) o con Claude">✦ Preguntar</button>
      {open && (
        <div className="ai-panel">
          <header>
            <b>Buscar con una frase</b>
            <button className="btn small ghost" onClick={() => setOpen(false)}>✕</button>
          </header>
          <div className="ai-log">
            {!log.length && <div className="muted small">Ejemplos: «green screens de explosiones de menos de 10 segundos», «sonidos de whoosh», «recursos para un vídeo de Minecraft».</div>}
            {log.map((m, i) => (
              <div key={i} className={`ai-msg ${m.role}`}>
                {m.content}
                {m.result?.localOnly && <div className="small muted">Búsqueda local, sin IA.</div>}
                {m.result?.proposals.map((p, j) => (
                  <div key={j} className="v2-row" style={{ marginTop: 6 }}>
                    <span className="small">Mover {p.ids.length} a «{folderName(p.folder_id)}»</span>
                    <button className="btn small" onClick={() => applyMove(p)}>Revisar y mover</button>
                  </div>
                ))}
                {!!m.result?.tagProposals.length && <button className="btn small" style={{ marginTop: 6 }} onClick={() => applyTags(m.result!)}>Revisar etiquetas propuestas</button>}
              </div>
            ))}
            {busy && <div className="muted small">Pensando…</div>}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="¿Qué buscas?" disabled={busy} />
            <button className="btn primary" disabled={busy || !text.trim()}>Buscar</button>
          </form>
        </div>
      )}
    </>
  );
}

void reportText;
