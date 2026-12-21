//! Operaciones reales sobre el disco: mover, copiar, renombrar, crear carpetas y enviar a la
//! Papelera de reciclaje. Reglas:
//! - Nunca se sobrescribe nada en silencio (los renombrados usan «sin reemplazo» del sistema).
//! - Cada operación queda en un diario: si Krea se cierra a mitad de una copia entre discos,
//!   al volver a abrir se limpia lo incompleto y el original sigue intacto.
//! - Cada acción del usuario es un grupo que se puede deshacer mientras sea seguro.
//! - Tras cambiar el disco se actualiza la base de datos al momento; el aviso del Explorador
//!   que llega después es idempotente y no hace nada (sin bucles).

use crate::db;
use crate::error::{Error, Result};
use crate::index;
use crate::library::{ChangeSet, Library};
use crate::paths;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Move,
    Copy,
}

/// Qué hacer si ya existe un elemento con el mismo nombre en el destino.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OnConflict {
    /// No hacer nada con ese elemento y avisar (la interfaz pregunta antes).
    Ask,
    /// Guardar como «Nombre (2).ext».
    Rename,
    /// Dejar ese elemento sin mover/copiar.
    Skip,
    /// Enviar el existente a la Papelera y poner el nuevo en su lugar.
    Replace,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub src: String,
    pub dst: String,
    pub name: String,
    pub src_size: u64,
    pub dst_size: u64,
    pub src_modified: i64,
    pub dst_modified: i64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub path: String,
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpReport {
    pub group_id: i64,
    pub label: String,
    pub done: usize,
    pub skipped: usize,
    pub failed: Vec<Failure>,
    pub notes: Vec<String>,
    /// Rutas finales (para seleccionar en la interfaz lo recién movido o copiado).
    pub results: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub items_done: usize,
    pub items_total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpGroupInfo {
    pub id: i64,
    pub label: String,
    pub created_at: i64,
    pub undone: bool,
    pub items: i64,
}

// ------------------------------------------------------------------ diario

fn begin_group(c: &Connection, label: &str) -> Result<i64> {
    c.execute("INSERT INTO op_groups (label, created_at) VALUES (?, ?)", params![label, db::now_ms()])?;
    let id = c.last_insert_rowid();
    // Se conservan los últimos 200 grupos.
    c.execute("DELETE FROM op_groups WHERE id <= (SELECT id FROM op_groups ORDER BY id DESC LIMIT 1 OFFSET 200)", [])?;
    Ok(id)
}

fn log_op(c: &Connection, group: i64, kind: &str, src: &Path, dst: &Path, state: &str) -> Result<i64> {
    c.execute(
        "INSERT INTO ops (group_id, kind, src, dst, state, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        params![group, kind, src.display().to_string(), dst.display().to_string(), state, db::now_ms()],
    )?;
    Ok(c.last_insert_rowid())
}

fn set_state(c: &Connection, op: i64, state: &str, err: Option<&str>) -> Result<()> {
    c.execute("UPDATE ops SET state = ?, error = ? WHERE id = ?", params![state, err, op])?;
    Ok(())
}

fn set_tmp(c: &Connection, op: i64, tmp: &Path) -> Result<()> {
    c.execute("UPDATE ops SET tmp = ?, state = 'copying' WHERE id = ?", params![tmp.display().to_string(), op])?;
    Ok(())
}

// ------------------------------------------------------------- utilidades de disco

#[cfg(windows)]
fn wide(p: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let s = p.as_os_str();
    let long = s.len() > 240 && p.is_absolute() && !p.to_string_lossy().starts_with(r"\\");
    let mut v: Vec<u16> = if long { r"\\?\".encode_utf16().collect() } else { Vec::new() };
    v.extend(s.encode_wide());
    v.push(0);
    v
}

/// Renombra sin reemplazar nunca un destino existente.
#[cfg(windows)]
pub fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let (f, t) = (wide(from), wide(to));
    // flags = 0: sin MOVEFILE_REPLACE_EXISTING y sin copiar entre unidades.
    let ok = unsafe { MoveFileExW(f.as_ptr(), t.as_ptr(), 0) };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
pub fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    let same_entry = paths::abs_key(from) == paths::abs_key(to);
    if paths::exists_any(to) && !same_entry {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "el destino ya existe"));
    }
    std::fs::rename(from, to)
}

