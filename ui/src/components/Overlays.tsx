// Modales, confirmaciones, avisos y menú contextual. Electron no admite window.prompt, así que todo es propio.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconX } from './Icons';

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [props.onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'wide' : ''}`} role="dialog" aria-label={props.title}>
        <div className="modal-head">
          <h2>{props.title}</h2>
          <button className="icon-btn" onClick={props.onClose} title="Cerrar">
            <IconX />
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

// ---------- Diálogos basados en promesas ----------

interface ConfirmOpts {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}
interface PromptOpts {
  title: string;
  label: string;
  initial?: string;
  confirmLabel?: string;
}
type DialogState =
  | { kind: 'confirm'; opts: ConfirmOpts; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOpts; resolve: (v: string | null) => void }
  | null;

interface Toast {
  id: number;
  kind: 'ok' | 'error' | 'info';
  text: string;
  detail?: string;
  action?: { label: string; run: () => void };
  count?: number;
}

interface UiCtx {
  confirm(o: ConfirmOpts): Promise<boolean>;
  prompt(o: PromptOpts): Promise<string | null>;
  toast(kind: Toast['kind'], text: string, extra?: { detail?: string; action?: Toast['action']; ms?: number }): void;
  menu(e: { clientX: number; clientY: number }, items: MenuItem[]): void;
  openHistory(): void;
}

export type MenuItem =
  | { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; hint?: string }
  | { separator: true }
  | { label: string; submenu: MenuItem[] };

interface HistoryItem {
  id: number;
  kind: Toast['kind'];
  text: string;
  detail?: string;
  at: number;
  count: number;
}

const Ctx = createContext<UiCtx | null>(null);
export const useUi = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('UiProvider ausente');
  return c;
};

export function UiProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const nextId = useRef(1);

  const confirm = useCallback((opts: ConfirmOpts) => new Promise<boolean>((resolve) => setDialog({ kind: 'confirm', opts, resolve })), []);
  const prompt = useCallback((opts: PromptOpts) => new Promise<string | null>((resolve) => setDialog({ kind: 'prompt', opts, resolve })), []);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const toast = useCallback<UiCtx['toast']>((kind, text, extra) => {
    const ms = extra?.ms ?? (kind === 'error' ? 9000 : 4500);
    const now = Date.now();
    // Historial: los avisos se pueden consultar después (sobre todo los errores con sus detalles).
    setHistory((h) => {
      const same = h[0] && h[0].kind === kind && h[0].text === text && now - h[0].at < 60_000;
      if (same) return [{ ...h[0], count: h[0].count + 1, at: now, detail: extra?.detail ?? h[0].detail }, ...h.slice(1)];
      return [{ id: now + Math.random(), kind, text, detail: extra?.detail, at: now, count: 1 }, ...h].slice(0, 50);
    });
    setToasts((list) => {
      // El mismo aviso no se repite: se agrupa con un contador (×2, ×3…) y se alarga su tiempo en pantalla.
      const dup = list.find((x) => x.kind === kind && x.text === text);
      const restart = (id: number) => {
        const old = timers.current.get(id);
        if (old) clearTimeout(old);
        timers.current.set(id, setTimeout(() => {
          timers.current.delete(id);
          setToasts((t) => t.filter((x) => x.id !== id));
        }, ms));
      };
      if (dup) {
        restart(dup.id);
        return list.map((x) => (x.id === dup.id ? { ...x, count: (x.count ?? 1) + 1, detail: extra?.detail ?? x.detail } : x));
      }
      const id = nextId.current++;
      restart(id);
      // Como mucho 3 a la vez: se descartan primero los informativos más antiguos (los errores quedan en el historial).
      const next = [...list, { id, kind, text, detail: extra?.detail, action: extra?.action, count: 1 }];
      while (next.length > 3) {
        const i = next.findIndex((x) => x.kind !== 'error');
        next.splice(i >= 0 ? i : 0, 1);
      }
      return next;
    });
  }, []);
  const openMenu = useCallback<UiCtx['menu']>((e, items) => setMenu({ x: e.clientX, y: e.clientY, items }), []);
  // Valor ESTABLE: antes era un objeto nuevo en cada render, lo que reejecutaba el arranque de la app con cada
  // aviso (y este volvía a mostrar el aviso de actualización: una avalancha de notificaciones).
  const value = useMemo(() => ({ confirm, prompt, toast, menu: openMenu, openHistory: () => setHistoryOpen(true) }), [confirm, prompt, toast, openMenu]);
  const errorsInHistory = history.filter((h) => h.kind === 'error').length;

  return (
    <Ctx.Provider value={value}>
      {children}
      {dialog?.kind === 'confirm' && (
        <ConfirmDialog
          {...dialog.opts}
          onDone={(v) => {
            dialog.resolve(v);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'prompt' && (
        <PromptDialog
          {...dialog.opts}
          onDone={(v) => {
            dialog.resolve(v);
            setDialog(null);
          }}
        />
      )}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <div className="toast-text">
              <strong>
                {t.text}
                {(t.count ?? 1) > 1 && <span className="toast-count"> ×{t.count}</span>}
              </strong>
              {t.detail && <span>{t.detail}</span>}
            </div>
            {t.action && (
              <button
                className="btn small"
                onClick={() => {
                  t.action!.run();
                  setToasts((x) => x.filter((y) => y.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            )}
            <button className="icon-btn" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
              <IconX size={14} />
            </button>
          </div>
        ))}
      </div>
      {history.length > 0 && (
        <button className={`history-btn ${errorsInHistory ? 'has-errors' : ''}`} onClick={() => setHistoryOpen((o) => !o)} title="Avisos recientes" aria-label="Avisos recientes">
          🔔{errorsInHistory > 0 && <span className="history-badge">{errorsInHistory}</span>}
        </button>
      )}
      {historyOpen && (
        <div className="history-panel" role="dialog" aria-label="Avisos recientes">
          <div className="hp-head">
            <strong>Avisos recientes</strong>
            <div className="row-btns">
              <button className="btn small ghost" onClick={() => { setHistory([]); setHistoryOpen(false); }}>Vaciar</button>
              <button className="icon-btn" onClick={() => setHistoryOpen(false)}><IconX size={14} /></button>
            </div>
          </div>
          <div className="hp-list">
            {history.map((h) => (
              <details key={h.id} className={`hp-item ${h.kind}`}>
                <summary>
                  <span className="hp-time">{new Date(h.at).toLocaleTimeString('es-PR', { hour: '2-digit', minute: '2-digit' })}</span>
                  {h.text}
                  {h.count > 1 && <span className="toast-count"> ×{h.count}</span>}
                </summary>
                {h.detail ? <p className="small muted">{h.detail}</p> : <p className="tiny muted">Sin más detalles.</p>}
              </details>
            ))}
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

function ConfirmDialog(p: ConfirmOpts & { onDone: (v: boolean) => void }) {
  return (
    <Modal
      title={p.title}
      onClose={() => p.onDone(false)}
      footer={
        <>
          <button className="btn ghost" onClick={() => p.onDone(false)}>
            Cancelar
          </button>
          <button className={`btn ${p.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => p.onDone(true)}>
            {p.confirmLabel ?? 'Aceptar'}
          </button>
        </>
      }
    >
      <div className="confirm-msg">{p.message}</div>
    </Modal>
  );
}

