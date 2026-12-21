-- Esquema real de Krea 1.5 (migraciones v1..v6 extraídas de la app compilada) para pruebas de migración.
-- v1
CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL DEFAULT '#e11d2e',
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE assets (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE,
    managed INTEGER NOT NULL DEFAULT 0,
    display_name TEXT NOT NULL,
    file_name TEXT NOT NULL,
    ext TEXT NOT NULL,
    kind TEXT NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mtime_ms INTEGER NOT NULL DEFAULT 0,
    quick_hash TEXT,
    duration REAL,
    width INTEGER,
    height INTEGER,
    fps REAL,
    video_codec TEXT,
    audio_codec TEXT,
    format TEXT,
    pix_fmt TEXT,
    has_audio INTEGER NOT NULL DEFAULT 0,
    has_alpha INTEGER NOT NULL DEFAULT 0,
    favorite INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL DEFAULT '',
    attribution TEXT NOT NULL DEFAULT '',
    imported_at INTEGER NOT NULL,
    last_used_at INTEGER,
    use_count INTEGER NOT NULL DEFAULT 0,
    missing INTEGER NOT NULL DEFAULT 0,
    meta_status TEXT NOT NULL DEFAULT 'pending',
    meta_error TEXT,
    thumb_rev INTEGER NOT NULL DEFAULT 0,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    has_waveform INTEGER NOT NULL DEFAULT 0,
    has_proxy INTEGER NOT NULL DEFAULT 0,
    search_text TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_assets_hash ON assets(quick_hash, size);
  CREATE INDEX idx_assets_kind ON assets(kind);
  CREATE INDEX idx_assets_category ON assets(category_id);
  CREATE INDEX idx_assets_imported ON assets(imported_at);
  CREATE INDEX idx_assets_used ON assets(last_used_at);
  CREATE INDEX idx_assets_meta ON assets(meta_status);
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
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
INSERT INTO categories (name,color,sort) VALUES ('Green Screen','#22c55e',0),('Efectos de sonido','#f59e0b',1),('Música','#a855f7',3),('Otros','#9ca3af',11);
-- v2
ALTER TABLE categories ADD COLUMN section TEXT NOT NULL DEFAULT 'media';
  ALTER TABLE categories ADD COLUMN chroma INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE assets ADD COLUMN material_key TEXT;
  ALTER TABLE assets ADD COLUMN map_role TEXT;
  CREATE INDEX idx_assets_material ON assets(material_key);
-- v3
CREATE TABLE categories_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE,
    color TEXT NOT NULL DEFAULT '#e11d2e',
    sort INTEGER NOT NULL DEFAULT 0,
    section TEXT NOT NULL DEFAULT 'media',
    chroma INTEGER NOT NULL DEFAULT 0,
    parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL
  );
  INSERT INTO categories_new (id, name, color, sort, section, chroma, parent_id)
    SELECT id, name, color, sort, section, chroma, NULL FROM categories;
  DROP TABLE categories;
  ALTER TABLE categories_new RENAME TO categories;
  CREATE UNIQUE INDEX idx_categories_unique ON categories(COALESCE(parent_id, 0), name COLLATE NOCASE);
  CREATE INDEX idx_categories_parent ON categories(parent_id);
-- v4
ALTER TABLE assets ADD COLUMN music_status TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE assets ADD COLUMN music_info TEXT;
  CREATE TABLE asset_suggestions (
    id INTEGER PRIMARY KEY,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    source TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'suggested',
    created_at INTEGER NOT NULL,
    UNIQUE (asset_id, kind, value)
  );
  CREATE INDEX idx_suggestions_asset ON asset_suggestions(asset_id);
-- v5
ALTER TABLE assets ADD COLUMN category_auto INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE assets ADD COLUMN mood_manual INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE assets ADD COLUMN mood_auto TEXT;
  ALTER TABLE assets ADD COLUMN organize_pending INTEGER NOT NULL DEFAULT 0;
-- v6
CREATE TABLE library_roots (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE,
    added_at INTEGER NOT NULL,
    import_new INTEGER -- 1 = añadir archivos nuevos; 0 = solo seguir los ya importados; NULL = decidir en el primer escaneo
  );
  CREATE TABLE metadata_backups (
    id INTEGER PRIMARY KEY,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    backup_path TEXT NOT NULL,
    original_path TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_metabackups_asset ON metadata_backups(asset_id);
PRAGMA user_version = 6;