/// ¿La ruta está en una unidad sin Papelera (red)? En ese caso Krea no borra.
#[cfg(windows)]
fn on_network_drive(p: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let s = p.to_string_lossy();
    if s.starts_with(r"\\") && !s.starts_with(r"\\?\") {
        return true;
    }
    let root: String = s.chars().take(3).collect();
    let w: Vec<u16> = root.encode_utf16().chain(Some(0)).collect();
    // DRIVE_REMOTE = 4
    unsafe { GetDriveTypeW(w.as_ptr()) == 4 }
}

#[cfg(not(windows))]
fn on_network_drive(_: &Path) -> bool {
    false
}

fn tree_size(p: &Path) -> u64 {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => walkdir::WalkDir::new(p).into_iter().filter_map(|e| e.ok()).filter(|e| e.file_type().is_file()).filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum(),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

struct Copier<'a> {
    cancel: &'a AtomicBool,
    progress: &'a dyn Fn(Progress),
    p: Progress,
    buf: Vec<u8>,
}

impl Copier<'_> {
    fn copy_file(&mut self, from: &Path, to: &Path) -> Result<()> {
        let mut src = std::fs::File::open(from).map_err(|e| Error::io("Leer", from, e))?;
        let meta = src.metadata().map_err(|e| Error::io("Leer", from, e))?;
        let mut dst = std::fs::OpenOptions::new().write(true).create_new(true).open(to).map_err(|e| Error::io("Crear", to, e))?;
        let mut last = std::time::Instant::now();
        loop {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(Error::Cancelled);
            }
            let n = src.read(&mut self.buf).map_err(|e| Error::io("Leer", from, e))?;
            if n == 0 {
                break;
            }
            dst.write_all(&self.buf[..n]).map_err(|e| Error::io("Escribir", to, e))?;
            self.p.bytes_done += n as u64;
            if last.elapsed().as_millis() > 150 {
                (self.progress)(self.p);
                last = std::time::Instant::now();
            }
        }
        dst.sync_all().map_err(|e| Error::io("Guardar", to, e))?;
        if let Ok(t) = meta.modified() {
            let _ = dst.set_modified(t);
        }
        let written = dst.metadata().map(|m| m.len()).unwrap_or(0);
        if written != meta.len() {
            return Err(Error::Invalid(format!("La copia de «{}» quedó incompleta ({written} de {} bytes).", from.display(), meta.len())));
        }
        Ok(())
    }

    fn copy_tree(&mut self, from: &Path, to: &Path) -> Result<()> {
        let meta = std::fs::symlink_metadata(from).map_err(|e| Error::io("Leer", from, e))?;
        if meta.is_dir() {
            std::fs::create_dir(to).map_err(|e| Error::io("Crear la carpeta", to, e))?;
            let entries = std::fs::read_dir(from).map_err(|e| Error::io("Leer la carpeta", from, e))?;
            for e in entries {
                let e = e.map_err(|e| Error::io("Leer la carpeta", from, e))?;
                self.copy_tree(&e.path(), &to.join(e.file_name()))?;
            }
            Ok(())
        } else if meta.is_file() {
            self.copy_file(from, to)
        } else {
            Ok(()) // enlaces simbólicos y especiales: se omiten
        }
    }
}

fn remove_any(p: &Path) -> std::io::Result<()> {
    let m = std::fs::symlink_metadata(p)?;
    if m.is_dir() {
        std::fs::remove_dir_all(p)
    } else {
        std::fs::remove_file(p)
    }
}

fn file_info(p: &Path) -> (u64, i64, bool) {
    match std::fs::metadata(p) {
        Ok(m) => (
            if m.is_dir() { tree_size(p) } else { m.len() },
            m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0),
            m.is_dir(),
        ),
        Err(_) => (0, 0, false),
    }
}

// ---------------------------------------------------------------- operaciones

impl Library {
    /// Aplica a la base de datos un cambio hecho por Krea en el disco.
    fn after_fs(&self, f: impl FnOnce(&Library, &Connection, &mut ChangeSet) -> Result<()>) {
        let mut cs = ChangeSet::default();
        let r = (|| -> Result<()> {
            let mut c = self.w.lock();
            let tx = c.transaction()?;
            f(self, &tx, &mut cs)?;
            tx.commit()?;
            Ok(())
        })();
        if let Err(e) = r {
            log::error!("no se pudo actualizar la biblioteca tras una operación: {e}");
        }
        self.emit(cs);
    }

