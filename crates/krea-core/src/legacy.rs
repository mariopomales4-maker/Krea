//! Compatibilidad con Krea 1.x: lee su catálogo (`%APPDATA%\Krea\krea.sqlite`) SIN modificarlo
//! (trabaja sobre una copia) y trae etiquetas, favoritos, notas, colecciones y nombres.
//! Opcionalmente, convierte sus carpetas virtuales en carpetas reales copiando o moviendo
//! los archivos (con vista previa, diario y «Deshacer»).

use crate::classify;
use crate::db;
use crate::error::{Error, Result};
use crate::index;
use crate::library::{ChangeSet, Library};
use crate::ops::{Mode, OnConflict, OpReport, Progress};
use crate::paths;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyMeta {
    pub path: String,
    pub favorite: bool,
    pub notes: String,
    pub source: String,
    pub license: String,
    pub attribution: String,
    pub use_count: i64,
    pub last_used_at: Option<i64>,
    pub display_name: Option<String>,
    pub mood: Option<String>,
    pub tags: Vec<String>,
    pub collections: Vec<String>,
    /// Carpeta de Krea 1.x, p. ej. «Música/Épica».
    pub category: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyRoot {
    pub path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacySummary {
    pub path: String,
    pub schema: i64,
    pub assets: usize,
    pub found_on_disk: usize,
    pub favorites: usize,
    pub tagged: usize,
    pub tags: usize,
    pub collections: usize,
    pub categories: Vec<(String, usize)>,
    pub roots: Vec<LegacyRoot>,
    pub managed_dir: Option<String>,
    pub imported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeItem {
    pub src: String,
    pub dest_dir: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizePlan {
    pub items: Vec<OrganizeItem>,
    pub already_in_place: usize,
    pub missing: usize,
    pub uncategorized: usize,
    pub bytes: u64,
}

/// Dónde guardaba Krea 1.x su catálogo (`roaming` = `%APPDATA%`).
pub fn find_legacy_db(roaming: &Path) -> Option<PathBuf> {
    [roaming.join("Krea").join("krea.sqlite"), roaming.join("Andreus Studio").join("andreus-studio.sqlite")].into_iter().find(|p| p.is_file())
}

/// Abre una copia temporal del catálogo antiguo (el original nunca se abre en escritura).
fn open_copy(path: &Path, scratch: &Path) -> Result<Connection> {
    std::fs::create_dir_all(scratch).map_err(|e| Error::io("Crear carpeta temporal", scratch, e))?;
    let dst = scratch.join("krea1-copia.sqlite");
    for suffix in ["", "-wal", "-shm"] {
        let s = PathBuf::from(format!("{}{suffix}", path.display()));
        let d = PathBuf::from(format!("{}{suffix}", dst.display()));
        let _ = std::fs::remove_file(&d);
        if s.is_file() {
            std::fs::copy(&s, &d).map_err(|e| Error::io("Copiar el catálogo de Krea 1.x", &s, e))?;
        }
    }
    let c = Connection::open_with_flags(&dst, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !(1..=6).contains(&v) {
        return Err(Error::Invalid(format!("No es un catálogo de Krea 1.x compatible (esquema {v}).")));
    }
    Ok(c)
}

fn columns(c: &Connection, table: &str) -> Result<Vec<String>> {
    let mut st = c.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = st.query_map([], |r| r.get::<_, String>(1))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Lee todos los recursos del catálogo antiguo con sus datos.
fn read_all(c: &Connection) -> Result<(Vec<LegacyMeta>, Vec<String>, Option<String>)> {
    let cols = columns(c, "assets")?;
    let has = |n: &str| cols.iter().any(|x| x == n);
    // Rutas completas de las categorías («Música/Épica»).
    let cat_cols = columns(c, "categories")?;
    let mut cats: HashMap<i64, (String, Option<i64>)> = HashMap::new();
    {
        let parent = if cat_cols.iter().any(|x| x == "parent_id") { "parent_id" } else { "NULL" };
        let mut st = c.prepare(&format!("SELECT id, name, {parent} FROM categories"))?;
        for r in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<i64>>(2)?)))? {
            let (id, name, p) = r?;
            cats.insert(id, (name, p));
        }
    }
    let cat_path = |mut id: i64| -> String {
        let mut parts = Vec::new();
        for _ in 0..32 {
            let Some((name, parent)) = cats.get(&id) else { break };
            parts.push(name.clone());
            match parent {
                Some(p) => id = *p,
                None => break,
            }
        }
        parts.reverse();
        parts.join("/")
    };
    let mut tags: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut st = c.prepare("SELECT at.asset_id, t.name FROM asset_tags at JOIN tags t ON t.id = at.tag_id")?;
        for r in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (a, t) = r?;
            tags.entry(a).or_default().push(t);
        }
    }
    let mut cols_of: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut st = c.prepare("SELECT ci.asset_id, co.name FROM collection_items ci JOIN collections co ON co.id = ci.collection_id ORDER BY ci.position")?;
        for r in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (a, n) = r?;
            cols_of.entry(a).or_default().push(n);
        }
    }
    let mood = if has("mood_auto") { "mood_auto" } else { "NULL" };
    let sql = format!(
        "SELECT id, path, display_name, file_name, favorite, notes, source, license, attribution, use_count, last_used_at, category_id, {mood} FROM assets"
    );
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)? != 0,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, String>(8)?,
            r.get::<_, i64>(9)?,
            r.get::<_, Option<i64>>(10)?,
            r.get::<_, Option<i64>>(11)?,
            r.get::<_, Option<String>>(12)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, path, display, file_name, fav, notes, source, license, attribution, uses, last, cat, mood) = row?;
        let display = (display.trim() != classify::display_name(&file_name) && !display.trim().is_empty()).then(|| display.trim().to_string());
        out.push(LegacyMeta {
            path,
            favorite: fav,
            notes,
            source,
            license,
            attribution,
            use_count: uses,
            last_used_at: last,
            display_name: display,
            mood: mood.filter(|m| m != "Sin clasificar"),
            tags: tags.remove(&id).unwrap_or_default(),
            collections: cols_of.remove(&id).unwrap_or_default(),
            category: cat.map(cat_path).filter(|s| !s.is_empty()),
        });
    }
    let roots: Vec<String> = if c.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'library_roots'", [], |r| r.get::<_, i64>(0))? > 0 {
        c.prepare("SELECT path FROM library_roots")?.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?
    } else {
        Vec::new()
    };
    let managed: Option<String> = c
        .query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| r.get::<_, String>(0))
        .optional()?
        .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
        .and_then(|v| v["managedDir"].as_str().map(String::from));
    Ok((out, roots, managed))
}

