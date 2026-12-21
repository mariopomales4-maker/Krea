//! Índice: mantiene la base de datos igual que el disco. Todas las funciones son idempotentes,
//! así que aplicar dos veces el mismo cambio (por ejemplo, el que hizo Krea y el aviso del
//! Explorador sobre ese mismo cambio) no duplica nada ni crea bucles.

use crate::classify::{self, Kind};
use crate::db;
use crate::error::Result;
use crate::library::{ChangeSet, Library, RootRef};
use crate::paths;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// Tiempo que se conserva un recurso desaparecido sin datos del usuario antes de olvidarlo.
/// Da margen para emparejar movimientos que llegan como «borrado» + «creado».
pub const GONE_GRACE_MS: i64 = 90_000;

#[derive(Debug, Clone, Copy)]
pub struct FileStat {
    pub size: i64,
    pub mtime_ms: i64,
}

impl FileStat {
    pub fn of(m: &std::fs::Metadata) -> FileStat {
        let mtime_ms = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        FileStat { size: m.len() as i64, mtime_ms }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Upserted {
    Inserted(i64),
    Updated(i64),
    Unchanged(i64),
    /// Era un recurso desaparecido que volvió a aparecer en otro sitio (se conservan sus datos).
    Moved(i64),
}

impl Upserted {
    #[allow(dead_code)]
    pub fn id(self) -> i64 {
        match self {
            Upserted::Inserted(i) | Upserted::Updated(i) | Upserted::Unchanged(i) | Upserted::Moved(i) => i,
        }
    }
}

/// Carpeta (y todas sus carpetas padre) en la base de datos.
pub(crate) fn ensure_folder(c: &Connection, root: &RootRef, rel: &str, cs: &mut ChangeSet) -> Result<i64> {
    let k = paths::key(rel);
    let found: Option<(i64, bool, String)> = c
        .prepare_cached("SELECT id, present, rel FROM folders WHERE root_id = ? AND rel_key = ?")?
        .query_row(params![root.id, k], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0, r.get(2)?)))
        .optional()?;
    if let Some((id, present, old_rel)) = found {
        if !present || old_rel != rel {
            let name = if rel.is_empty() { root.name.as_str() } else { paths::file_name(rel) };
            c.prepare_cached("UPDATE folders SET present = 1, rel = ?, name = ? WHERE id = ?")?.execute(params![rel, name, id])?;
            cs.tree.insert(root.id);
        }
        return Ok(id);
    }
    let parent = if rel.is_empty() { None } else { Some(ensure_folder(c, root, paths::parent_rel(rel), cs)?) };
    let name = if rel.is_empty() { root.name.as_str() } else { paths::file_name(rel) };
    c.prepare_cached("INSERT INTO folders (root_id, parent_id, rel, rel_key, name) VALUES (?, ?, ?, ?, ?)")?
        .execute(params![root.id, parent, rel, k, name])?;
    cs.tree.insert(root.id);
    Ok(c.last_insert_rowid())
}

/// Recalcula la fila de búsqueda de un recurso.
pub(crate) fn fts_sync(c: &Connection, id: i64) -> Result<()> {
    c.prepare_cached("DELETE FROM assets_fts WHERE rowid = ?")?.execute([id])?;
    let row: Option<(String, String, String, String, String)> = c
        .prepare_cached(
            "SELECT COALESCE(a.display_name, a.file_name), a.file_name, f.rel, a.notes,
                    COALESCE((SELECT group_concat(t.name, ' ') FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = a.id), '')
             FROM assets a JOIN folders f ON f.id = a.folder_id WHERE a.id = ?",
        )?
        .query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .optional()?;
    if let Some((name, file, folder, notes, tags)) = row {
        let words = format!("{} {}", classify::search_words(&name), classify::search_words(&file));
        c.prepare_cached("INSERT INTO assets_fts (rowid, name, words, tags, folder, notes) VALUES (?, ?, ?, ?, ?, ?)")?
            .execute(params![id, name, words, tags, folder.replace('/', " "), notes])?;
    }
    Ok(())
}

fn work_states(kind: Kind) -> (i64, i64) {
    // (meta_state, thumb_state): 0 = pendiente, 3 = no aplica
    match kind {
        Kind::Video => (0, 0),
        Kind::Image => (0, 0),
        Kind::Audio => (0, 3),
        Kind::Model | Kind::Other => (3, 3),
    }
}

