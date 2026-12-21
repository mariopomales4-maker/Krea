//! Consultas paginadas (la interfaz nunca recibe la biblioteca entera) y edición de metadatos.

use crate::classify;
use crate::db;
use crate::error::{Error, Result};
use crate::index;
use crate::library::{ChangeSet, Library};
use crate::paths;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    #[default]
    All,
    Favorites,
    Recent,
    Missing,
    Duplicates,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Sort {
    #[default]
    Name,
    Added,
    Modified,
    Size,
    Duration,
    Used,
    Kind,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub view: View,
    pub root_id: Option<i64>,
    pub folder_id: Option<i64>,
    pub recursive: bool,
    pub text: String,
    pub kinds: Vec<String>,
    pub tag: Option<String>,
    pub collection_id: Option<i64>,
    pub min_duration: Option<f64>,
    pub max_duration: Option<f64>,
    pub min_width: Option<i64>,
    /// Lado corto mínimo (filtro de resolución de Krea 1.x: 720, 1080, 2160).
    pub min_short_side: Option<i64>,
    /// Añadidos en los últimos N días.
    pub added_within_days: Option<i64>,
    /// Varias carpetas (con su contenido): secciones de la barra lateral.
    pub folder_ids: Option<Vec<i64>>,
    pub has_alpha: Option<bool>,
    pub sort: Sort,
    pub desc: bool,
    /// Conjunto concreto de recursos (por ejemplo, resultados de una búsqueda con Claude).
    pub ids: Option<Vec<i64>>,
}

/// Fila ligera para la cuadrícula.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRow {
    pub id: i64,
    pub name: String,
    pub file_name: String,
    pub ext: String,
    pub kind: String,
    pub size: i64,
    pub mtime: i64,
    pub duration: Option<f64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub favorite: bool,
    pub has_alpha: bool,
    pub missing: bool,
    pub folder_id: i64,
    pub thumb: Option<String>,
    pub thumb_state: i64,
}

