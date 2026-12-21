//! Base de datos local (SQLite). Solo guarda metadatos: los archivos siempre viven en las
//! carpetas reales del usuario.

use crate::error::Result;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

/// Migraciones en orden. Nunca se modifica una ya publicada: se añade una nueva al final.
const MIGRATIONS: &[&str] = &[
    // v1 — Krea 2.0
    r#"
    CREATE TABLE roots (
      id INTEGER PRIMARY KEY,
      path TEXT NOT NULL,
      path_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      watch INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE folders (
      id INTEGER PRIMARY KEY,
      root_id INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
      parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
      rel TEXT NOT NULL,
      rel_key TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT,
      chroma INTEGER NOT NULL DEFAULT 0,
      sort INTEGER,
      present INTEGER NOT NULL DEFAULT 1,
      UNIQUE (root_id, rel_key)
    );
    CREATE INDEX idx_folders_parent ON folders(parent_id);

    CREATE TABLE assets (
      id INTEGER PRIMARY KEY,
      root_id INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
      folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
      rel TEXT NOT NULL,
      rel_key TEXT NOT NULL,
      file_name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      display_name TEXT,
      ext TEXT NOT NULL,
      kind TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      file_id TEXT,
      quick_hash TEXT,
      duration REAL,
      width INTEGER,
      height INTEGER,
      fps REAL,
      video_codec TEXT,
      audio_codec TEXT,
      has_audio INTEGER NOT NULL DEFAULT 0,
      has_alpha INTEGER NOT NULL DEFAULT 0,
      meta_state INTEGER NOT NULL DEFAULT 0,
      meta_error TEXT,
      thumb_state INTEGER NOT NULL DEFAULT 0,
      thumb_rev INTEGER NOT NULL DEFAULT 0,
      favorite INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      license TEXT NOT NULL DEFAULT '',
      attribution TEXT NOT NULL DEFAULT '',
      material_key TEXT,
      map_role TEXT,
      mood TEXT,
      added_at INTEGER NOT NULL,
      last_used_at INTEGER,
      use_count INTEGER NOT NULL DEFAULT 0,
      missing INTEGER NOT NULL DEFAULT 0,
      gone_at INTEGER,
      UNIQUE (root_id, rel_key)
    );
    CREATE INDEX idx_assets_folder ON assets(folder_id, name_key);
    CREATE INDEX idx_assets_kind ON assets(kind);
    CREATE INDEX idx_assets_added ON assets(added_at);
    CREATE INDEX idx_assets_used ON assets(last_used_at) WHERE last_used_at IS NOT NULL;
    CREATE INDEX idx_assets_fav ON assets(favorite) WHERE favorite = 1;
    CREATE INDEX idx_assets_gone ON assets(name_key, size) WHERE missing = 1;
    CREATE INDEX idx_assets_name ON assets(name_key);
    CREATE INDEX idx_assets_size ON assets(size);
    CREATE INDEX idx_assets_hash ON assets(quick_hash) WHERE quick_hash IS NOT NULL;
    CREATE INDEX idx_assets_material ON assets(material_key) WHERE material_key IS NOT NULL;
    CREATE INDEX idx_assets_work ON assets(id) WHERE missing = 0 AND (meta_state = 0 OR thumb_state = 0);

    CREATE VIRTUAL TABLE assets_fts USING fts5(
      name, words, tags, folder, notes,
      tokenize = "unicode61 remove_diacritics 2",
      prefix = '1 2 3'
    );

    CREATE TRIGGER assets_fts_delete AFTER DELETE ON assets BEGIN
      DELETE FROM assets_fts WHERE rowid = old.id;
    END;

    CREATE TABLE tags (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE
    );
    CREATE TABLE asset_tags (
      asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (asset_id, tag_id)
    );
    CREATE INDEX idx_asset_tags_tag ON asset_tags(tag_id);

    CREATE TABLE collections (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE collection_items (
      collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
      asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (collection_id, asset_id)
    );
    CREATE INDEX idx_collection_items_asset ON collection_items(asset_id);

    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Diario de operaciones de archivos (recuperación tras cortes) y grupos para «Deshacer».
    CREATE TABLE op_groups (
      id INTEGER PRIMARY KEY,
      label TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE ops (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL REFERENCES op_groups(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      src TEXT NOT NULL,
      dst TEXT NOT NULL DEFAULT '',
      tmp TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL,
      error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_ops_group ON ops(group_id);
    CREATE INDEX idx_ops_pending ON ops(state) WHERE state NOT IN ('done', 'failed', 'undone', 'skipped');

    -- Metadatos traídos de Krea 1.5, por ruta absoluta; se aplican cuando el archivo aparece.
    CREATE TABLE legacy_meta (
      path_key TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      applied INTEGER NOT NULL DEFAULT 0
    );
    "#,
];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

fn pragmas(c: &Connection, readonly: bool) -> Result<()> {
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    // Caché de páginas acotada (4 MB por conexión) para que la RAM no crezca con la biblioteca.
    c.pragma_update(None, "cache_size", -4000)?;
    c.pragma_update(None, "temp_store", "FILE")?;
    if !readonly {
        c.pragma_update(None, "journal_mode", "WAL")?;
        c.pragma_update(None, "synchronous", "NORMAL")?;
        c.pragma_update(None, "foreign_keys", "ON")?;
        c.pragma_update(None, "journal_size_limit", 16 * 1024 * 1024)?;
    }
    Ok(())
}

/// Abre (o crea) la base de datos y aplica las migraciones pendientes.
pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| crate::Error::io("Crear la carpeta de datos", dir, e))?;
    }
    let mut c = Connection::open(path)?;
    pragmas(&c, false)?;
    migrate(&mut c)?;
    Ok(c)
}

/// Segunda conexión, solo para lecturas (la interfaz consulta sin esperar a las escrituras).
pub fn open_reader(path: &Path) -> Result<Connection> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX | OpenFlags::SQLITE_OPEN_URI)?;
    pragmas(&c, true)?;
    Ok(c)
}

/// Base de datos en memoria (pruebas).
pub fn open_memory() -> Result<Connection> {
    let mut c = Connection::open_in_memory()?;
    c.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&mut c)?;
    Ok(c)
}

pub fn version(c: &Connection) -> Result<i64> {
    Ok(c.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

fn migrate(c: &mut Connection) -> Result<()> {
    let current = version(c)?;
    if current > SCHEMA_VERSION {
        return Err(crate::Error::Invalid(format!(
            "Esta biblioteca la creó una versión más nueva de Krea (esquema {current}). Actualiza Krea para abrirla."
        )));
    }
    if current == SCHEMA_VERSION {
        return Ok(());
    }
    let tx = c.transaction()?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
    }
    let check: String = tx.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err(crate::Error::Invalid(format!("Comprobación de integridad fallida: {check}")));
    }
    tx.commit()?;
    Ok(())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn get_setting(c: &Connection, key: &str) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(c.query_row("SELECT value FROM settings WHERE key = ?", [key], |r| r.get(0)).optional()?)
}

pub fn set_setting(c: &Connection, key: &str, value: &str) -> Result<()> {
    c.execute("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrates_and_has_fts5() {
        let c = super::open_memory().unwrap();
        assert_eq!(super::version(&c).unwrap(), super::SCHEMA_VERSION);
        c.execute("INSERT INTO assets_fts (rowid, name, words, tags, folder, notes) VALUES (1, 'Explosión', 'explosion', '', '', '')", []).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM assets_fts WHERE assets_fts MATCH 'explo*'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
    }
}