fn material_of(root: &RootRef, rel: &str, kind: Kind) -> (Option<String>, Option<&'static str>) {
    if kind != Kind::Image {
        return (None, None);
    }
    match classify::texture_info(paths::file_name(rel)) {
        Some(t) => (Some(format!("{}|{}|{}", root.id, paths::key(paths::parent_rel(rel)), t.base)), Some(t.role)),
        None => (None, None),
    }
}

/// Alta o actualización de un archivo que existe en el disco.
pub(crate) fn upsert_file(lib: &Library, c: &Connection, root: &RootRef, rel: &str, st: FileStat, cs: &mut ChangeSet) -> Result<Upserted> {
    let k = paths::key(rel);
    let file_name = paths::file_name(rel);
    let ext = classify::ext_of(file_name);
    let kind = classify::kind_for_ext(&ext);
    // Siempre en minúsculas: mismo orden y mismo emparejamiento en Windows, Linux y macOS.
    let name_key = file_name.to_lowercase();
    let existing: Option<(i64, i64, i64, bool, String, i64)> = c
        .prepare_cached("SELECT id, size, mtime_ms, missing, rel, folder_id FROM assets WHERE root_id = ? AND rel_key = ?")?
        .query_row(params![root.id, k], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0, r.get(4)?, r.get(5)?)))
        .optional()?;

    if let Some((id, size, mtime, missing, old_rel, folder_id)) = existing {
        let changed = size != st.size || mtime != st.mtime_ms;
        if !changed && !missing && old_rel == rel {
            return Ok(Upserted::Unchanged(id));
        }
        if missing {
            c.prepare_cached("UPDATE assets SET missing = 0, gone_at = NULL WHERE id = ?")?.execute([id])?;
        }
        if old_rel != rel {
            c.prepare_cached("UPDATE assets SET rel = ?, file_name = ? WHERE id = ?")?.execute(params![rel, file_name, id])?;
            fts_sync(c, id)?;
        }
        if changed {
            let (ms, ts) = work_states(kind);
            c.prepare_cached(
                "UPDATE assets SET size = ?, mtime_ms = ?, quick_hash = NULL, file_id = NULL, meta_state = ?, thumb_state = ?,
                 thumb_rev = thumb_rev + 1, meta_error = NULL WHERE id = ?",
            )?
            .execute(params![st.size, st.mtime_ms, ms, ts, id])?;
            cs.work |= ms == 0 || ts == 0;
        }
        cs.folders.insert(folder_id);
        cs.assets.insert(id);
        return Ok(if missing { Upserted::Moved(id) } else { Upserted::Updated(id) });
    }

    let folder_id = ensure_folder(c, root, paths::parent_rel(rel), cs)?;
    cs.folders.insert(folder_id);

    // ¿Es un recurso que desapareció de otro sitio (movido o renombrado mientras tanto)?
    let candidates: Vec<(i64, Option<String>, i64, i64)> = c
        .prepare_cached(
            "SELECT id, quick_hash, mtime_ms, folder_id FROM assets INDEXED BY idx_assets_gone WHERE missing = 1 AND name_key = ?2 AND size = ?1 ORDER BY gone_at DESC LIMIT 3",
        )?
        .query_map(params![st.size, name_key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let abs = paths::abs_of(&root.path, rel);
    let mut new_hash: Option<String> = None;
    for (id, hash, old_mtime, old_folder) in candidates {
        if let Some(h) = hash {
            if new_hash.is_none() {
                new_hash = crate::hash::quick_hash(&abs, st.size as u64).ok();
            }
            if new_hash.as_deref() != Some(h.as_str()) {
                continue;
            }
        }
        let (mat, role) = material_of(root, rel, kind);
        c.prepare_cached(
            "UPDATE assets SET root_id = ?, folder_id = ?, rel = ?, rel_key = ?, file_name = ?, name_key = ?, ext = ?, kind = ?,
             mtime_ms = ?, missing = 0, gone_at = NULL, material_key = ?, map_role = ? WHERE id = ?",
        )?
        .execute(params![root.id, folder_id, rel, k, file_name, name_key, ext, kind.as_str(), st.mtime_ms, mat, role, id])?;
        if old_mtime != st.mtime_ms {
            let (ms, ts) = work_states(kind);
            c.prepare_cached("UPDATE assets SET meta_state = ?, thumb_state = ?, thumb_rev = thumb_rev + 1 WHERE id = ?")?.execute(params![ms, ts, id])?;
            cs.work |= ms == 0 || ts == 0;
        }
        fts_sync(c, id)?;
        cs.folders.insert(old_folder);
        cs.assets.insert(id);
        return Ok(Upserted::Moved(id));
    }

    let (ms, ts) = work_states(kind);
    let (mat, role) = material_of(root, rel, kind);
    c.prepare_cached(
        "INSERT INTO assets (root_id, folder_id, rel, rel_key, file_name, name_key, ext, kind, size, mtime_ms, added_at,
                             meta_state, thumb_state, material_key, map_role, quick_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )?
    .execute(params![root.id, folder_id, rel, k, file_name, name_key, ext, kind.as_str(), st.size, st.mtime_ms, db::now_ms(), ms, ts, mat, role, new_hash])?;
    let id = c.last_insert_rowid();
    cs.work |= ms == 0 || ts == 0;
    apply_legacy(c, id, &paths::abs_key(&abs))?;
    fts_sync(c, id)?;
    let _ = lib;
    Ok(Upserted::Inserted(id))
}

/// Marca como desaparecido un archivo. Devuelve si existía.
pub(crate) fn mark_gone_file(c: &Connection, root_id: i64, rel_key: &str, cs: &mut ChangeSet) -> Result<bool> {
    let hit: Option<(i64, i64)> = c
        .prepare_cached("SELECT id, folder_id FROM assets WHERE root_id = ? AND rel_key = ? AND missing = 0")?
        .query_row(params![root_id, rel_key], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if let Some((id, folder)) = hit {
        c.prepare_cached("UPDATE assets SET missing = 1, gone_at = ? WHERE id = ?")?.execute(params![db::now_ms(), id])?;
        cs.folders.insert(folder);
        cs.assets.insert(id);
        return Ok(true);
    }
    Ok(false)
}

/// Marca como desaparecida una carpeta con todo su contenido.
pub(crate) fn mark_gone_subtree(c: &Connection, root_id: i64, dir_key: &str, cs: &mut ChangeSet) -> Result<bool> {
    let (lo, hi) = paths::subtree_bounds(dir_key);
    let folders: Vec<i64> = c
        .prepare_cached("SELECT id FROM folders WHERE root_id = ?1 AND (rel_key = ?2 OR (rel_key >= ?3 AND rel_key < ?4))")?
        .query_map(params![root_id, dir_key, lo, hi], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    if folders.is_empty() {
        return Ok(false);
    }
    let now = db::now_ms();
    c.prepare_cached("UPDATE assets SET missing = 1, gone_at = ?5 WHERE root_id = ?1 AND missing = 0 AND (rel_key >= ?3 AND rel_key < ?4)")?
        .execute(params![root_id, dir_key, lo, hi, now])?;
    if dir_key.is_empty() {
        return Ok(true);
    }
    c.prepare_cached("UPDATE folders SET present = 0 WHERE root_id = ?1 AND (rel_key = ?2 OR (rel_key >= ?3 AND rel_key < ?4))")?
        .execute(params![root_id, dir_key, lo, hi])?;
    cs.tree.insert(root_id);
    cs.folders.extend(folders);
    Ok(true)
}

/// Algo desapareció del disco en `abs`: archivo o carpeta.
pub(crate) fn path_gone(lib: &Library, c: &Connection, abs: &Path, cs: &mut ChangeSet) -> Result<()> {
    let Some((root, rel)) = lib.locate(abs) else { return Ok(()) };
    if rel.is_empty() {
        // Desapareció la raíz entera (disco desconectado): no se marca nada.
        cs.notice("warn", format!("No se encuentra la carpeta «{}». ¿Se desconectó el disco?", root.path.display()));
        return Ok(());
    }
    let k = paths::key(&rel);
    if !mark_gone_file(c, root.id, &k, cs)? {
        mark_gone_subtree(c, root.id, &k, cs)?;
    }
    Ok(())
}

/// Algo apareció o cambió en `abs`.
pub(crate) fn path_touched(lib: &Library, c: &Connection, abs: &Path, cs: &mut ChangeSet) -> Result<()> {
    let Some((root, rel)) = lib.locate(abs) else { return Ok(()) };
    if ignored_rel(&rel) {
        return Ok(());
    }
    let meta = match std::fs::symlink_metadata(abs) {
        Ok(m) => m,
        Err(_) => return path_gone(lib, c, abs, cs),
    };
    if meta.is_dir() {
        scan_dir_into(lib, c, &root, &rel, cs)?;
    } else if meta.is_file() {
        upsert_file(lib, c, &root, &rel, FileStat::of(&meta), cs)?;
    }
    Ok(())
}

/// ¿Krea debe ignorar esta ruta relativa (basura, temporales, carpetas ocultas)?
pub(crate) fn ignored_rel(rel: &str) -> bool {
    let mut parts = rel.split('/').peekable();
    while let Some(p) = parts.next() {
        let last = parts.peek().is_none();
        if (!last && classify::is_skipped_dir(p)) || (last && (classify::is_junk(p) || p.starts_with('.'))) {
            return true;
        }
    }
    false
}

/// Resultado de recorrer una carpeta.
pub(crate) struct Walked {
    pub dirs: Vec<String>,
    pub files: Vec<(String, FileStat)>,
    pub errors: Vec<String>,
}

/// Recorre `root/start_rel` y devuelve carpetas y archivos con rutas relativas a la raíz.
pub(crate) fn walk(root: &Path, start_rel: &str) -> Walked {
    let start = paths::abs_of(root, start_rel);
    let mut out = Walked { dirs: Vec::new(), files: Vec::new(), errors: Vec::new() };
    let it = walkdir::WalkDir::new(&start).follow_links(false).into_iter().filter_entry(|e| {
        e.depth() == 0 || !(e.file_type().is_dir() && classify::is_skipped_dir(&e.file_name().to_string_lossy()))
    });
    for entry in it {
        let e = match entry {
            Ok(e) => e,
            Err(err) => {
                out.errors.push(err.to_string());
                continue;
            }
        };
        let rel_part = match e.path().strip_prefix(&start) {
            Ok(p) => paths::slashed(p),
            Err(_) => continue,
        };
        let rel = if rel_part.is_empty() { start_rel.to_string() } else { paths::join_rel(start_rel, &rel_part) };
        let ft = e.file_type();
        if ft.is_dir() {
            out.dirs.push(rel);
        } else if ft.is_file() {
            if classify::is_junk(&e.file_name().to_string_lossy()) {
                continue;
            }
            match e.metadata() {
                Ok(m) => out.files.push((rel, FileStat::of(&m))),
                Err(err) => out.errors.push(err.to_string()),
            }
        }
    }
    out
}

/// Da de alta una carpeta que apareció (creada o traída desde fuera) con todo su contenido.
pub(crate) fn scan_dir_into(lib: &Library, c: &Connection, root: &RootRef, rel: &str, cs: &mut ChangeSet) -> Result<()> {
    let w = walk(&root.path, rel);
    for d in &w.dirs {
        let id = ensure_folder(c, root, d, cs)?;
        cs.folders.insert(id);
    }
    for (f, st) in &w.files {
        upsert_file(lib, c, root, f, *st, cs)?;
    }
    Ok(())
}

/// Algo se renombró o movió de `from` a `to` (desde Krea o desde el Explorador).
pub(crate) fn path_renamed(lib: &Library, c: &Connection, from: &Path, to: &Path, cs: &mut ChangeSet) -> Result<()> {
    let src = lib.locate(from);
    let dst = lib.locate(to);
    let (Some((rf, relf)), Some((rt, relt))) = (src.clone(), dst.clone()) else {
        // Entró desde fuera de Krea o salió de ella.
        if src.is_some() {
            path_gone(lib, c, from, cs)?;
        }
        if dst.is_some() {
            path_touched(lib, c, to, cs)?;
        }
        return Ok(());
    };
    if relf.is_empty() || relt.is_empty() || ignored_rel(&relt) {
        path_gone(lib, c, from, cs)?;
        return path_touched(lib, c, to, cs);
    }
    let kf = paths::key(&relf);
    let kt = paths::key(&relt);

    // ¿Archivo conocido?
    let asset: Option<(i64, i64)> = c
        .prepare_cached("SELECT id, folder_id FROM assets WHERE root_id = ? AND rel_key = ?")?
        .query_row(params![rf.id, kf], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if let Some((id, old_folder)) = asset {
        // Si en el destino había una fila antigua (archivo sustituido), se retira.
        c.prepare_cached("DELETE FROM assets WHERE root_id = ? AND rel_key = ? AND id <> ?")?.execute(params![rt.id, kt, id])?;
        let folder_id = ensure_folder(c, &rt, paths::parent_rel(&relt), cs)?;
        let file_name = paths::file_name(&relt);
        let ext = classify::ext_of(file_name);
        let kind = classify::kind_for_ext(&ext);
        let (mat, role) = material_of(&rt, &relt, kind);
        c.prepare_cached(
            "UPDATE assets SET root_id = ?, folder_id = ?, rel = ?, rel_key = ?, file_name = ?, name_key = ?, ext = ?, kind = ?,
             missing = 0, gone_at = NULL, material_key = ?, map_role = ? WHERE id = ?",
        )?
        .execute(params![rt.id, folder_id, relt, kt, file_name, file_name.to_lowercase(), ext, kind.as_str(), mat, role, id])?;
        fts_sync(c, id)?;
        cs.folders.insert(old_folder);
        cs.folders.insert(folder_id);
        cs.assets.insert(id);
        // Por si cambió el contenido además del nombre.
        if let Ok(m) = std::fs::metadata(to) {
            upsert_file(lib, c, &rt, &relt, FileStat::of(&m), cs)?;
        }
        return Ok(());
    }

    // ¿Carpeta conocida? Se mueve todo el subárbol conservando ids (colores, orden, etiquetas).
    let folder: Option<i64> =
        c.prepare_cached("SELECT id FROM folders WHERE root_id = ? AND rel_key = ?")?.query_row(params![rf.id, kf], |r| r.get(0)).optional()?;
    if let Some(fid) = folder {
        if paths::is_under(&kt, &kf) && rf.id == rt.id {
            return Ok(()); // imposible en el disco; se ignora
        }
        let (lo, hi) = paths::subtree_bounds(&kf);
        // Filas viejas en el destino (no deberían existir si el disco aceptó el cambio).
        let (dlo, dhi) = paths::subtree_bounds(&kt);
        c.prepare_cached("DELETE FROM assets WHERE root_id = ?1 AND (rel_key = ?2 OR (rel_key >= ?3 AND rel_key < ?4))")?.execute(params![rt.id, kt, dlo, dhi])?;
        c.prepare_cached("DELETE FROM folders WHERE root_id = ?1 AND id <> ?5 AND (rel_key = ?2 OR (rel_key >= ?3 AND rel_key < ?4))")?
            .execute(params![rt.id, kt, dlo, dhi, fid])?;

        let parent_id = ensure_folder(c, &rt, paths::parent_rel(&relt), cs)?;
        let rels: Vec<(i64, String)> = c
            .prepare_cached("SELECT id, rel FROM folders WHERE root_id = ?1 AND (rel_key = ?2 OR (rel_key >= ?3 AND rel_key < ?4))")?
            .query_map(params![rf.id, kf, lo, hi], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let skip = relf.chars().count();
        for (id, rel) in rels {
            let new_rel = format!("{relt}{}", rel.chars().skip(skip).collect::<String>());
            let name = paths::file_name(&new_rel).to_string();
            c.prepare_cached("UPDATE folders SET root_id = ?, rel = ?, rel_key = ?, name = ?, present = 1 WHERE id = ?")?
                .execute(params![rt.id, new_rel, paths::key(&new_rel), name, id])?;
        }
        c.prepare_cached("UPDATE folders SET parent_id = ? WHERE id = ?")?.execute(params![parent_id, fid])?;
        let assets: Vec<(i64, String, i64)> = c
            .prepare_cached("SELECT id, rel, folder_id FROM assets WHERE root_id = ?1 AND rel_key >= ?2 AND rel_key < ?3")?
            .query_map(params![rf.id, lo, hi], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<std::result::Result<_, _>>()?;
        for (id, rel, folder_id) in assets {
            let new_rel = format!("{relt}{}", rel.chars().skip(skip).collect::<String>());
            c.prepare_cached("UPDATE assets SET root_id = ?, rel = ?, rel_key = ?, missing = 0, gone_at = NULL WHERE id = ?")?
                .execute(params![rt.id, new_rel, paths::key(&new_rel), id])?;
            fts_sync(c, id)?;
            cs.folders.insert(folder_id);
        }
        cs.tree.insert(rf.id);
        cs.tree.insert(rt.id);
        cs.folders.insert(fid);
        // Lo que hubiera cambiado dentro mientras tanto.
        scan_dir_into(lib, c, &rt, &relt, cs)?;
        return Ok(());
    }

    // Desconocido: se trata como algo nuevo.
    path_touched(lib, c, to, cs)
}

/// Olvida los recursos desaparecidos sin datos del usuario y las carpetas vacías que ya no existen.
pub(crate) fn purge_gone(c: &Connection, grace_ms: i64) -> Result<usize> {
    let limit = db::now_ms() - grace_ms;
    let n = c.execute(
        "DELETE FROM assets WHERE missing = 1 AND gone_at < ?1 AND favorite = 0 AND notes = '' AND display_name IS NULL
           AND source = '' AND license = '' AND attribution = ''
           AND NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = assets.id)
           AND NOT EXISTS (SELECT 1 FROM collection_items WHERE asset_id = assets.id)",
        [limit],
    )?;
    loop {
        let k = c.execute(
            "DELETE FROM folders WHERE present = 0
               AND NOT EXISTS (SELECT 1 FROM assets WHERE folder_id = folders.id)
               AND NOT EXISTS (SELECT 1 FROM folders ch WHERE ch.parent_id = folders.id)",
            [],
        )?;
        if k == 0 {
            break;
        }
    }
    Ok(n)
}

/// Aplica los metadatos guardados de Krea 1.5 a un recurso recién dado de alta.
pub(crate) fn apply_legacy(c: &Connection, id: i64, abs_key: &str) -> Result<()> {
    let data: Option<String> = c
        .prepare_cached("SELECT data FROM legacy_meta WHERE path_key = ? AND applied = 0")?
        .query_row([abs_key], |r| r.get(0))
        .optional()?;
    let Some(data) = data else { return Ok(()) };
    let Ok(m) = serde_json::from_str::<crate::legacy::LegacyMeta>(&data) else { return Ok(()) };
    c.prepare_cached(
        "UPDATE assets SET favorite = ?, notes = ?, source = ?, license = ?, attribution = ?, use_count = ?, last_used_at = ?,
         display_name = ?, mood = ? WHERE id = ?",
    )?
    .execute(params![m.favorite as i64, m.notes, m.source, m.license, m.attribution, m.use_count, m.last_used_at, m.display_name, m.mood, id])?;
    for t in &m.tags {
        let tid = tag_id(c, t)?;
        c.prepare_cached("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?, ?)")?.execute(params![id, tid])?;
    }
    for col in &m.collections {
        c.prepare_cached("INSERT OR IGNORE INTO collections (name, created_at) VALUES (?, ?)")?.execute(params![col, db::now_ms()])?;
        let cid: i64 = c.prepare_cached("SELECT id FROM collections WHERE name = ?")?.query_row([col], |r| r.get(0))?;
        c.prepare_cached(
            "INSERT OR IGNORE INTO collection_items (collection_id, asset_id, position)
             VALUES (?1, ?2, (SELECT COALESCE(MAX(position), 0) + 1 FROM collection_items WHERE collection_id = ?1))",
        )?
        .execute(params![cid, id])?;
    }
    c.prepare_cached("UPDATE legacy_meta SET applied = 1 WHERE path_key = ?")?.execute([abs_key])?;
    Ok(())
}

pub(crate) fn tag_id(c: &Connection, name: &str) -> Result<i64> {
    let name = name.trim();
    c.prepare_cached("INSERT OR IGNORE INTO tags (name) VALUES (?)")?.execute([name])?;
    Ok(c.prepare_cached("SELECT id FROM tags WHERE name = ?")?.query_row([name], |r| r.get(0))?)
}