    /// Elementos que chocarían con algo existente en `dest_dir`.
    pub fn plan_transfer(&self, sources: &[PathBuf], dest_dir: &Path) -> Result<Vec<Conflict>> {
        let mut out = Vec::new();
        for src in sources {
            let Some(name) = src.file_name() else { continue };
            let dst = dest_dir.join(name);
            if paths::abs_key(src) == paths::abs_key(&dst) {
                continue;
            }
            if paths::exists_any(&dst) {
                let (ss, sm, sd) = file_info(src);
                let (ds, dm, _) = file_info(&dst);
                out.push(Conflict {
                    src: src.display().to_string(),
                    dst: dst.display().to_string(),
                    name: name.to_string_lossy().into_owned(),
                    src_size: ss,
                    dst_size: ds,
                    src_modified: sm,
                    dst_modified: dm,
                    is_dir: sd,
                });
            }
        }
        Ok(out)
    }

    /// Mueve o copia archivos y carpetas a `dest_dir`.
    pub fn transfer(
        &self,
        sources: &[PathBuf],
        dest_dir: &Path,
        mode: Mode,
        on_conflict: OnConflict,
        progress: &dyn Fn(Progress),
        cancel: &AtomicBool,
    ) -> Result<OpReport> {
        let meta = std::fs::metadata(dest_dir).map_err(|e| Error::io("Abrir el destino", dest_dir, e))?;
        if !meta.is_dir() {
            return Err(Error::Invalid("El destino no es una carpeta.".into()));
        }
        let dest_key = paths::abs_key(dest_dir);
        let label = match (mode, sources.len()) {
            (Mode::Move, 1) => format!("Mover «{}»", sources[0].file_name().unwrap_or_default().to_string_lossy()),
            (Mode::Move, n) => format!("Mover {n} elementos"),
            (Mode::Copy, 1) => format!("Copiar «{}»", sources[0].file_name().unwrap_or_default().to_string_lossy()),
            (Mode::Copy, n) => format!("Copiar {n} elementos"),
        };
        let group = begin_group(&self.w.lock(), &label)?;
        let mut rep = OpReport { group_id: group, label, ..Default::default() };
        let bytes_total: u64 = if mode == Mode::Copy || sources.iter().any(|s| self.locate(s).map(|(r, _)| r.id) != self.locate(dest_dir).map(|(r, _)| r.id)) {
            sources.iter().map(|s| tree_size(s)).sum()
        } else {
            0
        };
        let mut copier = Copier {
            cancel,
            progress,
            p: Progress { items_done: 0, items_total: sources.len(), bytes_done: 0, bytes_total },
            buf: vec![0u8; 4 * 1024 * 1024],
        };
        progress(copier.p);

        for src in sources {
            if cancel.load(Ordering::Relaxed) {
                rep.notes.push("Se canceló: lo que ya estaba hecho se conserva.".into());
                break;
            }
            let res = self.transfer_one(group, src, dest_dir, &dest_key, mode, on_conflict, &mut copier);
            match res {
                Ok(Some(dst)) => {
                    rep.done += 1;
                    rep.results.push(dst.display().to_string());
                }
                Ok(None) => rep.skipped += 1,
                Err(Error::Cancelled) => {
                    rep.notes.push("Se canceló: lo que ya estaba hecho se conserva.".into());
                    break;
                }
                Err(e) => rep.failed.push(Failure { path: src.display().to_string(), code: e.code(), message: e.to_string() }),
            }
            copier.p.items_done += 1;
            progress(copier.p);
        }
        Ok(rep)
    }

