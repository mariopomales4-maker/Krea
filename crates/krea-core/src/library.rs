//! `Library`: punto de entrada del núcleo. Guarda las carpetas raíz que el usuario eligió,
//! las conexiones a SQLite y el canal de cambios que la interfaz escucha.

use crate::classify::DEFAULT_FOLDERS;
use crate::db;
use crate::error::{Error, Result};
use crate::paths;
use crossbeam_channel::{Receiver, Sender};
use parking_lot::{Condvar, Mutex, RwLock};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Carpeta raíz administrada por Krea.
#[derive(Debug, Clone)]
pub struct RootRef {
    pub id: i64,
    pub path: PathBuf,
    pub key: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub available: bool,
    pub watch: bool,
    pub folder_id: Option<i64>,
    pub files: i64,
    /// Biblioteca creada por Krea (con sus carpetas de siempre): en la barra lateral se muestran sus
    /// carpetas directamente. Las carpetas del usuario, en cambio, aparecen tal cual con su nombre.
    pub created: bool,
}

/// Ajuste con las claves (una por línea) de las bibliotecas que creó Krea.
pub const CREATED_ROOTS_KEY: &str = "library.created";

/// Cambios agrupados que se envían a la interfaz para refrescar solo lo necesario.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// Cambió la lista de carpetas raíz.
    pub roots: bool,
    /// Raíces cuyo árbol de carpetas cambió.
    pub tree: Vec<i64>,
    /// Carpetas cuyo contenido cambió.
    pub folders: Vec<i64>,
    /// Recursos con metadatos o miniatura nuevos.
    pub assets: Vec<i64>,
    /// Avisos para mostrar al usuario.
    pub notices: Vec<Notice>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Notice {
    pub level: &'static str,
    pub text: String,
}

/// Acumulador de cambios dentro de una operación.
#[derive(Debug, Default)]
pub struct ChangeSet {
    pub roots: bool,
    pub tree: BTreeSet<i64>,
    pub folders: BTreeSet<i64>,
    pub assets: BTreeSet<i64>,
    pub notices: Vec<Notice>,
    /// Hay recursos nuevos o cambiados que necesitan miniatura o metadatos.
    pub work: bool,
}

impl ChangeSet {
    pub fn is_empty(&self) -> bool {
        !self.roots && self.tree.is_empty() && self.folders.is_empty() && self.assets.is_empty() && self.notices.is_empty()
    }
    pub fn notice(&mut self, level: &'static str, text: impl Into<String>) {
        self.notices.push(Notice { level, text: text.into() });
    }
}

pub struct Library {
    pub(crate) w: Mutex<Connection>,
    pub(crate) r: Mutex<Connection>,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    roots: RwLock<Vec<RootRef>>,
    changes: Sender<Change>,
    /// Señal para el trabajador de miniaturas: hay trabajo nuevo.
    pub(crate) work: (Mutex<u64>, Condvar),
}

impl Library {
    /// Abre la biblioteca guardada en `data_dir` (base de datos) con la caché en `cache_dir`.
    pub fn open(data_dir: &Path, cache_dir: &Path) -> Result<(Library, Receiver<Change>)> {
        let db_path = data_dir.join("krea2.sqlite");
        let w = db::open(&db_path)?;
        let r = db::open_reader(&db_path)?;
        std::fs::create_dir_all(cache_dir).map_err(|e| Error::io("Crear la caché", cache_dir, e))?;
        let (tx, rx) = crossbeam_channel::unbounded();
        let lib = Library {
            w: Mutex::new(w),
            r: Mutex::new(r),
            data_dir: data_dir.to_path_buf(),
            cache_dir: cache_dir.to_path_buf(),
            roots: RwLock::new(Vec::new()),
            changes: tx,
            work: (Mutex::new(0), Condvar::new()),
        };
        lib.reload_roots()?;
        Ok((lib, rx))
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("krea2.sqlite")
    }

    pub(crate) fn emit(&self, cs: ChangeSet) {
        if cs.work {
            self.wake_worker();
        }
        if cs.is_empty() {
            return;
        }
        let _ = self.changes.send(Change {
            roots: cs.roots,
            tree: cs.tree.into_iter().collect(),
            folders: cs.folders.into_iter().collect(),
            assets: cs.assets.into_iter().collect(),
            notices: cs.notices,
        });
    }