function PromptDialog(p: PromptOpts & { onDone: (v: string | null) => void }) {
  const [value, setValue] = useState(p.initial ?? '');
  const submit = () => value.trim() && p.onDone(value.trim());
  return (
    <Modal
      title={p.title}
      onClose={() => p.onDone(null)}
      footer={
        <>
          <button className="btn ghost" onClick={() => p.onDone(null)}>
            Cancelar
          </button>
          <button className="btn primary" disabled={!value.trim()} onClick={submit}>
            {p.confirmLabel ?? 'Guardar'}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{p.label}</span>
        <input
          autoFocus
          value={value}
          maxLength={120}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          onFocus={(e) => e.target.select()}
        />
      </label>
    </Modal>
  );
}

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ x: Math.min(x, window.innerWidth - r.width - 8), y: Math.min(y, window.innerHeight - r.height - 8) });
    }
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [x, y, onClose]);
  return (
    <div className="ctx-menu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it, i) => {
        if ('separator' in it) return <div key={i} className="ctx-sep" />;
        if ('submenu' in it) {
          return (
            <div key={i} className="ctx-item has-sub" onMouseEnter={() => setOpen(i)} onMouseLeave={() => setOpen(null)}>
              {it.label} <span className="ctx-arrow">›</span>
              {open === i && (
                <div className="ctx-menu sub">
                  {it.submenu.length === 0 && <div className="ctx-item disabled">(vacío)</div>}
                  {it.submenu.map((s, j) =>
                    'separator' in s ? (
                      <div key={j} className="ctx-sep" />
                    ) : 'onClick' in s ? (
                      <button key={j} className="ctx-item" onClick={() => { onClose(); s.onClick(); }}>
                        {s.label}
                      </button>
                    ) : null,
                  )}
                </div>
              )}
            </div>
          );
        }
        return (
          <button
            key={i}
            className={`ctx-item ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick();
            }}
          >
            <span>{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}