    #[allow(clippy::too_many_arguments)]
    fn transfer_one(&self, group: i64, src: &Path, dest_dir: &Path, dest_key: &str, mode: Mode, on_conflict: OnConflict, copier: &mut Copier) -> Result<Option<PathBuf>> {
        let Some(name) = src.file_name() else { return Err(Error::Invalid("Ruta no válida.".into())) };
        let src_meta = std::fs::symlink_metadata(src).map_err(|e| Error::io("Abrir", src, e))?;
        let src_key = paths::abs_key(src);
        if src_meta.is_dir() && paths::is_under(dest_key, &src_key) {
            return Err(Error::Invalid(format!("No se puede poner «{}» dentro de sí misma.", name.to_string_lossy())));
        }
        let mut dst = dest_dir.join(name);
        if paths::abs_key(&dst) == src_key {
            return Ok(None); // ya está ahí
        }
        if paths::exists_any(&dst) {
            match on_conflict {
                OnConflict::Ask => return Err(Error::Exists(dst)),
                OnConflict::Skip => return Ok(None),
                OnConflict::Rename => dst = paths::free_name(dest_dir, &name.to_string_lossy()),
                OnConflict::Replace => {
                    if on_network_drive(&dst) {
                        return Err(Error::Invalid(format!("«{}» está en una unidad de red sin Papelera; Krea no lo reemplaza.", dst.display())));
                    }
                    let op = log_op(&self.w.lock(), group, "trash", &dst, Path::new(""), "pending")?;
                    trash::delete(&dst).map_err(|e| Error::Invalid(format!("No se pudo enviar «{}» a la Papelera: {e}", dst.display())))?;
                    set_state(&self.w.lock(), op, "done", None)?;
                    let gone = dst.clone();
                    self.after_fs(|lib, c, cs| index::path_gone(lib, c, &gone, cs));
                }
            }
        }

        let kind = if mode == Mode::Move { "move" } else { "copy" };
        let op = log_op(&self.w.lock(), group, kind, src, &dst, "pending")?;

        if mode == Mode::Move {
            match rename_noreplace(src, &dst) {
                Ok(()) => {
                    set_state(&self.w.lock(), op, "done", None)?;
                    let (s, d) = (src.to_path_buf(), dst.clone());
                    self.after_fs(|lib, c, cs| index::path_renamed(lib, c, &s, &d, cs));
                    copier.p.bytes_done += tree_size(&dst).min(copier.p.bytes_total.saturating_sub(copier.p.bytes_done));
                    return Ok(Some(dst));
                }
                Err(e) if Error::is_cross_device(&e) => {} // se copia y luego se borra el original
                Err(e) => {
                    let err = Error::io("Mover", src, e);
                    set_state(&self.w.lock(), op, "failed", Some(&err.to_string()))?;
                    return Err(err);
                }
            }
        }

        // Copia segura: a un nombre temporal oculto y, cuando está completa, al nombre final.
        let tmp = dest_dir.join(format!(".{}.krea-partial-{op}", name.to_string_lossy()));
        set_tmp(&self.w.lock(), op, &tmp)?;
        if let Err(e) = copier.copy_tree(src, &tmp) {
            let _ = remove_any(&tmp);
            set_state(&self.w.lock(), op, if matches!(e, Error::Cancelled) { "undone" } else { "failed" }, Some(&e.to_string()))?;
            return Err(e);
        }
        if let Err(e) = rename_noreplace(&tmp, &dst) {
            // Alguien creó el destino mientras copiábamos: se usa un nombre libre.
            if paths::exists_any(&dst) {
                dst = paths::free_name(dest_dir, &name.to_string_lossy());
                if let Err(e2) = rename_noreplace(&tmp, &dst) {
                    let _ = remove_any(&tmp);
                    let err = Error::io("Guardar", &dst, e2);
                    set_state(&self.w.lock(), op, "failed", Some(&err.to_string()))?;
                    return Err(err);
                }
            } else {
                let _ = remove_any(&tmp);
                let err = Error::io("Guardar", &dst, e);
                set_state(&self.w.lock(), op, "failed", Some(&err.to_string()))?;
                return Err(err);
            }
        }
        self.w.lock().execute("UPDATE ops SET dst = ?, state = 'copied' WHERE id = ?", params![dst.display().to_string(), op])?;

        if mode == Mode::Copy {
            set_state(&self.w.lock(), op, "done", None)?;
            let d = dst.clone();
            self.after_fs(|lib, c, cs| index::path_touched(lib, c, &d, cs));
            return Ok(Some(dst));
        }

        // Movimiento entre unidades: la copia está completa y verificada; se pasa la ficha
        // (etiquetas, favoritos…) al destino y se borra el original.
        let (s, d) = (src.to_path_buf(), dst.clone());
        self.after_fs(|lib, c, cs| index::path_renamed(lib, c, &s, &d, cs));
        match remove_any(src) {
            Ok(()) => set_state(&self.w.lock(), op, "done", None)?,
            Err(e) => {
                let err = Error::io("Borrar el original", src, e);
                set_state(&self.w.lock(), op, "done", Some(&err.to_string()))?;
                self.notify("warn", format!("Se copió «{}», pero el original sigue en su sitio: {err}", name.to_string_lossy()));
            }
        }
        Ok(Some(dst))
    }

