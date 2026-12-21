//! Sincronización en vivo con el Explorador de Windows (ReadDirectoryChangesW a través de `notify`).
//! Los eventos se agrupan (debounce) y se aplican de forma incremental: solo se toca lo que cambió.
//! Si Windows avisa de que perdió eventos (desbordamiento), se reescanea solo esa raíz.

use crate::index;
use crate::library::{ChangeSet, Library};
use crate::scan;
use crossbeam_channel::{Receiver, Sender};
use notify::event::{ModifyKind, RenameMode};
use notify::{EventKind, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, DebouncedEvent, Debouncer, RecommendedCache};
use parking_lot::Mutex;
use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

type Deb = Debouncer<notify::RecommendedWatcher, RecommendedCache>;

/// Motor de sincronización: un vigilante por raíz y un hilo que aplica los cambios.
pub struct SyncEngine {
    lib: Arc<Library>,
    debouncer: Mutex<Option<Deb>>,
    watched: Mutex<HashMap<i64, PathBuf>>,
    enabled: Mutex<bool>,
    tx: Sender<Msg>,
}

enum Msg {
    Events(Vec<DebouncedEvent>),
    Errors(Vec<String>),
    Rescan(i64),
    Stop,
}

impl SyncEngine {
    pub fn start(lib: Arc<Library>) -> Arc<SyncEngine> {
        let (tx, rx) = crossbeam_channel::unbounded::<Msg>();
        let engine = Arc::new(SyncEngine { lib: lib.clone(), debouncer: Mutex::new(None), watched: Mutex::new(HashMap::new()), enabled: Mutex::new(true), tx });
        let worker_lib = lib.clone();
        std::thread::Builder::new().name("krea-sync".into()).spawn(move || run(worker_lib, rx)).expect("hilo de sincronización");
        engine
    }

    fn ensure_debouncer(&self) -> notify::Result<()> {
        let mut d = self.debouncer.lock();
        if d.is_some() {
            return Ok(());
        }
        let tx = self.tx.clone();
        let deb = new_debouncer(Duration::from_millis(700), None, move |res: DebounceEventResult| {
            let _ = match res {
                Ok(events) => tx.send(Msg::Events(events)),
                Err(errs) => tx.send(Msg::Errors(errs.into_iter().map(|e| e.to_string()).collect())),
            };
        })?;
        *d = Some(deb);
        Ok(())
    }

    /// Ajusta los vigilantes a las raíces actuales (añadidas, quitadas o reconectadas).
    pub fn refresh(&self) {
        if !*self.enabled.lock() {
            return;
        }
        if let Err(e) = self.ensure_debouncer() {
            self.lib.notify("error", format!("No se pudo iniciar la vigilancia de carpetas: {e}"));
            return;
        }
        let wanted: Vec<_> = self.lib.roots().into_iter().filter(|r| r.path.is_dir() && self.lib.root_watch(r.id)).collect();
        let mut watched = self.watched.lock();
        let mut d = self.debouncer.lock();
        let Some(deb) = d.as_mut() else { return };
        let stale: Vec<i64> = watched.keys().copied().filter(|id| !wanted.iter().any(|r| r.id == *id)).collect();
        for id in stale {
            if let Some(p) = watched.remove(&id) {
                let _ = deb.unwatch(&p);
            }
        }
        for r in wanted {
            if watched.contains_key(&r.id) {
                continue;
            }
            match deb.watch(&r.path, RecursiveMode::Recursive) {
                Ok(()) => {
                    watched.insert(r.id, r.path.clone());
                }
                Err(e) => self.lib.notify("warn", format!("No se puede vigilar «{}»: {e}", r.path.display())),
            }
        }
    }

    pub fn is_watching(&self, root_id: i64) -> bool {
        self.watched.lock().contains_key(&root_id)
    }

    /// Activa o desactiva toda la vigilancia (Ajustes > Sincronización).
    pub fn set_enabled(&self, on: bool) {
        *self.enabled.lock() = on;
        if on {
            self.refresh();
        } else {
            let mut d = self.debouncer.lock();
            if let Some(deb) = d.take() {
                deb.stop();
            }
            self.watched.lock().clear();
        }
    }