impl Library {
    /// Resumen del catálogo de Krea 1.x para el asistente de migración.
    pub fn legacy_inspect(&self, path: &Path) -> Result<LegacySummary> {
        let c = open_copy(path, &self.cache_dir.join("migracion"))?;
        let schema: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let (items, roots, managed) = read_all(&c)?;
        let mut cats: BTreeMap<String, usize> = BTreeMap::new();
        for m in &items {
            if let Some(cat) = &m.category {
                *cats.entry(cat.clone()).or_default() += 1;
            }
        }
        let imported = self.get_setting("legacy.imported")?.is_some();
        Ok(LegacySummary {
            path: path.display().to_string(),
            schema,
            assets: items.len(),
            found_on_disk: items.iter().filter(|m| Path::new(&m.path).is_file()).count(),
            favorites: items.iter().filter(|m| m.favorite).count(),
            tagged: items.iter().filter(|m| !m.tags.is_empty()).count(),
            tags: c.query_row("SELECT count(*) FROM tags", [], |r| r.get::<_, i64>(0))? as usize,
            collections: c.query_row("SELECT count(*) FROM collections", [], |r| r.get::<_, i64>(0))? as usize,
            categories: cats.into_iter().collect(),
            roots: roots.into_iter().map(|p| LegacyRoot { exists: Path::new(&p).is_dir(), path: p }).collect(),
            managed_dir: managed,
            imported,
        })
    }

    /// Guarda los datos de Krea 1.x y los aplica a los archivos que ya están en la biblioteca.
    /// Los que aparezcan más adelante (al añadir su carpeta) los recibirán automáticamente.
    pub fn legacy_import(&self, path: &Path) -> Result<usize> {
        let c = open_copy(path, &self.cache_dir.join("migracion"))?;
        let (items, _, _) = read_all(&c)?;
        drop(c);
        let mut cs = ChangeSet::default();
        let applied;
        {
            let mut w = self.w.lock();
            let tx = w.transaction()?;
            for m in &items {
                let key = paths::abs_key(Path::new(&m.path));
                tx.execute(
                    "INSERT INTO legacy_meta (path_key, data, applied) VALUES (?, ?, 0)
                     ON CONFLICT(path_key) DO UPDATE SET data = excluded.data",
                    params![key, serde_json::to_string(m).unwrap_or_default()],
                )?;
            }
            applied = self.apply_legacy_to_existing(&tx, &mut cs)?;
            db::set_setting(&tx, "legacy.imported", &db::now_ms().to_string())?;
            tx.commit()?;
        }
        self.emit(cs);
        Ok(applied)
    }