    /// Renombra un archivo o una carpeta.
    pub fn rename_path(&self, path: &Path, new_name: &str) -> Result<PathBuf> {
        paths::validate_name(new_name).map_err(Error::Invalid)?;
        let parent = path.parent().ok_or_else(|| Error::Invalid("Ruta no válida.".into()))?;
        let dst = parent.join(new_name);
        if path.file_name().map(|n| n.to_string_lossy() == new_name).unwrap_or(false) {
            return Ok(dst);
        }
        let case_only = paths::abs_key(path) == paths::abs_key(&dst);
        if !case_only && paths::exists_any(&dst) {
            return Err(Error::Exists(dst));
        }
        let group = begin_group(&self.w.lock(), &format!("Renombrar «{}»", path.file_name().unwrap_or_default().to_string_lossy()))?;
        let op = log_op(&self.w.lock(), group, "rename", path, &dst, "pending")?;
        if let Err(e) = rename_noreplace(path, &dst) {
            let err = Error::io("Renombrar", path, e);
            set_state(&self.w.lock(), op, "failed", Some(&err.to_string()))?;
            return Err(err);
        }
        set_state(&self.w.lock(), op, "done", None)?;
        let (s, d) = (path.to_path_buf(), dst.clone());
        self.after_fs(|lib, c, cs| index::path_renamed(lib, c, &s, &d, cs));
        Ok(dst)
    }

    /// Crea una carpeta nueva dentro de `parent`.
    pub fn create_folder(&self, parent: &Path, name: &str) -> Result<PathBuf> {
        paths::validate_name(name).map_err(Error::Invalid)?;
        let dir = parent.join(name);
        if paths::exists_any(&dir) {
            return Err(Error::Exists(dir));
        }
        let group = begin_group(&self.w.lock(), &format!("Crear la carpeta «{name}»"))?;
        let op = log_op(&self.w.lock(), group, "mkdir", &dir, Path::new(""), "pending")?;
        std::fs::create_dir(&dir).map_err(|e| Error::io("Crear la carpeta", &dir, e))?;
        set_state(&self.w.lock(), op, "done", None)?;
        let d = dir.clone();
        self.after_fs(|lib, c, cs| index::path_touched(lib, c, &d, cs));
        Ok(dir)
    }

    /// Envía archivos o carpetas a la Papelera de reciclaje (se pueden recuperar).
    pub fn trash_paths(&self, items: &[PathBuf]) -> Result<OpReport> {
        let label = if items.len() == 1 {
            format!("Eliminar «{}»", items[0].file_name().unwrap_or_default().to_string_lossy())
        } else {
            format!("Eliminar {} elementos", items.len())
        };
        let group = begin_group(&self.w.lock(), &label)?;
        let mut rep = OpReport { group_id: group, label, ..Default::default() };
        for p in items {
            if let Some((_, rel)) = self.locate(p) {
                if rel.is_empty() {
                    rep.failed.push(Failure {
                        path: p.display().to_string(),
                        code: "invalid",
                        message: "Krea no elimina una carpeta raíz. Si ya no la quieres en Krea, quítala desde Ajustes.".into(),
                    });
                    continue;
                }
            }
            if on_network_drive(p) {
                rep.failed.push(Failure {
                    path: p.display().to_string(),
                    code: "invalid",
                    message: "Está en una unidad de red sin Papelera; Krea no borra definitivamente.".into(),
                });
                continue;
            }
            let op = log_op(&self.w.lock(), group, "trash", p, Path::new(""), "pending")?;
            match trash::delete(p) {
                Ok(()) => {
                    set_state(&self.w.lock(), op, "done", None)?;
                    rep.done += 1;
                    let g = p.clone();
                    self.after_fs(|lib, c, cs| index::path_gone(lib, c, &g, cs));
                }
                Err(e) => {
                    let msg = format!("No se pudo enviar a la Papelera: {e}");
                    set_state(&self.w.lock(), op, "failed", Some(&msg))?;
                    rep.failed.push(Failure { path: p.display().to_string(), code: "io", message: msg });
                }
            }
        }
        Ok(rep)
    }