    pub fn request_rescan(&self, root_id: i64) {
        let _ = self.tx.send(Msg::Rescan(root_id));
    }

    pub fn stop(&self) {
        if let Some(deb) = self.debouncer.lock().take() {
            deb.stop();
        }
        let _ = self.tx.send(Msg::Stop);
    }
}

impl Library {
    pub fn root_watch(&self, id: i64) -> bool {
        self.r.lock().query_row("SELECT watch FROM roots WHERE id = ?", [id], |r| r.get::<_, i64>(0)).map(|v| v != 0).unwrap_or(false)
    }
}

fn run(lib: Arc<Library>, rx: Receiver<Msg>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Stop => break,
            Msg::Events(mut events) => {
                // Juntar lo que haya llegado mientras tanto en un solo lote.
                while let Ok(Msg::Events(more)) = rx.try_recv() {
                    events.extend(more);
                }
                let rescans = apply_events(&lib, &events);
                for id in rescans {
                    rescan(&lib, id);
                }
            }
            Msg::Errors(errs) => {
                log::warn!("errores del vigilante: {errs:?}");
                // Si una raíz se desconectó, lo verá la próxima revisión periódica.
            }
            Msg::Rescan(id) => rescan(&lib, id),
        }
    }
}

fn rescan(lib: &Library, id: i64) {
    if let Ok(root) = lib.root(id) {
        if let Err(e) = scan::scan_root(lib, &root, &|_, _| {}) {
            lib.notify("error", format!("No se pudo revisar «{}»: {e}", root.path.display()));
        }
    }
}

/// Aplica un lote de eventos del sistema de archivos. Devuelve las raíces que hay que reescanear.
pub fn apply_events(lib: &Library, events: &[DebouncedEvent]) -> BTreeSet<i64> {
    let mut rescans = BTreeSet::new();
    let mut renames: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut removed: Vec<PathBuf> = Vec::new();
    let mut touched: Vec<PathBuf> = Vec::new();
    for ev in events {
        if ev.need_rescan() {
            for p in &ev.paths {
                if let Some((r, _)) = lib.locate(p) {
                    rescans.insert(r.id);
                }
            }
            if ev.paths.is_empty() {
                rescans.extend(lib.roots().iter().map(|r| r.id));
            }
            continue;
        }
        match ev.kind {
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if ev.paths.len() == 2 => renames.push((ev.paths[0].clone(), ev.paths[1].clone())),
            EventKind::Modify(ModifyKind::Name(RenameMode::From)) | EventKind::Remove(_) => removed.extend(ev.paths.iter().cloned()),
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Any => touched.extend(ev.paths.iter().cloned()),
            EventKind::Access(_) | EventKind::Other => {}
        }
    }
    if renames.is_empty() && removed.is_empty() && touched.is_empty() {
        return rescans;
    }
    let mut cs = ChangeSet::default();
    let result = (|| -> crate::Result<()> {
        let mut c = lib.w.lock();
        let tx = c.transaction()?;
        for (from, to) in &renames {
            index::path_renamed(lib, &tx, from, to, &mut cs)?;
        }
        for p in &removed {
            if crate::paths::exists_any(p) {
                touched.push(p.clone());
            } else {
                index::path_gone(lib, &tx, p, &mut cs)?;
            }
        }
        touched.sort();
        touched.dedup();
        for p in &touched {
            index::path_touched(lib, &tx, p, &mut cs)?;
        }
        tx.commit()?;
        Ok(())
    })();
    if let Err(e) = result {
        log::error!("error aplicando cambios del disco: {e}");
        // Ante cualquier duda, se reescanea la raíz afectada: es seguro e idempotente.
        for p in renames.iter().flat_map(|(a, b)| [a, b]).chain(removed.iter()).chain(touched.iter()) {
            if let Some((r, _)) = lib.locate(p) {
                rescans.insert(r.id);
            }
        }
    }
    lib.emit(cs);
    rescans
}