    pub(crate) fn wake_worker(&self) {
        let (m, cv) = &self.work;
        *m.lock() += 1;
        cv.notify_all();
    }

    /// Envía un aviso suelto a la interfaz.
    pub fn notify(&self, level: &'static str, text: impl Into<String>) {
        let mut cs = ChangeSet::default();
        cs.notice(level, text);
        self.emit(cs);
    }

    // ----------------------------------------------------------------- raíces

    pub fn reload_roots(&self) -> Result<()> {
        let c = self.w.lock();
        let mut st = c.prepare("SELECT id, path, path_key, name FROM roots ORDER BY sort, id")?;
        let list = st
            .query_map([], |r| Ok(RootRef { id: r.get(0)?, path: PathBuf::from(r.get::<_, String>(1)?), key: r.get(2)?, name: r.get(3)? }))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        *self.roots.write() = list;
        Ok(())
    }

    pub fn roots(&self) -> Vec<RootRef> {
        self.roots.read().clone()
    }

    pub fn root(&self, id: i64) -> Result<RootRef> {
        self.roots.read().iter().find(|r| r.id == id).cloned().ok_or_else(|| Error::Invalid("Esa carpeta ya no está en Krea.".into()))
    }

    /// Raíz que contiene `abs` y su ruta relativa.
    pub fn locate(&self, abs: &Path) -> Option<(RootRef, String)> {
        let roots = self.roots.read();
        roots.iter().find_map(|r| paths::rel_of(&r.path, abs).map(|rel| (r.clone(), rel)))
    }

    pub fn list_roots(&self) -> Result<Vec<RootInfo>> {
        let c = self.r.lock();
        let roots = self.roots();
        let mut out = Vec::with_capacity(roots.len());
        let created_keys: BTreeSet<String> =
            db::get_setting(&c, CREATED_ROOTS_KEY)?.unwrap_or_default().lines().map(str::to_string).collect();
        for r in roots {
            let (watch, folder_id, files): (bool, Option<i64>, i64) = c.query_row(
                "SELECT watch, (SELECT id FROM folders WHERE root_id = ?1 AND rel_key = ''),
                        (SELECT count(*) FROM assets WHERE root_id = ?1 AND missing = 0)
                 FROM roots WHERE id = ?1",
                [r.id],
                |x| Ok((x.get::<_, i64>(0)? != 0, x.get(1)?, x.get(2)?)),
            )?;
            // Bibliotecas creadas por Krea 2.0.0–2.0.2 (sin el ajuste): la carpeta «Krea» con las de siempre.
            let created = created_keys.contains(&r.key) || {
                let mut st = c.prepare_cached(
                    "SELECT f.name FROM folders f JOIN folders p ON p.id = f.parent_id WHERE p.root_id = ?1 AND p.rel_key = ''",
                )?;
                let names: Vec<String> = st.query_map([r.id], |x| x.get(0))?.collect::<std::result::Result<_, _>>()?;
                let defaults = names.iter().filter(|n| DEFAULT_FOLDERS.iter().any(|(d, _, _)| d.eq_ignore_ascii_case(n))).count();
                r.name.eq_ignore_ascii_case("krea") && defaults >= 8
            };
            out.push(RootInfo {
                id: r.id,
                path: r.path.display().to_string(),
                name: r.name.clone(),
                available: r.path.is_dir(),
                watch,
                folder_id,
                files,
                created,
            });
        }
        Ok(out)
    }