    /// Historial de operaciones (más recientes primero).
    pub fn op_history(&self, limit: i64) -> Result<Vec<OpGroupInfo>> {
        let c = self.r.lock();
        let mut st = c.prepare(
            "SELECT g.id, g.label, g.created_at, g.undone, (SELECT count(*) FROM ops o WHERE o.group_id = g.id AND o.state = 'done')
             FROM op_groups g ORDER BY g.id DESC LIMIT ?",
        )?;
        let rows = st.query_map([limit], |r| Ok(OpGroupInfo { id: r.get(0)?, label: r.get(1)?, created_at: r.get(2)?, undone: r.get::<_, i64>(3)? != 0, items: r.get(4)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Deshace la última operación que se pueda deshacer (o el grupo indicado).
    pub fn undo(&self, group: Option<i64>) -> Result<OpReport> {
        let gid: Option<(i64, String)> = {
            let c = self.w.lock();
            match group {
                Some(g) => c.query_row("SELECT id, label FROM op_groups WHERE id = ? AND undone = 0", [g], |r| Ok((r.get(0)?, r.get(1)?))).optional()?,
                None => c
                    .query_row(
                        "SELECT g.id, g.label FROM op_groups g WHERE g.undone = 0 AND EXISTS (SELECT 1 FROM ops o WHERE o.group_id = g.id AND o.state = 'done')
                         ORDER BY g.id DESC LIMIT 1",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?,
            }
        };
        let Some((gid, label)) = gid else { return Err(Error::Invalid("No hay nada que deshacer.".into())) };
        let ops: Vec<(i64, String, String, String, i64)> = {
            let c = self.w.lock();
            let mut st = c.prepare("SELECT id, kind, src, dst, created_at FROM ops WHERE group_id = ? AND state = 'done' ORDER BY id DESC")?;
            let rows = st.query_map([gid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let mut rep = OpReport { group_id: gid, label: format!("Deshacer: {label}"), ..Default::default() };
        let mut trashed: Vec<(i64, PathBuf, i64)> = Vec::new();
        for (op, kind, src, dst, created) in ops {
            let (src, dst) = (PathBuf::from(src), PathBuf::from(dst));
            let r: Result<()> = match kind.as_str() {
                "move" | "rename" => {
                    if paths::exists_any(&src) && paths::abs_key(&src) != paths::abs_key(&dst) {
                        Err(Error::Exists(src.clone()))
                    } else if !paths::exists_any(&dst) {
                        Err(Error::NotFound(dst.clone()))
                    } else {
                        match rename_noreplace(&dst, &src) {
                            Ok(()) => {
                                let (a, b) = (dst.clone(), src.clone());
                                self.after_fs(|lib, c, cs| index::path_renamed(lib, c, &a, &b, cs));
                                Ok(())
                            }
                            Err(e) if Error::is_cross_device(&e) => {
                                // Se deshizo un movimiento entre unidades: se vuelve a mover igual.
                                let parent = src.parent().unwrap_or(Path::new("")).to_path_buf();
                                let nope = AtomicBool::new(false);
                                self.transfer(&[dst.clone()], &parent, Mode::Move, OnConflict::Ask, &|_| {}, &nope).and_then(|r| {
                                    if r.failed.is_empty() {
                                        Ok(())
                                    } else {
                                        Err(Error::Invalid(r.failed[0].message.clone()))
                                    }
                                })
                            }
                            Err(e) => Err(Error::io("Deshacer", &dst, e)),
                        }
                    }
                }
                "copy" => {
                    if paths::exists_any(&dst) {
                        trash::delete(&dst).map_err(|e| Error::Invalid(format!("No se pudo enviar la copia a la Papelera: {e}"))).map(|_| {
                            let g = dst.clone();
                            self.after_fs(|lib, c, cs| index::path_gone(lib, c, &g, cs));
                        })
                    } else {
                        Ok(())
                    }
                }
                "mkdir" => match std::fs::remove_dir(&src) {
                    Ok(()) => {
                        let g = src.clone();
                        self.after_fs(|lib, c, cs| index::path_gone(lib, c, &g, cs));
                        Ok(())
                    }
                    Err(_) if !paths::exists_any(&src) => Ok(()),
                    Err(_) => Err(Error::Invalid(format!("La carpeta «{}» ya no está vacía; no se borra.", src.display()))),
                },
                "trash" => {
                    trashed.push((op, src.clone(), created));
                    continue;
                }
                _ => Ok(()),
            };
            match r {
                Ok(()) => {
                    set_state(&self.w.lock(), op, "undone", None)?;
                    rep.done += 1;
                }
                Err(e) => rep.failed.push(Failure { path: src.display().to_string(), code: e.code(), message: e.to_string() }),
            }
        }
        if !trashed.is_empty() {
            self.restore_from_trash(&trashed, &mut rep)?;
        }
        if rep.failed.is_empty() {
            self.w.lock().execute("UPDATE op_groups SET undone = 1 WHERE id = ?", [gid])?;
        }
        Ok(rep)
    }

    #[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
    fn restore_from_trash(&self, items: &[(i64, PathBuf, i64)], rep: &mut OpReport) -> Result<()> {
        let list = trash::os_limited::list().map_err(|e| Error::Invalid(format!("No se pudo leer la Papelera: {e}")))?;
        // Misma ubicación aunque una ruta use nombres cortos 8.3 (RUNNER~1) y la otra largos.
        let place = |p: &Path| -> String {
            let parent = p.parent().map(|d| std::fs::canonicalize(d).unwrap_or_else(|_| d.to_path_buf())).unwrap_or_default();
            let parent = crate::library::clean_path(&parent);
            paths::abs_key(&parent.join(p.file_name().unwrap_or_default()))
        };
        for (op, path, created) in items {
            let key = place(path);
            // El elemento más reciente con esa ruta original, borrado después de la operación.
            let found = list
                .iter()
                .filter(|t| place(&t.original_path()) == key && t.time_deleted * 1000 >= created - 5_000)
                .max_by_key(|t| t.time_deleted)
                .cloned();
            match found {
                Some(item) => match trash::os_limited::restore_all([item]) {
                    Ok(()) => {
                        set_state(&self.w.lock(), *op, "undone", None)?;
                        rep.done += 1;
                        let p = path.clone();
                        self.after_fs(|lib, c, cs| index::path_touched(lib, c, &p, cs));
                    }
                    Err(e) => rep.failed.push(Failure { path: path.display().to_string(), code: "io", message: format!("No se pudo restaurar: {e}") }),
                },
                None => rep.failed.push(Failure {
                    path: path.display().to_string(),
                    code: "not_found",
                    message: "Ya no está en la Papelera (¿se vació?).".into(),
                }),
            }
        }
        Ok(())
    }

    #[cfg(not(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))))]
    fn restore_from_trash(&self, items: &[(i64, PathBuf, i64)], rep: &mut OpReport) -> Result<()> {
        for (_, p, _) in items {
            rep.failed.push(Failure { path: p.display().to_string(), code: "invalid", message: "Recupéralo desde la Papelera del sistema.".into() });
        }
        Ok(())
    }

    /// Al abrir Krea: termina o limpia operaciones que quedaron a medias por un cierre o un corte.
    pub fn recover_interrupted(&self) -> Result<Vec<String>> {
        let pending: Vec<(i64, String, String, String, String, String)> = {
            let c = self.w.lock();
            let mut st = c.prepare("SELECT id, kind, src, dst, tmp, state FROM ops WHERE state IN ('pending', 'copying', 'copied')")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let mut notes = Vec::new();
        for (id, kind, src, dst, tmp, state) in pending {
            let (src, dst) = (PathBuf::from(&src), PathBuf::from(&dst));
            if !tmp.is_empty() && paths::exists_any(Path::new(&tmp)) {
                let _ = remove_any(Path::new(&tmp));
                notes.push(format!("Se limpió una copia incompleta de «{}». El original no se tocó.", src.display()));
            }
            let final_state = match (kind.as_str(), state.as_str()) {
                ("move", "copied") if paths::exists_any(&src) && paths::exists_any(&dst) => {
                    // La copia terminó y se verificó, pero el original no llegó a borrarse:
                    // se conservan ambos para no perder nada.
                    notes.push(format!("«{}» quedó copiado en «{}» y el original se conservó.", src.display(), dst.display()));
                    "done"
                }
                (_, "copied") => "done",
                _ => "failed",
            };
            set_state(&self.w.lock(), id, final_state, Some("interrumpida"))?;
        }
        Ok(notes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rename_never_replaces() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.txt");
        let b = d.path().join("b.txt");
        std::fs::write(&a, b"A").unwrap();
        std::fs::write(&b, b"B").unwrap();
        assert!(rename_noreplace(&a, &b).is_err());
        assert_eq!(std::fs::read(&b).unwrap(), b"B");
        assert_eq!(std::fs::read(&a).unwrap(), b"A");
    }
}
