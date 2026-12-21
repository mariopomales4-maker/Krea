//! Escaneo completo de una carpeta raíz. Solo se hace al abrir Krea, al añadir una carpeta o si
//! Windows avisa de que perdió eventos. Compara fecha y tamaño (no abre los archivos), así que
//! una biblioteca sin cambios se revisa en muy poco tiempo.

use crate::error::{Error, Result};
use crate::index::{self, FileStat};
use crate::library::{ChangeSet, Library, RootRef};
use crate::paths;
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub root_id: i64,
    pub available: bool,
    pub files: usize,
    pub folders: usize,
    pub added: usize,
    pub updated: usize,
    pub moved: usize,
    pub gone: usize,
    pub errors: Vec<String>,
    pub millis: u128,
}

/// Cada cuántos archivos se confirma la transacción (para no bloquear la interfaz mucho rato).
const BATCH: usize = 4000;

pub fn scan_root(lib: &Library, root: &RootRef, progress: &dyn Fn(usize, usize)) -> Result<ScanReport> {
    let t0 = Instant::now();
    let mut rep = ScanReport { root_id: root.id, ..Default::default() };
    if !root.path.is_dir() {
        // Disco desconectado o carpeta movida: no se toca nada de la biblioteca.
        return Ok(rep);
    }
    rep.available = true;
    let walked = index::walk(&root.path, "");
    rep.errors = walked.errors.into_iter().take(50).collect();
    rep.files = walked.files.len();
    rep.folders = walked.dirs.len();
    let total = walked.files.len();

    let mut cs = ChangeSet::default();
    // 1) Carpetas
    {
        let mut c = lib.w.lock();
        let tx = c.transaction()?;
        let known: HashMap<String, (i64, bool)> = tx
            .prepare("SELECT rel_key, id, present FROM folders WHERE root_id = ?")?
            .query_map([root.id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get::<_, i64>(2)? != 0))))?
            .collect::<std::result::Result<_, _>>()?;
        let mut seen = HashSet::with_capacity(walked.dirs.len());
        let mut dirs = walked.dirs.clone();
        dirs.sort_by_key(|d| d.matches('/').count() + usize::from(!d.is_empty()));
        for d in &dirs {
            let k = paths::key(d);
            match known.get(&k) {
                Some((_, true)) => {}
                _ => {
                    index::ensure_folder(&tx, root, d, &mut cs)?;
                }
            }
            seen.insert(k);
        }
        for (k, (_, present)) in &known {
            if *present && !seen.contains(k) {
                index::mark_gone_subtree(&tx, root.id, k, &mut cs)?;
            }
        }
        tx.commit()?;
    }

    // 2) Archivos: primero lo que desapareció (para emparejar movimientos), después lo nuevo.
    let known: HashMap<String, (i64, i64, i64, bool)> = {
        let c = lib.w.lock();
        let mut st = c.prepare("SELECT rel_key, id, size, mtime_ms, missing FROM assets WHERE root_id = ?")?;
        let rows = st.query_map([root.id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0))))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let on_disk: HashSet<String> = walked.files.iter().map(|(r, _)| paths::key(r)).collect();
    {
        let mut c = lib.w.lock();
        let tx = c.transaction()?;
        for (k, (_, _, _, missing)) in &known {
            if !missing && !on_disk.contains(k) && index::mark_gone_file(&tx, root.id, k, &mut cs)? {
                rep.gone += 1;
            }
        }
        tx.commit()?;
    }

    let mut pending: Vec<&(String, FileStat)> = Vec::new();
    for f in &walked.files {
        match known.get(&paths::key(&f.0)) {
            Some((_, size, mtime, missing)) if !missing && *size == f.1.size && *mtime == f.1.mtime_ms => {}
            _ => pending.push(f),
        }
    }
    let mut done = total - pending.len();
    progress(done, total);
    for chunk in pending.chunks(BATCH) {
        let mut c = lib.w.lock();
        let tx = c.transaction()?;
        for (rel, st) in chunk {
            match index::upsert_file(lib, &tx, root, rel, *st, &mut cs)? {
                index::Upserted::Inserted(_) => rep.added += 1,
                index::Upserted::Updated(_) => rep.updated += 1,
                index::Upserted::Moved(_) => rep.moved += 1,
                index::Upserted::Unchanged(_) => {}
            }
        }
        tx.commit()?;
        drop(c);
        done += chunk.len();
        progress(done, total);
    }
    // Los movimientos emparejados ya no cuentan como desaparecidos.
    rep.gone = rep.gone.saturating_sub(rep.moved);
    // Mientras se escaneaba, la interfaz solo necesita saber que la raíz cambió.
    if rep.added + rep.updated + rep.moved + rep.gone > 0 {
        cs.tree.insert(root.id);
    }
    cs.assets.clear();
    lib.emit(cs);
    rep.millis = t0.elapsed().as_millis();
    Ok(rep)
}

/// Escanea todas las raíces.
pub fn scan_all(lib: &Library, progress: &dyn Fn(i64, usize, usize)) -> Vec<Result<ScanReport>> {
    lib.roots().iter().map(|r| scan_root(lib, r, &|d, t| progress(r.id, d, t))).collect()
}

/// Limpieza periódica: olvida desaparecidos sin datos del usuario pasado el margen.
pub fn purge(lib: &Library) -> Result<usize> {
    let c = lib.w.lock();
    index::purge_gone(&c, index::GONE_GRACE_MS)
}

/// Comprueba que una raíz se puede escanear (para mensajes claros en la interfaz).
pub fn check_root(root: &RootRef) -> Result<()> {
    if !root.path.is_dir() {
        return Err(Error::NotFound(root.path.clone()));
    }
    Ok(())
}

/// Número de recursos (no desaparecidos) de una raíz.
pub fn count_root(lib: &Library, root_id: i64) -> Result<i64> {
    Ok(lib.r.lock().query_row("SELECT count(*) FROM assets WHERE root_id = ? AND missing = 0", params![root_id], |r| r.get(0))?)
}