/// Ficha completa del panel derecho.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDetail {
    #[serde(flatten)]
    pub row: AssetRow,
    pub path: String,
    pub root_id: i64,
    pub folder_name: String,
    pub folder_rel: String,
    pub display_name: Option<String>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub has_audio: bool,
    pub meta_state: i64,
    pub meta_error: Option<String>,
    pub thumb_rev: i64,
    pub notes: String,
    pub source: String,
    pub license: String,
    pub attribution: String,
    pub material_key: Option<String>,
    pub map_role: Option<String>,
    pub mood: Option<String>,
    pub added_at: i64,
    pub last_used_at: Option<i64>,
    pub use_count: i64,
    pub tags: Vec<String>,
    pub collections: Vec<i64>,
    pub chroma: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub id: i64,
    pub root_id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub rel: String,
    pub color: Option<String>,
    pub chroma: bool,
    pub sort: Option<i64>,
    pub files: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub id: i64,
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionInfo {
    pub id: i64,
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub all: i64,
    pub favorites: i64,
    pub recent: i64,
    pub missing: i64,
    pub duplicates: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssetPatch {
    pub display_name: Option<String>,
    pub favorite: Option<bool>,
    pub notes: Option<String>,
    pub source: Option<String>,
    pub license: Option<String>,
    pub attribution: Option<String>,
}

const ROW_COLS: &str = "a.id, COALESCE(a.display_name, a.file_name), a.file_name, a.ext, a.kind, a.size, a.mtime_ms, a.duration, a.width, a.height,
                        a.favorite, a.has_alpha, a.missing, a.folder_id, a.thumb_state, a.thumb_rev";

/// Texto de búsqueda → consulta FTS5: cada palabra por prefijo y todas obligatorias.
pub fn fts_query(text: &str) -> Option<String> {
    let norm = classify::normalize_for_search(text);
    let toks: Vec<String> = norm
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .take(10)
        .map(|t| format!("\"{t}\"*"))
        .collect();
    if toks.is_empty() {
        None
    } else {
        Some(toks.join(" "))
    }
}

impl Library {
    fn row_from(&self, r: &rusqlite::Row) -> rusqlite::Result<AssetRow> {
        let id: i64 = r.get(0)?;
        let thumb_state: i64 = r.get(14)?;
        let rev: i64 = r.get(15)?;
        let name: String = r.get(1)?;
        let file_name: String = r.get(2)?;
        let name = if name == file_name { classify::display_name(&file_name) } else { name };
        Ok(AssetRow {
            id,
            name,
            file_name,
            ext: r.get(3)?,
            kind: r.get(4)?,
            size: r.get(5)?,
            mtime: r.get(6)?,
            duration: r.get(7)?,
            width: r.get(8)?,
            height: r.get(9)?,
            favorite: r.get::<_, i64>(10)? != 0,
            has_alpha: r.get::<_, i64>(11)? != 0,
            missing: r.get::<_, i64>(12)? != 0,
            folder_id: r.get(13)?,
            thumb: match thumb_state {
                1 => Some(self.thumb_path(id, rev, false).display().to_string()),
                2 => Some(self.thumb_path(id, rev, true).display().to_string()),
                _ => None,
            },
            thumb_state,
        })
    }

    fn build_where(&self, c: &Connection, q: &Query) -> Result<(String, String, Vec<Value>)> {
        let mut join = String::new();
        let mut w: Vec<String> = Vec::new();
        let mut p: Vec<Value> = Vec::new();
        match q.view {
            View::Missing => w.push("a.missing = 1".into()),
            _ => w.push("a.missing = 0".into()),
        }
        match q.view {
            View::Favorites => w.push("a.favorite = 1".into()),
            View::Recent => w.push("a.last_used_at IS NOT NULL".into()),
            View::Duplicates => w.push(
                "a.quick_hash IN (SELECT quick_hash FROM assets WHERE quick_hash IS NOT NULL AND missing = 0 GROUP BY quick_hash HAVING count(*) > 1)".into(),
            ),
            _ => {}
        }
        if let Some(fid) = q.folder_id {
            let (root_id, rel_key): (i64, String) = c
                .query_row("SELECT root_id, rel_key FROM folders WHERE id = ?", [fid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
                .ok_or_else(|| Error::Invalid("Esa carpeta ya no existe.".into()))?;
            if q.recursive {
                w.push("a.root_id = ?".into());
                p.push(root_id.into());
                if !rel_key.is_empty() {
                    let (lo, hi) = paths::subtree_bounds(&rel_key);
                    w.push("a.rel_key >= ? AND a.rel_key < ?".into());
                    p.push(lo.into());
                    p.push(hi.into());
                }
            } else {
                w.push("a.folder_id = ?".into());
                p.push(fid.into());
            }
        } else if let Some(rid) = q.root_id {
            w.push("a.root_id = ?".into());
            p.push(rid.into());
        }
        if let Some(f) = fts_query(&q.text) {
            join.push_str(" JOIN assets_fts ON assets_fts.rowid = a.id");
            w.push("assets_fts MATCH ?".into());
            p.push(f.into());
        }
        if !q.kinds.is_empty() {
            w.push(format!("a.kind IN ({})", vec!["?"; q.kinds.len()].join(",")));
            p.extend(q.kinds.iter().map(|k| Value::from(k.clone())));
        }
        if let Some(t) = &q.tag {
            w.push("EXISTS (SELECT 1 FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = a.id AND t.name = ? COLLATE NOCASE)".into());
            p.push(t.clone().into());
        }
        if let Some(cid) = q.collection_id {
            w.push("EXISTS (SELECT 1 FROM collection_items ci WHERE ci.asset_id = a.id AND ci.collection_id = ?)".into());
            p.push(cid.into());
        }
        if let Some(v) = q.min_duration {
            w.push("a.duration >= ?".into());
            p.push(v.into());
        }
        if let Some(v) = q.max_duration {
            w.push("a.duration <= ?".into());
            p.push(v.into());
        }
        if let Some(v) = q.min_width {
            w.push("MAX(COALESCE(a.width, 0), COALESCE(a.height, 0)) >= ?".into());
            p.push(v.into());
        }
        if let Some(v) = q.min_short_side {
            w.push("MIN(COALESCE(a.width, 0), COALESCE(a.height, 0)) >= ?".into());
            p.push(v.into());
        }
        if let Some(days) = q.added_within_days {
            w.push("a.added_at >= ?".into());
            p.push((db::now_ms() - days * 86_400_000).into());
        }
        if let Some(fids) = &q.folder_ids {
            let mut ors = Vec::new();
            for fid in fids {
                let f: Option<(i64, String)> = c.query_row("SELECT root_id, rel_key FROM folders WHERE id = ?", [fid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
                if let Some((root_id, rk)) = f {
                    if rk.is_empty() {
                        ors.push("a.root_id = ?".to_string());
                        p.push(root_id.into());
                    } else {
                        let (lo, hi) = paths::subtree_bounds(&rk);
                        ors.push("(a.root_id = ? AND (a.folder_id = ? OR (a.rel_key >= ? AND a.rel_key < ?)))".to_string());
                        p.extend([root_id.into(), (*fid).into(), lo.into(), hi.into()]);
                    }
                }
            }
            w.push(if ors.is_empty() { "0".into() } else { format!("({})", ors.join(" OR ")) });
        }
        if let Some(v) = q.has_alpha {
            w.push("a.has_alpha = ?".into());
            p.push((v as i64).into());
        }
        if let Some(ids) = &q.ids {
            if ids.is_empty() {
                w.push("0".into());
            } else {
                w.push(format!("a.id IN ({})", ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",")));
            }
        }
        Ok((join, format!("WHERE {}", w.join(" AND ")), p))
    }

    fn order_by(q: &Query) -> String {
        let d = if q.desc { "DESC" } else { "ASC" };
        let mut o = match q.sort {
            Sort::Name => format!("a.name_key {d}, a.id"),
            Sort::Added => format!("a.added_at {d}, a.id {d}"),
            Sort::Modified => format!("a.mtime_ms {d}, a.id"),
            Sort::Size => format!("a.size {d}, a.id"),
            Sort::Duration => format!("a.duration IS NULL, a.duration {d}, a.id"),
            Sort::Used => format!("a.last_used_at IS NULL, a.last_used_at {d}, a.id"),
            Sort::Kind => format!("a.kind {d}, a.name_key, a.id"),
        };
        if q.view == View::Recent && q.sort == Sort::Name && !q.desc {
            o = "a.last_used_at DESC, a.id".into();
        }
        if q.view == View::Duplicates {
            o = format!("a.quick_hash, {o}");
        }
        if let (Some(cid), Sort::Name, false) = (q.collection_id, q.sort, q.desc) {
            o = format!("(SELECT position FROM collection_items ci WHERE ci.asset_id = a.id AND ci.collection_id = {cid}), a.id");
        }
        o
    }

    /// Número total de resultados (para el tamaño de la barra de desplazamiento).
    pub fn count(&self, q: &Query) -> Result<i64> {
        let c = self.r.lock();
        let (join, wh, p) = self.build_where(&c, q)?;
        let sql = format!("SELECT count(*) FROM assets a{join} {wh}");
        Ok(c.query_row(&sql, params_from_iter(p), |r| r.get(0))?)
    }

    /// Una página de resultados.
    pub fn page(&self, q: &Query, offset: i64, limit: i64) -> Result<Vec<AssetRow>> {
        let c = self.r.lock();
        let (join, wh, mut p) = self.build_where(&c, q)?;
        let sql = format!("SELECT {ROW_COLS} FROM assets a{join} {wh} ORDER BY {} LIMIT ? OFFSET ?", Self::order_by(q));
        p.push(limit.clamp(1, 1000).into());
        p.push(offset.max(0).into());
        let mut st = c.prepare_cached(&sql)?;
        let rows = st.query_map(params_from_iter(p), |r| self.row_from(r))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Ids de todos los resultados (para «seleccionar todo» sin traer las fichas).
    pub fn ids(&self, q: &Query, max: i64) -> Result<Vec<i64>> {
        let c = self.r.lock();
        let (join, wh, mut p) = self.build_where(&c, q)?;
        let sql = format!("SELECT a.id FROM assets a{join} {wh} ORDER BY {} LIMIT ?", Self::order_by(q));
        p.push(max.into());
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(p), |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Posición de un recurso dentro de una consulta (para desplazarse hasta él).
    pub fn index_of(&self, q: &Query, id: i64) -> Result<Option<i64>> {
        let ids = self.ids(q, 200_000)?;
        Ok(ids.iter().position(|x| *x == id).map(|i| i as i64))
    }

    pub fn rows(&self, ids: &[i64]) -> Result<Vec<AssetRow>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let c = self.r.lock();
        let list = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        let mut st = c.prepare(&format!("SELECT {ROW_COLS} FROM assets a WHERE a.id IN ({list})"))?;
        let rows = st.query_map([], |r| self.row_from(r))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn detail(&self, id: i64) -> Result<AssetDetail> {
        let c = self.r.lock();
        let row = c
            .query_row(&format!("SELECT {ROW_COLS} FROM assets a WHERE a.id = ?"), [id], |r| self.row_from(r))
            .optional()?
            .ok_or_else(|| Error::Invalid("Ese recurso ya no existe.".into()))?;
        type Extra = (i64, String, String, String, Option<String>, Option<f64>, Option<String>, Option<String>, bool, i64, Option<String>, i64, String);
        let x: Extra = c.query_row(
            "SELECT a.root_id, a.rel, f.name, f.rel, a.display_name, a.fps, a.video_codec, a.audio_codec, a.has_audio, a.meta_state, a.meta_error, a.thumb_rev, a.notes
             FROM assets a JOIN folders f ON f.id = a.folder_id WHERE a.id = ?",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get::<_, i64>(8)? != 0,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                ))
            },
        )?;
        type More = (String, String, String, Option<String>, Option<String>, Option<String>, i64, Option<i64>, i64, bool);
        let m: More = c.query_row(
            "SELECT a.source, a.license, a.attribution, a.material_key, a.map_role, a.mood, a.added_at, a.last_used_at, a.use_count,
                    (SELECT chroma FROM folders f WHERE f.id = a.folder_id)
             FROM assets a WHERE a.id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get::<_, i64>(9)? != 0)),
        )?;
        let tags: Vec<String> = c
            .prepare_cached("SELECT t.name FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = ? ORDER BY t.name COLLATE NOCASE")?
            .query_map([id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let collections: Vec<i64> =
            c.prepare_cached("SELECT collection_id FROM collection_items WHERE asset_id = ?")?.query_map([id], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        let path = paths::abs_of(&self.root(x.0)?.path, &x.1).display().to_string();
        // Las carpetas «chroma» de 1.5 y cualquier carpeta llamada Green Screen activan el chroma.
        let chroma = m.9 || classify::normalize_for_search(&x.3).contains("green screen");
        Ok(AssetDetail {
            row,
            path,
            root_id: x.0,
            folder_name: x.2,
            folder_rel: x.3,
            display_name: x.4,
            fps: x.5,
            video_codec: x.6,
            audio_codec: x.7,
            has_audio: x.8,
            meta_state: x.9,
            meta_error: x.10,
            thumb_rev: x.11,
            notes: x.12,
            source: m.0,
            license: m.1,
            attribution: m.2,
            material_key: m.3,
            map_role: m.4,
            mood: m.5,
            added_at: m.6,
            last_used_at: m.7,
            use_count: m.8,
            tags,
            collections,
            chroma,
        })
    }

    /// Mapas del mismo material (basecolor, normal…), en orden de función.
    pub fn material(&self, key: &str) -> Result<Vec<AssetRow>> {
        let c = self.r.lock();
        let mut st = c.prepare_cached(&format!("SELECT {ROW_COLS}, a.map_role FROM assets a WHERE a.material_key = ? AND a.missing = 0"))?;
        let mut rows: Vec<(AssetRow, String)> = st
            .query_map([key], |r| Ok((self.row_from(r)?, r.get::<_, Option<String>>(16)?.unwrap_or_default())))?
            .collect::<std::result::Result<_, _>>()?;
        const ORDER: [&str; 11] = ["basecolor", "normal", "roughness", "metallic", "ao", "displacement", "packed", "opacity", "emissive", "specular", "gloss"];
        rows.sort_by_key(|(_, role)| ORDER.iter().position(|o| o == role).unwrap_or(99));
        Ok(rows.into_iter().map(|(r, _)| r).collect())
    }

    pub fn folders(&self) -> Result<Vec<FolderInfo>> {
        let c = self.r.lock();
        let mut counts = std::collections::HashMap::new();
        {
            let mut st = c.prepare_cached("SELECT folder_id, count(*) FROM assets WHERE missing = 0 GROUP BY folder_id")?;
            for r in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
                let (f, n) = r?;
                counts.insert(f, n);
            }
        }
        let mut st = c.prepare_cached("SELECT id, root_id, parent_id, name, rel, color, chroma, sort FROM folders WHERE present = 1 ORDER BY root_id, rel_key")?;
        let rows = st.query_map([], |r| {
            let id: i64 = r.get(0)?;
            Ok(FolderInfo {
                id,
                root_id: r.get(1)?,
                parent_id: r.get(2)?,
                name: r.get(3)?,
                rel: r.get(4)?,
                color: r.get(5)?,
                chroma: r.get::<_, i64>(6)? != 0,
                sort: r.get(7)?,
                files: counts.get(&id).copied().unwrap_or(0),
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn counts(&self) -> Result<Counts> {
        let c = self.r.lock();
        Ok(c.query_row(
            "SELECT (SELECT count(*) FROM assets WHERE missing = 0),
                    (SELECT count(*) FROM assets WHERE missing = 0 AND favorite = 1),
                    (SELECT count(*) FROM assets WHERE missing = 0 AND last_used_at IS NOT NULL),
                    (SELECT count(*) FROM assets WHERE missing = 1),
                    (SELECT count(*) FROM assets WHERE missing = 0 AND quick_hash IN
                        (SELECT quick_hash FROM assets WHERE quick_hash IS NOT NULL AND missing = 0 GROUP BY quick_hash HAVING count(*) > 1))",
            [],
            |r| Ok(Counts { all: r.get(0)?, favorites: r.get(1)?, recent: r.get(2)?, missing: r.get(3)?, duplicates: r.get(4)? }),
        )?)
    }

    // ------------------------------------------------------------- edición

    fn edit(&self, f: impl FnOnce(&Connection, &mut ChangeSet) -> Result<()>) -> Result<()> {
        let mut cs = ChangeSet::default();
        {
            let mut c = self.w.lock();
            let tx = c.transaction()?;
            f(&tx, &mut cs)?;
            tx.commit()?;
        }
        self.emit(cs);
        Ok(())
    }

    fn touch_assets(c: &Connection, ids: &[i64], cs: &mut ChangeSet) -> Result<()> {
        for id in ids {
            index::fts_sync(c, *id)?;
            cs.assets.insert(*id);
            if let Some(f) = c.prepare_cached("SELECT folder_id FROM assets WHERE id = ?")?.query_row([id], |r| r.get::<_, i64>(0)).optional()? {
                cs.folders.insert(f);
            }
        }
        Ok(())
    }

    /// Calcula la huella de los recursos que tienen datos del usuario (para reconocerlos si se mueven).
    fn ensure_hash(&self, c: &Connection, id: i64) -> Result<()> {
        let (has, root_id, rel, size): (bool, i64, String, i64) = c.query_row(
            "SELECT quick_hash IS NOT NULL, root_id, rel, size FROM assets WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        if !has {
            let p = paths::abs_of(&self.root(root_id)?.path, &rel);
            if let Ok(h) = crate::hash::quick_hash(&p, size as u64) {
                c.execute("UPDATE assets SET quick_hash = ? WHERE id = ?", params![h, id])?;
            }
        }
        Ok(())
    }

    pub fn update_asset(&self, ids: &[i64], patch: &AssetPatch) -> Result<()> {
        self.edit(|c, cs| {
            for id in ids {
                if let Some(n) = &patch.display_name {
                    let n = n.trim();
                    c.execute("UPDATE assets SET display_name = NULLIF(?, '') WHERE id = ?", params![n, id])?;
                }
                if let Some(v) = patch.favorite {
                    c.execute("UPDATE assets SET favorite = ? WHERE id = ?", params![v as i64, id])?;
                }
                if let Some(v) = &patch.notes {
                    c.execute("UPDATE assets SET notes = ? WHERE id = ?", params![v, id])?;
                }
                if let Some(v) = &patch.source {
                    c.execute("UPDATE assets SET source = ? WHERE id = ?", params![v, id])?;
                }
                if let Some(v) = &patch.license {
                    c.execute("UPDATE assets SET license = ? WHERE id = ?", params![v, id])?;
                }
                if let Some(v) = &patch.attribution {
                    c.execute("UPDATE assets SET attribution = ? WHERE id = ?", params![v, id])?;
                }
                self.ensure_hash(c, *id)?;
            }
            Self::touch_assets(c, ids, cs)
        })
    }

    pub fn add_tags(&self, ids: &[i64], tags: &[String]) -> Result<()> {
        self.edit(|c, cs| {
            for t in tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
                let tid = index::tag_id(c, t)?;
                for id in ids {
                    c.execute("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?, ?)", params![id, tid])?;
                }
            }
            for id in ids {
                self.ensure_hash(c, *id)?;
            }
            Self::touch_assets(c, ids, cs)
        })
    }

    pub fn remove_tags(&self, ids: &[i64], tags: &[String]) -> Result<()> {
        self.edit(|c, cs| {
            for t in tags {
                for id in ids {
                    c.execute(
                        "DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ? COLLATE NOCASE)",
                        params![id, t],
                    )?;
                }
            }
            c.execute("DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM asset_tags WHERE tag_id = tags.id)", [])?;
            Self::touch_assets(c, ids, cs)
        })
    }

    pub fn tags(&self) -> Result<Vec<TagInfo>> {
        let c = self.r.lock();
        let mut st = c.prepare_cached(
            "SELECT t.id, t.name, count(a.id) FROM tags t LEFT JOIN asset_tags at ON at.tag_id = t.id
             LEFT JOIN assets a ON a.id = at.asset_id AND a.missing = 0 GROUP BY t.id ORDER BY t.name COLLATE NOCASE",
        )?;
        let rows = st.query_map([], |r| Ok(TagInfo { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn rename_tag(&self, id: i64, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Invalid("La etiqueta no puede estar vacía.".into()));
        }
        self.edit(|c, cs| {
            let other: Option<i64> = c.query_row("SELECT id FROM tags WHERE name = ? AND id <> ?", params![name, id], |r| r.get(0)).optional()?;
            if let Some(o) = other {
                // Fusionar con la etiqueta existente.
                c.execute("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) SELECT asset_id, ? FROM asset_tags WHERE tag_id = ?", params![o, id])?;
                c.execute("DELETE FROM tags WHERE id = ?", [id])?;
            } else {
                c.execute("UPDATE tags SET name = ? WHERE id = ?", params![name, id])?;
            }
            let ids: Vec<i64> = c
                .prepare("SELECT asset_id FROM asset_tags WHERE tag_id = ?")?
                .query_map([other.unwrap_or(id)], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            Self::touch_assets(c, &ids, cs)
        })
    }

    pub fn delete_tag(&self, id: i64) -> Result<()> {
        self.edit(|c, cs| {
            let ids: Vec<i64> = c.prepare("SELECT asset_id FROM asset_tags WHERE tag_id = ?")?.query_map([id], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            c.execute("DELETE FROM tags WHERE id = ?", [id])?;
            Self::touch_assets(c, &ids, cs)
        })
    }

    pub fn collections(&self) -> Result<Vec<CollectionInfo>> {
        let c = self.r.lock();
        let mut st = c.prepare_cached(
            "SELECT c.id, c.name, (SELECT count(*) FROM collection_items ci JOIN assets a ON a.id = ci.asset_id WHERE ci.collection_id = c.id AND a.missing = 0)
             FROM collections c ORDER BY c.name COLLATE NOCASE",
        )?;
        let rows = st.query_map([], |r| Ok(CollectionInfo { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn create_collection(&self, name: &str) -> Result<i64> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Invalid("Ponle un nombre a la colección.".into()));
        }
        let c = self.w.lock();
        c.execute("INSERT INTO collections (name, created_at) VALUES (?, ?)", params![name, db::now_ms()])
            .map_err(|_| Error::Invalid(format!("Ya existe una colección llamada «{name}».")))?;
        Ok(c.last_insert_rowid())
    }

    pub fn rename_collection(&self, id: i64, name: &str) -> Result<()> {
        let name = name.trim();
        self.w
            .lock()
            .execute("UPDATE collections SET name = ? WHERE id = ?", params![name, id])
            .map_err(|_| Error::Invalid(format!("Ya existe una colección llamada «{name}».")))?;
        Ok(())
    }

    pub fn delete_collection(&self, id: i64) -> Result<()> {
        self.w.lock().execute("DELETE FROM collections WHERE id = ?", [id])?;
        Ok(())
    }

    pub fn collection_add(&self, id: i64, assets: &[i64]) -> Result<()> {
        self.edit(|c, cs| {
            for a in assets {
                c.execute(
                    "INSERT OR IGNORE INTO collection_items (collection_id, asset_id, position)
                     VALUES (?1, ?2, (SELECT COALESCE(MAX(position), 0) + 1 FROM collection_items WHERE collection_id = ?1))",
                    params![id, a],
                )?;
                self.ensure_hash(c, *a)?;
            }
            Self::touch_assets(c, assets, cs)
        })
    }

    pub fn collection_remove(&self, id: i64, assets: &[i64]) -> Result<()> {
        self.edit(|c, cs| {
            for a in assets {
                c.execute("DELETE FROM collection_items WHERE collection_id = ? AND asset_id = ?", params![id, a])?;
            }
            Self::touch_assets(c, assets, cs)
        })
    }

    /// Se usó un recurso (se arrastró a otro programa o se abrió).
    pub fn mark_used(&self, ids: &[i64]) -> Result<()> {
        let c = self.w.lock();
        for id in ids {
            c.execute("UPDATE assets SET use_count = use_count + 1, last_used_at = ? WHERE id = ?", params![db::now_ms(), id])?;
        }
        Ok(())
    }

    pub fn set_folder_style(&self, id: i64, color: Option<String>, chroma: Option<bool>) -> Result<()> {
        self.edit(|c, cs| {
            if let Some(col) = color {
                c.execute("UPDATE folders SET color = NULLIF(?, '') WHERE id = ?", params![col, id])?;
            }
            if let Some(ch) = chroma {
                c.execute("UPDATE folders SET chroma = ? WHERE id = ?", params![ch as i64, id])?;
            }
            let root: i64 = c.query_row("SELECT root_id FROM folders WHERE id = ?", [id], |r| r.get(0))?;
            cs.tree.insert(root);
            Ok(())
        })
    }

    /// Orden personalizado de las carpetas hermanas (como el árbol arrastrable de 1.5).
    pub fn reorder_folders(&self, ordered: &[i64]) -> Result<()> {
        self.edit(|c, cs| {
            for (i, id) in ordered.iter().enumerate() {
                c.execute("UPDATE folders SET sort = ? WHERE id = ?", params![i as i64, id])?;
                if let Some(r) = c.query_row("SELECT root_id FROM folders WHERE id = ?", [id], |r| r.get::<_, i64>(0)).optional()? {
                    cs.tree.insert(r);
                }
            }
            Ok(())
        })
    }

    /// Calcula huellas de los archivos con el mismo tamaño para encontrar duplicados.
    pub fn find_duplicates(&self, progress: &dyn Fn(usize, usize)) -> Result<usize> {
        let todo: Vec<(i64, i64, String, i64)> = {
            let c = self.r.lock();
            let mut st = c.prepare(
                "SELECT id, root_id, rel, size FROM assets WHERE missing = 0 AND quick_hash IS NULL AND size > 0
                   AND size IN (SELECT size FROM assets WHERE missing = 0 AND size > 0 GROUP BY size HAVING count(*) > 1)",
            )?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let total = todo.len();
        for (i, chunk) in todo.chunks(200).enumerate() {
            let mut hashes = Vec::with_capacity(chunk.len());
            for (id, root_id, rel, size) in chunk {
                if let Ok(root) = self.root(*root_id) {
                    if let Ok(h) = crate::hash::quick_hash(&paths::abs_of(&root.path, rel), *size as u64) {
                        hashes.push((*id, h));
                    }
                }
            }
            let c = self.w.lock();
            for (id, h) in hashes {
                c.execute("UPDATE assets SET quick_hash = ? WHERE id = ?", params![h, id])?;
            }
            drop(c);
            progress((i * 200 + chunk.len()).min(total), total);
        }
        Ok(self.counts()?.duplicates as usize)
    }
}


/// Ficha con la misma forma que `Asset` de la interfaz de Krea (src/shared/types.ts).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetFull {
    pub id: i64,
    pub path: String,
    pub managed: bool,
    pub display_name: String,
    pub file_name: String,
    pub ext: String,
    pub kind: String,
    pub category_id: Option<i64>,
    pub size: i64,
    pub mtime_ms: i64,
    pub quick_hash: Option<String>,
    pub duration: Option<f64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub format: Option<String>,
    pub pix_fmt: Option<String>,
    pub has_audio: bool,
    pub has_alpha: bool,
    pub favorite: bool,
    pub notes: String,
    pub source: String,
    pub license: String,
    pub attribution: String,
    pub imported_at: i64,
    pub last_used_at: Option<i64>,
    pub use_count: i64,
    pub missing: bool,
    pub meta_status: &'static str,
    pub meta_error: Option<String>,
    pub thumb_rev: i64,
    pub has_thumb: bool,
    pub has_waveform: bool,
    pub has_proxy: bool,
    pub tags: Vec<String>,
    pub duplicate_count: i64,
    pub material_key: Option<String>,
    pub map_role: Option<String>,
    pub music_status: &'static str,
    pub music_info: Option<serde_json::Value>,
    pub category_auto: bool,
    pub mood_manual: bool,
    pub mood_auto: Option<String>,
}

impl Library {
    /// Ids del resultado completo, en orden, con los mapas de un mismo material juntos en un grupo.
    /// Es lo único que viaja entero a la interfaz (unos pocos KB incluso con 50.000 archivos).
    pub fn query_groups(&self, q: &Query, group_materials: bool) -> Result<(Vec<Vec<i64>>, usize)> {
        let c = self.r.lock();
        let (join, wh, p) = self.build_where(&c, q)?;
        let sql = format!("SELECT a.id, a.material_key FROM assets a{join} {wh} ORDER BY {}", Self::order_by(q));
        let mut st = c.prepare_cached(&sql)?;
        let mut rows = st.query(params_from_iter(p))?;
        let mut out: Vec<Vec<i64>> = Vec::new();
        let mut by_key: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut total = 0usize;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            let key: Option<String> = r.get(1)?;
            total += 1;
            match key.filter(|_| group_materials) {
                Some(k) => match by_key.get(&k) {
                    Some(&i) => out[i].push(id),
                    None => {
                        by_key.insert(k, out.len());
                        out.push(vec![id]);
                    }
                },
                None => out.push(vec![id]),
            }
        }
        Ok((out, total))
    }

    /// Fichas completas de los recursos pedidos (solo lo visible en pantalla).
    pub fn assets_full(&self, ids: &[i64]) -> Result<Vec<AssetFull>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let c = self.r.lock();
        let list = ids.iter().take(2000).map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT a.id, a.root_id, a.rel, a.display_name, a.file_name, a.ext, a.kind, a.folder_id, a.size, a.mtime_ms, a.quick_hash, a.duration,
                    a.width, a.height, a.fps, a.video_codec, a.audio_codec, a.has_audio, a.has_alpha, a.favorite, a.notes, a.source, a.license,
                    a.attribution, a.added_at, a.last_used_at, a.use_count, a.missing, a.meta_state, a.meta_error, a.thumb_rev, a.thumb_state,
                    a.material_key, a.map_role, a.mood,
                    COALESCE((SELECT group_concat(t.name, char(31)) FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = a.id), ''),
                    CASE WHEN a.quick_hash IS NULL THEN 0 ELSE (SELECT count(*) - 1 FROM assets d WHERE d.quick_hash = a.quick_hash AND d.missing = 0) END
             FROM assets a WHERE a.id IN ({list})"
        );
        let roots: std::collections::HashMap<i64, std::path::PathBuf> = self.roots().into_iter().map(|r| (r.id, r.path)).collect();
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map([], |r| {
            let root_id: i64 = r.get(1)?;
            let rel: String = r.get(2)?;
            let file_name: String = r.get(4)?;
            let display: Option<String> = r.get(3)?;
            let meta_state: i64 = r.get(28)?;
            let thumb_state: i64 = r.get(31)?;
            let tags: String = r.get(35)?;
            let mood: Option<String> = r.get(34)?;
            Ok(AssetFull {
                id: r.get(0)?,
                path: roots.get(&root_id).map(|p| paths::abs_of(p, &rel).display().to_string()).unwrap_or_default(),
                managed: false,
                display_name: display.unwrap_or_else(|| classify::display_name(&file_name)),
                file_name,
                ext: r.get(5)?,
                kind: r.get(6)?,
                category_id: r.get(7)?,
                size: r.get(8)?,
                mtime_ms: r.get(9)?,
                quick_hash: r.get(10)?,
                duration: r.get(11)?,
                width: r.get(12)?,
                height: r.get(13)?,
                fps: r.get(14)?,
                video_codec: r.get(15)?,
                audio_codec: r.get(16)?,
                format: None,
                pix_fmt: None,
                has_audio: r.get::<_, i64>(17)? != 0,
                has_alpha: r.get::<_, i64>(18)? != 0,
                favorite: r.get::<_, i64>(19)? != 0,
                notes: r.get(20)?,
                source: r.get(21)?,
                license: r.get(22)?,
                attribution: r.get(23)?,
                imported_at: r.get(24)?,
                last_used_at: r.get(25)?,
                use_count: r.get(26)?,
                missing: r.get::<_, i64>(27)? != 0,
                meta_status: match meta_state {
                    0 => "pending",
                    2 => "error",
                    _ => "ok",
                },
                meta_error: r.get(29)?,
                thumb_rev: r.get(30)?,
                has_thumb: thumb_state == 1 || thumb_state == 2,
                has_waveform: false,
                has_proxy: false,
                tags: if tags.is_empty() { Vec::new() } else { tags.split('\u{1f}').map(String::from).collect() },
                duplicate_count: r.get(36)?,
                material_key: r.get(32)?,
                map_role: r.get(33)?,
                music_status: if mood.is_some() { "done" } else { "none" },
                music_info: mood.as_ref().map(|m| serde_json::json!({ "bpm": null, "rmsDb": 0, "dynamicRangeDb": 0, "centroidHz": 0, "analyzedSeconds": 0,
                    "mood": { "value": m, "confidence": 1, "reason": "Krea 1.x" } })),
                category_auto: false,
                mood_manual: false,
                mood_auto: mood,
            })
        })?;
        let mut v: Vec<AssetFull> = rows.collect::<std::result::Result<_, _>>()?;
        // Mismo orden que se pidió.
        let pos: std::collections::HashMap<i64, usize> = ids.iter().enumerate().map(|(i, id)| (*id, i)).collect();
        v.sort_by_key(|a| pos.get(&a.id).copied().unwrap_or(usize::MAX));
        Ok(v)
    }

    /// Dimensiones o duración que la interfaz averiguó al reproducir (si FFmpeg no pudo).
    pub fn client_meta(&self, id: i64, duration: Option<f64>, width: Option<i64>, height: Option<i64>) -> Result<()> {
        self.w.lock().execute(
            "UPDATE assets SET duration = COALESCE(duration, ?), width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?",
            params![duration, width, height, id],
        )?;
        Ok(())
    }

    /// Vuelve a generar miniaturas y metadatos.
    pub fn reanalyze(&self, ids: &[i64]) -> Result<()> {
        let c = self.w.lock();
        for id in ids {
            c.execute(
                "UPDATE assets SET meta_state = CASE WHEN kind IN ('video','audio','image') THEN 0 ELSE 3 END,
                 thumb_state = CASE WHEN kind IN ('video','image') THEN 0 ELSE thumb_state END, thumb_rev = thumb_rev + 1 WHERE id = ?",
                [id],
            )?;
        }
        drop(c);
        self.wake_worker();
        Ok(())
    }

    /// Tras vaciar la caché de miniaturas: se vuelven a generar poco a poco.
    pub fn reanalyze_thumbs(&self) -> Result<()> {
        self.w.lock().execute("UPDATE assets SET thumb_state = 0, thumb_rev = thumb_rev + 1 WHERE kind IN ('video', 'image') AND missing = 0", [])?;
        self.wake_worker();
        Ok(())
    }

    /// Guarda una miniatura generada por la interfaz (modelos 3D renderizados en WebGL).
    pub fn save_thumbnail_png(&self, id: i64, png: &[u8]) -> Result<()> {
        let rev: i64 = self.r.lock().query_row("SELECT thumb_rev FROM assets WHERE id = ?", [id], |r| r.get(0))?;
        let dest = self.thumb_path(id, rev, true);
        crate::media::write_atomic(&dest, |tmp| std::fs::write(tmp, png).map_err(|e| Error::io("Guardar la miniatura", tmp, e)))?;
        self.w.lock().execute("UPDATE assets SET thumb_state = 2 WHERE id = ?", [id])?;
        let mut cs = ChangeSet::default();
        cs.assets.insert(id);
        self.emit(cs);
        Ok(())
    }

    /// Recursos desaparecidos que vuelven a estar (revisión manual).
    pub fn check_missing(&self) -> Result<i64> {
        Ok(self.r.lock().query_row("SELECT count(*) FROM assets WHERE missing = 1", [], |r| r.get(0))?)
    }

    /// Datos de la miniatura para servirla (ruta y si existe).
    pub fn thumb_file(&self, id: i64) -> Option<std::path::PathBuf> {
        let (state, rev): (i64, i64) = self.r.lock().query_row("SELECT thumb_state, thumb_rev FROM assets WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?))).ok()?;
        match state {
            1 => Some(self.thumb_path(id, rev, false)),
            2 => Some(self.thumb_path(id, rev, true)),
            _ => None,
        }
    }

    /// Carpetas «chroma» (Green Screen, Transiciones…) al estilo de Krea 1.x.
    pub fn folder_meta(&self, id: i64) -> Result<(i64, String)> {
        Ok(self.r.lock().query_row("SELECT root_id, rel FROM folders WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?)))?)
    }
}