    fn apply_legacy_to_existing(&self, c: &Connection, cs: &mut ChangeSet) -> Result<usize> {
        let pending: std::collections::HashSet<String> =
            c.prepare("SELECT path_key FROM legacy_meta WHERE applied = 0")?.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        if pending.is_empty() {
            return Ok(0);
        }
        let assets: Vec<(i64, i64, String, i64)> = c
            .prepare("SELECT id, root_id, rel, folder_id FROM assets")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let roots: HashMap<i64, PathBuf> = self.roots().into_iter().map(|r| (r.id, r.path)).collect();
        let mut n = 0;
        for (id, root_id, rel, folder) in assets {
            let Some(rp) = roots.get(&root_id) else { continue };
            let key = paths::abs_key(&paths::abs_of(rp, &rel));
            if pending.contains(&key) {
                index::apply_legacy(c, id, &key)?;
                index::fts_sync(c, id)?;
                cs.assets.insert(id);
                cs.folders.insert(folder);
                n += 1;
            }
        }
        Ok(n)
    }

    /// Plan para convertir las carpetas virtuales de Krea 1.x en carpetas reales dentro de una raíz.
    pub fn legacy_plan(&self, path: &Path, dest_root: i64) -> Result<OrganizePlan> {
        let root = self.root(dest_root)?;
        let c = open_copy(path, &self.cache_dir.join("migracion"))?;
        let (items, _, _) = read_all(&c)?;
        let mut plan = OrganizePlan { items: Vec::new(), already_in_place: 0, missing: 0, uncategorized: 0, bytes: 0 };
        for m in items {
            let src = PathBuf::from(&m.path);
            let Some(cat) = m.category.clone() else {
                plan.uncategorized += 1;
                continue;
            };
            let Ok(meta) = std::fs::metadata(&src) else {
                plan.missing += 1;
                continue;
            };
            let dest_dir = paths::abs_of(&root.path, &cat);
            if src.parent().map(|p| paths::abs_key(p) == paths::abs_key(&dest_dir)).unwrap_or(false) {
                plan.already_in_place += 1;
                continue;
            }
            plan.bytes += meta.len();
            plan.items.push(OrganizeItem { src: m.path, dest_dir: dest_dir.display().to_string(), category: cat });
        }
        Ok(plan)
    }

    /// Ejecuta el plan: crea las carpetas y copia o mueve cada archivo (sin sobrescribir nunca).
    pub fn legacy_organize(&self, plan: &OrganizePlan, mode: Mode, on_conflict: OnConflict, progress: &dyn Fn(Progress), cancel: &AtomicBool) -> Result<OpReport> {
        let mut groups: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
        {
            // Los datos de 1.x van por ruta: se apuntan también a la ruta de destino para que
            // la copia o el archivo movido los reciba al aparecer en la biblioteca.
            let c = self.w.lock();
            for it in &plan.items {
                let src = PathBuf::from(&it.src);
                if let Some(name) = src.file_name() {
                    let dst_key = paths::abs_key(&Path::new(&it.dest_dir).join(name));
                    c.execute(
                        "INSERT OR IGNORE INTO legacy_meta (path_key, data, applied)
                         SELECT ?2, data, 0 FROM legacy_meta WHERE path_key = ?1",
                        params![paths::abs_key(&src), dst_key],
                    )?;
                }
                groups.entry(it.dest_dir.clone()).or_default().push(src);
            }
        }
        let mut total = OpReport { label: "Organizar la biblioteca de Krea 1.x en carpetas reales".into(), ..Default::default() };
        let all = plan.items.len();
        let mut done_before = 0usize;
        for (dir, srcs) in groups {
            let dir = PathBuf::from(dir);
            std::fs::create_dir_all(&dir).map_err(|e| Error::io("Crear la carpeta", &dir, e))?;
            let n = srcs.len();
            let r = self.transfer(&srcs, &dir, mode, on_conflict, &|p| progress(Progress { items_done: done_before + p.items_done, items_total: all, ..p }), cancel)?;
            done_before += n;
            total.done += r.done;
            total.skipped += r.skipped;
            total.failed.extend(r.failed);
            total.notes.extend(r.notes);
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
        }
        Ok(total)
    }
}