    /// Añade una carpeta del usuario tal cual (no copia ni mueve nada). Si contiene carpetas que ya
    /// estaban en Krea, las absorbe: sus recursos conservan etiquetas, favoritos y notas.
    pub fn add_root(&self, path: &Path) -> Result<RootRef> {
        let meta = std::fs::metadata(path).map_err(|e| Error::io("Abrir la carpeta", path, e))?;
        if !meta.is_dir() {
            return Err(Error::Invalid("Elige una carpeta, no un archivo.".into()));
        }
        let path = clean_path(path);
        let key = paths::abs_key(&path);
        if path.parent().is_none() {
            return Err(Error::Invalid("Elige una carpeta concreta, no una unidad entera: Krea solo vigila las carpetas que tú eliges.".into()));
        }
        let mut inner = Vec::new();
        for r in self.roots() {
            if r.key == key {
                return Err(Error::Invalid(format!("«{}» ya está en Krea.", path.display())));
            }
            if paths::is_under(&key, &r.key) {
                return Err(Error::Invalid(format!("Esta carpeta ya está dentro de «{}», que ya está en Krea.", r.path.display())));
            }
            if paths::is_under(&r.key, &key) {
                inner.push(r);
            }
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string());
        let mut moved: Vec<i64> = Vec::new();
        let id = {
            let mut c = self.w.lock();
            let tx = c.transaction()?;
            let sort: i64 = match inner.iter().map(|r| r.id).min() {
                // Ocupa el lugar de la carpeta que absorbe.
                Some(first) => tx.query_row("SELECT sort FROM roots WHERE id = ?", [first], |r| r.get(0))?,
                None => tx.query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM roots", [], |r| r.get(0))?,
            };
            tx.execute(
                "INSERT INTO roots (path, path_key, name, added_at, sort) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![path.display().to_string(), key, name, db::now_ms(), sort],
            )?;
            let id = tx.last_insert_rowid();
            tx.execute("INSERT INTO folders (root_id, parent_id, rel, rel_key, name) VALUES (?1, NULL, '', '', ?2)", params![id, name])?;
            let new_root = RootRef { id, path: path.clone(), key: key.clone(), name: name.clone() };
            let mut cs = ChangeSet::default();
            for r in &inner {
                let Some(prefix) = paths::rel_of(&path, &r.path).filter(|p| !p.is_empty()) else { continue };
                let pkey = paths::key(&prefix);
                let parent = crate::index::ensure_folder(&tx, &new_root, paths::parent_rel(&prefix), &mut cs)?;
                tx.execute(
                    "UPDATE folders SET root_id = ?1,
                        rel = CASE WHEN rel = '' THEN ?2 ELSE ?2 || '/' || rel END,
                        rel_key = CASE WHEN rel_key = '' THEN ?3 ELSE ?3 || '/' || rel_key END
                     WHERE root_id = ?4",
                    params![id, prefix, pkey, r.id],
                )?;
                tx.execute(
                    "UPDATE folders SET parent_id = ?1, name = ?2 WHERE root_id = ?3 AND rel_key = ?4",
                    params![parent, paths::file_name(&prefix), id, pkey],
                )?;
                let mut st = tx.prepare("SELECT id FROM assets WHERE root_id = ?")?;
                moved.extend(st.query_map([r.id], |x| x.get::<_, i64>(0))?.collect::<std::result::Result<Vec<_>, _>>()?);
                drop(st);
                tx.execute(
                    "UPDATE assets SET root_id = ?1, rel = ?2 || '/' || rel, rel_key = ?3 || '/' || rel_key WHERE root_id = ?4",
                    params![id, prefix, pkey, r.id],
                )?;
                tx.execute("DELETE FROM roots WHERE id = ?", [r.id])?;
            }
            for a in &moved {
                crate::index::fts_sync(&tx, *a)?;
            }
            tx.commit()?;
            id
        };
        if !inner.is_empty() {
            // Si alguna de las absorbidas la había creado Krea, la nueva ya no lo es (es del usuario).
            let keys: Vec<String> = self.get_setting(CREATED_ROOTS_KEY)?.unwrap_or_default().lines().map(str::to_string).collect();
            let kept: Vec<String> = keys.into_iter().filter(|k| !inner.iter().any(|r| &r.key == k)).collect();
            self.set_setting(CREATED_ROOTS_KEY, &kept.join("\n"))?;
        }
        self.reload_roots()?;
        self.emit(ChangeSet { roots: true, tree: [id].into_iter().collect(), assets: moved.into_iter().collect(), ..Default::default() });
        self.root(id)
    }

