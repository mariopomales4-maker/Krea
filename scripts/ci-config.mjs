// Ajusta tauri.conf.json en GitHub Actions: la dirección de las actualizaciones apunta al repositorio
// donde se compila, y si no hay clave de firma se compila igual pero sin paquetes de actualización.
import fs from 'node:fs';
const file = 'src-tauri/tauri.conf.json';
const c = JSON.parse(fs.readFileSync(file, 'utf8'));
const repo = process.env.GITHUB_REPOSITORY;
if (repo) c.plugins.updater.endpoints = [`https://github.com/${repo}/releases/latest/download/latest.json`];
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  c.bundle.createUpdaterArtifacts = false;
  console.log('::warning::Falta el secreto TAURI_SIGNING_PRIVATE_KEY: se compila sin paquetes de actualización firmados.');
}
const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : '';
if (tag && /^v\d+\.\d+\.\d+/.test(tag)) {
  const v = tag.slice(1);
  if (v !== c.version) {
    console.log(`::error::La etiqueta ${tag} no coincide con la versión ${c.version} de tauri.conf.json. Actualiza la versión antes de publicar.`);
    process.exit(1);
  }
}
fs.writeFileSync(file, JSON.stringify(c, null, 2));