    /// Crea una biblioteca nueva `parent/name` con las carpetas de siempre y la añade.
    pub fn create_library(&self, parent: &Path, name: &str, with_folders: bool) -> Result<RootRef> {
        paths::validate_name(name).map_err(Error::Invalid)?;
        let dir = parent.join(name);
        std::fs::create_dir_all(&dir).map_err(|e| Error::io("Crear la carpeta", &dir, e))?;
        if with_folders {
            for (f, _, _) in DEFAULT_FOLDERS {
                let p = dir.join(f);
                std::fs::create_dir_all(&p).map_err(|e| Error::io("Crear la carpeta", &p, e))?;
            }
        }
        let root = self.add_root(&dir)?;
        let mut keys: Vec<String> = self.get_setting(CREATED_ROOTS_KEY)?.unwrap_or_default().lines().map(str::to_string).collect();
        keys.push(root.key.clone());
        self.set_setting(CREATED_ROOTS_KEY, &keys.join("\n"))?;
        if with_folders {
            // Colores y chroma de las carpetas de siempre (como en Krea 1.5).
            let c = self.w.lock();
            for (f, color, chroma) in DEFAULT_FOLDERS {
                let parent_id: i64 = c.query_row("SELECT id FROM folders WHERE root_id = ? AND rel_key = ''", [root.id], |r| r.get(0))?;
                c.execute(
                    "INSERT INTO folders (root_id, parent_id, rel, rel_key, name, color, chroma) VALUES (?1, ?2, ?3, ?4, ?3, ?5, ?6)
                     ON CONFLICT(root_id, rel_key) DO UPDATE SET color = excluded.color, chroma = excluded.chroma",
                    params![root.id, parent_id, f, paths::key(f), color, *chroma as i64],
                )?;
            }
        }
        Ok(root)
    }

    /// Deja de administrar una raíz. Los archivos del disco no se tocan.
    pub fn remove_root(&self, id: i64) -> Result<()> {
        self.w.lock().execute("DELETE FROM roots WHERE id = ?", [id])?;
        self.reload_roots()?;
        self.emit(ChangeSet { roots: true, ..Default::default() });
        Ok(())
    }

    pub fn set_root_watch(&self, id: i64, watch: bool) -> Result<()> {
        self.w.lock().execute("UPDATE roots SET watch = ? WHERE id = ?", params![watch as i64, id])?;
        Ok(())
    }

    // ----------------------------------------------------------------- ajustes

    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        db::get_setting(&self.r.lock(), key)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        db::set_setting(&self.w.lock(), key, value)
    }

    /// Copia coherente de la base de datos (para las copias de seguridad).
    pub fn vacuum_into(&self, dest: &Path) -> Result<()> {
        let _ = std::fs::remove_file(dest);
        self.r.lock().execute("VACUUM INTO ?", [dest.display().to_string()])?;
        Ok(())
    }

    // ----------------------------------------------------------------- rutas

    /// Ruta absoluta de un recurso.
    pub fn asset_path(&self, id: i64) -> Result<PathBuf> {
        let (root_id, rel): (i64, String) = self
            .r
            .lock()
            .query_row("SELECT root_id, rel FROM assets WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
            .ok_or_else(|| Error::Invalid("Ese recurso ya no existe.".into()))?;
        Ok(paths::abs_of(&self.root(root_id)?.path, &rel))
    }

    /// Ruta absoluta de una carpeta.
    pub fn folder_path(&self, id: i64) -> Result<PathBuf> {
        let (root_id, rel): (i64, String) = self
            .r
            .lock()
            .query_row("SELECT root_id, rel FROM folders WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
            .ok_or_else(|| Error::Invalid("Esa carpeta ya no existe.".into()))?;
        Ok(paths::abs_of(&self.root(root_id)?.path, &rel))
    }

    /// Ruta del archivo de miniatura de un recurso (exista o no).
    pub fn thumb_path(&self, id: i64, rev: i64, png: bool) -> PathBuf {
        self.cache_dir.join("thumbs").join(format!("{:02x}", id & 0xff)).join(format!("{id}-{rev}.{}", if png { "png" } else { "jpg" }))
    }

    pub fn waveform_path(&self, id: i64, rev: i64) -> PathBuf {
        self.cache_dir.join("waveforms").join(format!("{:02x}", id & 0xff)).join(format!("{id}-{rev}.json"))
    }

    pub fn proxy_path(&self, id: i64, rev: i64, alpha: bool) -> PathBuf {
        self.cache_dir.join("proxies").join(format!("{id}-{rev}.{}", if alpha { "webm" } else { "mp4" }))
    }
}

/// Ruta limpia: sin `\\?\` en Windows y sin barras finales.
pub fn clean_path(p: &Path) -> PathBuf {
    let s = p.display().to_string();
    let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
    let t = s.trim_end_matches(['/', '\\']);
    // Mantener «C:\» y «/» completos.
    if t.is_empty() || t.ends_with(':') {
        return PathBuf::from(s);
    }
    PathBuf::from(t)
}
