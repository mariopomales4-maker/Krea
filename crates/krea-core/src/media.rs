//! Metadatos y miniaturas. Imágenes: decodificación en Rust (crate `image`), solo la cabecera
//! para medidas. Vídeo y audio: FFmpeg/ffprobe incluidos con Krea, lanzados con prioridad baja
//! y sin ventana. Nada se carga entero en memoria: los vídeos se leen por FFmpeg y del audio
//! solo se guardan los picos de la forma de onda.

use crate::error::{Error, Result};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Lado mayor de las miniaturas (px). Suficiente para la cuadrícula en pantallas 4K.
pub const THUMB_SIZE: u32 = 320;
/// Imágenes con más píxeles que esto se miniaturizan con FFmpeg (no se decodifican en Krea).
const MAX_DECODE_PIXELS: u64 = 64_000_000;

#[derive(Debug, Clone, Default)]
pub struct Tools {
    pub ffmpeg: Option<PathBuf>,
    pub ffprobe: Option<PathBuf>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub duration: Option<f64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub has_audio: bool,
    pub has_video: bool,
    pub has_alpha: bool,
}

fn command(bin: &Path) -> Command {
    let mut c = Command::new(bin);
    c.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS: sin ventana y sin quitar CPU a la interfaz.
        c.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    c
}

/// Ejecuta un proceso con límite de tiempo y cancelación; devuelve la salida estándar.
/// Un hilo vigilante mata el proceso si se pasa de tiempo o se cancela (aunque no escriba nada).
fn run(mut cmd: Command, timeout: Duration, cancel: Option<&AtomicBool>, mut on_stdout: Option<&mut dyn FnMut(&[u8])>) -> Result<Vec<u8>> {
    use std::sync::atomic::AtomicU8;
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| Error::Media(format!("No se pudo ejecutar FFmpeg: {e}")))?;
    let mut stdout = child.stdout.take().expect("stdout");
    let mut stderr = child.stderr.take().expect("stderr");
    let child = parking_lot::Mutex::new(child);
    let killed = AtomicU8::new(0); // 1 = tiempo agotado, 2 = cancelado
    let (done_tx, done_rx) = crossbeam_channel::bounded::<()>(1);
    std::thread::scope(|s| {
        let errs = s.spawn(move || {
            let mut v = Vec::new();
            let _ = stderr.by_ref().take(64 * 1024).read_to_end(&mut v);
            let mut sink = [0u8; 4096];
            while stderr.read(&mut sink).map(|n| n > 0).unwrap_or(false) {}
            String::from_utf8_lossy(&v).into_owned()
        });
        s.spawn(|| {
            let start = Instant::now();
            loop {
                match done_rx.recv_timeout(Duration::from_millis(100)) {
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                        let reason = if start.elapsed() > timeout {
                            1
                        } else if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
                            2
                        } else {
                            0
                        };
                        if reason != 0 {
                            killed.store(reason, Ordering::SeqCst);
                            let _ = child.lock().kill();
                            return;
                        }
                    }
                    _ => return,
                }
            }
        });
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = stdout.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            match on_stdout.as_mut() {
                Some(cb) => cb(&buf[..n]),
                None => out.extend_from_slice(&buf[..n]),
            }
        }
        let status = loop {
            match child.lock().try_wait() {
                Ok(Some(st)) => break Ok(st),
                Ok(None) => {}
                Err(e) => break Err(e),
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        let _ = done_tx.send(());
        let err_text = errs.join().unwrap_or_default();
        match killed.load(Ordering::SeqCst) {
            1 => return Err(Error::Media("FFmpeg tardó demasiado y se detuvo.".into())),
            2 => return Err(Error::Cancelled),
            _ => {}
        }
        match status {
            Ok(st) if st.success() => Ok(out),
            Ok(_) => Err(Error::Media(summarize_ffmpeg_error(&err_text))),
            Err(e) => Err(Error::Media(e.to_string())),
        }
    })
}

fn summarize_ffmpeg_error(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let important: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| {
            let l = l.to_lowercase();
            ["invalid", "error", "not found", "unsupported", "corrupt", "no such", "moov atom", "could not"].iter().any(|w| l.contains(w))
        })
        .collect();
    let pick = if important.is_empty() { &lines } else { &important };
    let s = pick.iter().rev().take(2).rev().copied().collect::<Vec<_>>().join(" · ");
    if s.to_lowercase().contains("moov atom not found") {
        return "El archivo está incompleto o dañado (moov atom no encontrado).".into();
    }
    if s.contains("Invalid data found") {
        return "Datos inválidos: el archivo parece dañado o no es un formato multimedia.".into();
    }
    if s.is_empty() {
        "FFmpeg no pudo leer el archivo.".into()
    } else {
        s.chars().take(300).collect()
    }
}

fn parse_rate(v: Option<&serde_json::Value>) -> Option<f64> {
    let s = v?.as_str()?;
    let mut it = s.split('/');
    let n: f64 = it.next()?.parse().ok()?;
    let d: f64 = it.next()?.parse().ok()?;
    if n <= 0.0 || d <= 0.0 {
        return None;
    }
    let r = n / d;
    (r > 0.0 && r < 1000.0).then(|| (r * 1000.0).round() / 1000.0)
}

/// Metadatos de vídeo/audio con ffprobe (mismo criterio que Krea 1.5, incluido el alfa de WebM).
pub fn probe(tools: &Tools, file: &Path) -> Result<Probe> {
    let bin = tools.ffprobe.as_ref().ok_or_else(|| Error::Media("ffprobe no está disponible.".into()))?;
    let mut cmd = command(bin);
    cmd.args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"]).arg(file);
    let out = run(cmd, Duration::from_secs(30), None, None)?;
    parse_probe(&out)
}

pub fn parse_probe(json: &[u8]) -> Result<Probe> {
    let v: serde_json::Value = serde_json::from_slice(json).map_err(|e| Error::Media(format!("Respuesta de ffprobe no válida: {e}")))?;
    let streams = v["streams"].as_array().cloned().unwrap_or_default();
    let video = streams.iter().find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64().unwrap_or(0) == 0);
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");
    let num = |x: &serde_json::Value| x.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| x.as_f64());
    let duration = num(&v["format"]["duration"])
        .or_else(|| video.and_then(|s| num(&s["duration"])))
        .or_else(|| audio.and_then(|s| num(&s["duration"])))
        .filter(|d| d.is_finite() && *d > 0.0)
        .map(|d| (d * 1000.0).round() / 1000.0);
    let mut width = video.and_then(|s| s["width"].as_i64());
    let mut height = video.and_then(|s| s["height"].as_i64());
    let rotate = video.and_then(|s| s["tags"]["rotate"].as_str()).and_then(|r| r.parse::<i64>().ok()).unwrap_or(0);
    if rotate.abs() % 180 == 90 {
        std::mem::swap(&mut width, &mut height);
    }
    let pix = video.and_then(|s| s["pix_fmt"].as_str()).unwrap_or("");
    let alpha_pix = ["rgba", "bgra", "argb", "abgr", "ya", "yuva", "gbrap", "pal8"].iter().any(|p| {
        pix.match_indices(p).any(|(i, _)| i == 0 || !pix.as_bytes()[i - 1].is_ascii_alphabetic())
    });
    let alpha_tag = video
        .and_then(|s| s["tags"].as_object())
        .map(|t| t.iter().any(|(k, val)| k.eq_ignore_ascii_case("alpha_mode") && val.as_str() == Some("1")))
        .unwrap_or(false);
    Ok(Probe {
        duration,
        width,
        height,
        fps: video.and_then(|s| parse_rate(s.get("avg_frame_rate")).or_else(|| parse_rate(s.get("r_frame_rate")))),
        video_codec: video.and_then(|s| s["codec_name"].as_str().map(String::from)),
        audio_codec: audio.and_then(|s| s["codec_name"].as_str().map(String::from)),
        has_audio: audio.is_some(),
        has_video: video.is_some(),
        has_alpha: alpha_pix || alpha_tag,
    })
}

/// Medidas y transparencia de una imagen leyendo solo la cabecera.
pub fn image_info(file: &Path) -> Option<(u32, u32, bool)> {
    let reader = image::ImageReader::open(file).ok()?.with_guessed_format().ok()?;
    let mut dec = reader.into_decoder().ok()?;
    use image::ImageDecoder;
    let (w, h) = dec.dimensions();
    let alpha = dec.color_type().has_alpha();
    let _ = dec.set_limits(image::Limits::default());
    Some((w, h, alpha))
}

/// Genera la miniatura de una imagen. Devuelve si es PNG (tiene alfa) o JPEG.
pub fn image_thumbnail(tools: &Tools, file: &Path, dest_base: &dyn Fn(bool) -> PathBuf) -> Result<bool> {
    let info = image_info(file);
    if let Some((w, h, alpha)) = info {
        if (w as u64) * (h as u64) <= MAX_DECODE_PIXELS {
            let reader = image::ImageReader::open(file).map_err(|e| Error::io("Leer", file, e))?.with_guessed_format().map_err(|e| Error::io("Leer", file, e))?;
            let mut reader = reader;
            let mut limits = image::Limits::default();
            limits.max_alloc = Some(512 * 1024 * 1024);
            reader.limits(limits);
            if let Ok(img) = reader.decode() {
                let t = img.thumbnail(THUMB_SIZE, THUMB_SIZE);
                drop(img);
                let dest = dest_base(alpha);
                write_atomic(&dest, |tmp| {
                    if alpha {
                        t.to_rgba8().save_with_format(tmp, image::ImageFormat::Png).map_err(|e| Error::Media(e.to_string()))
                    } else {
                        let rgb = t.to_rgb8();
                        let f = std::fs::File::create(tmp).map_err(|e| Error::io("Crear", tmp, e))?;
                        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(std::io::BufWriter::new(f), 82);
                        enc.encode_image(&rgb).map_err(|e| Error::Media(e.to_string()))
                    }
                })?;
                return Ok(alpha);
            }
        }
    }
    // Formatos que `image` no abre (PSD, EXR, DDS, HEIC…) o enormes: FFmpeg.
    let alpha = info.map(|i| i.2).unwrap_or(true);
    ffmpeg_frame(tools, file, None, alpha, &dest_base(alpha))?;
    Ok(alpha)
}

/// Un fotograma con FFmpeg, escalado a `THUMB_SIZE`.
pub fn ffmpeg_frame(tools: &Tools, file: &Path, at: Option<f64>, png: bool, dest: &Path) -> Result<()> {
    let bin = tools.ffmpeg.as_ref().ok_or_else(|| Error::Media("FFmpeg no está disponible.".into()))?;
    write_atomic(dest, |tmp| {
        let mut cmd = command(bin);
        cmd.args(["-hide_banner", "-loglevel", "error", "-y"]);
        if let Some(t) = at {
            cmd.args(["-ss", &format!("{t:.2}")]);
        }
        cmd.arg("-i").arg(file);
        let scale = format!("scale='min({s},iw)':'min({s},ih)':force_original_aspect_ratio=decrease:flags=bilinear", s = THUMB_SIZE);
        cmd.args(["-frames:v", "1", "-an", "-vf", &scale]);
        if png {
            cmd.args(["-f", "image2", "-c:v", "png"]);
        } else {
            cmd.args(["-f", "image2", "-c:v", "mjpeg", "-q:v", "5"]);
        }
        cmd.arg(tmp);
        run(cmd, Duration::from_secs(60), None, None)?;
        let size = std::fs::metadata(tmp).map(|m| m.len()).unwrap_or(0);
        if size == 0 {
            return Err(Error::Media("FFmpeg no generó la miniatura.".into()));
        }
        Ok(())
    })
}

/// Miniatura de vídeo: un fotograma cerca del principio (como en Krea 1.5).
pub fn video_thumbnail(tools: &Tools, file: &Path, duration: Option<f64>, alpha: bool, dest: &Path) -> Result<()> {
    let at = match duration {
        Some(d) if d > 2.0 => Some((d * 0.1).min(1.5)),
        _ => None,
    };
    match ffmpeg_frame(tools, file, at, alpha, dest) {
        Ok(()) => Ok(()),
        // Algunos archivos fallan al saltar con -ss: se intenta desde el principio.
        Err(_) if at.is_some() => ffmpeg_frame(tools, file, None, alpha, dest),
        Err(e) => Err(e),
    }
}

/// Picos de la forma de onda (0..1), leyendo el audio en flujo a 4 kHz mono.
pub fn waveform(tools: &Tools, file: &Path, buckets: usize, cancel: &AtomicBool) -> Result<Vec<f32>> {
    let bin = tools.ffmpeg.as_ref().ok_or_else(|| Error::Media("FFmpeg no está disponible.".into()))?;
    let mut cmd = command(bin);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"]).arg(file).args(["-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-acodec", "pcm_s16le", "-"]);
    const GROUP: usize = 100;
    let mut coarse: Vec<u16> = Vec::new();
    let (mut acc, mut n, mut carry): (u16, usize, Option<u8>) = (0, 0, None);
    let mut cb = |chunk: &[u8]| {
        let mut i = 0;
        if let Some(lo) = carry.take() {
            if let Some(&hi) = chunk.first() {
                let s = i16::from_le_bytes([lo, hi]).unsigned_abs();
                acc = acc.max(s);
                n += 1;
                i = 1;
            }
        }
        while i + 1 < chunk.len() {
            let s = i16::from_le_bytes([chunk[i], chunk[i + 1]]).unsigned_abs();
            acc = acc.max(s);
            n += 1;
            if n == GROUP {
                coarse.push(acc);
                acc = 0;
                n = 0;
            }
            i += 2;
        }
        if i < chunk.len() {
            carry = Some(chunk[i]);
        }
    };
    run(cmd, Duration::from_secs(180), Some(cancel), Some(&mut cb))?;
    if n > 0 {
        coarse.push(acc);
    }
    if coarse.is_empty() {
        return Err(Error::Media("El archivo no contiene audio decodificable.".into()));
    }
    let b = buckets.min(coarse.len()).max(1);
    let per = coarse.len() as f64 / b as f64;
    let mut peaks: Vec<f32> = (0..b)
        .map(|i| {
            let s = (i as f64 * per).floor() as usize;
            let e = (((i + 1) as f64 * per).floor() as usize).clamp(s + 1, coarse.len());
            coarse[s..e].iter().copied().max().unwrap_or(0) as f32
        })
        .collect();
    let max = peaks.iter().copied().fold(1.0f32, f32::max);
    for p in &mut peaks {
        *p = ((*p / max) * 1000.0).round() / 1000.0;
    }
    Ok(peaks)
}

/// Vista previa compatible para formatos que el visor no reproduce (MKV, AVI, ProRes…).
pub fn make_proxy(tools: &Tools, file: &Path, dest: &Path, duration: Option<f64>, alpha: bool, audio_only: bool, progress: &dyn Fn(f64), cancel: &AtomicBool) -> Result<()> {
    let bin = tools.ffmpeg.as_ref().ok_or_else(|| Error::Media("FFmpeg no está disponible.".into()))?;
    write_atomic(dest, |tmp| {
        let mut cmd = command(bin);
        cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(file);
        if audio_only {
            cmd.args(["-vn", "-map", "0:a:0", "-c:a", "aac", "-b:a", "160k"]);
        } else if alpha {
            cmd.args([
                "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=-2:'min(720,ih)',format=yuva420p", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0",
                "-deadline", "realtime", "-cpu-used", "5", "-row-mt", "1", "-b:v", "0", "-crf", "32", "-c:a", "libopus", "-b:a", "128k",
            ]);
        } else {
            cmd.args([
                "-map", "0:v:0?", "-map", "0:a:0?", "-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            ]);
        }
        cmd.args(["-progress", "pipe:1", "-nostats", "-f", if alpha && !audio_only { "webm" } else { "mp4" }]).arg(tmp);
        let mut pending = String::new();
        let mut cb = |chunk: &[u8]| {
            pending.push_str(&String::from_utf8_lossy(chunk));
            while let Some(i) = pending.find('\n') {
                let line: String = pending.drain(..=i).collect();
                if let Some(v) = line.trim().strip_prefix("out_time_ms=") {
                    if let (Ok(us), Some(d)) = (v.parse::<f64>(), duration) {
                        progress((us / 1e6 / d).clamp(0.0, 1.0));
                    }
                }
            }
        };
        run(cmd, Duration::from_secs(3600), Some(cancel), Some(&mut cb)).map(|_| ())
    })
}

/// Escribe en un temporal y lo renombra al final: nunca quedan miniaturas a medias.
pub fn write_atomic(dest: &Path, produce: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    if let Some(d) = dest.parent() {
        std::fs::create_dir_all(d).map_err(|e| Error::io("Crear la caché", d, e))?;
    }
    let ext = dest.extension().and_then(|e| e.to_str()).unwrap_or("tmp");
    let tmp = dest.with_extension(format!("{}.tmp.{ext}", std::process::id()));
    let r = produce(&tmp).and_then(|_| {
        let _ = std::fs::remove_file(dest);
        std::fs::rename(&tmp, dest).map_err(|e| Error::io("Guardar", dest, e))
    });
    let _ = std::fs::remove_file(&tmp);
    r
}

/// Comprueba que una herramienta funciona y devuelve su versión.
pub fn tool_version(bin: &Path) -> Option<String> {
    let mut cmd = command(bin);
    cmd.arg("-version");
    run(cmd, Duration::from_secs(10), None, None).ok().map(|o| String::from_utf8_lossy(&o).lines().next().unwrap_or("").to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn probe_parsing() {
        let json = br#"{"streams":[{"codec_type":"video","codec_name":"vp9","width":1920,"height":1080,"pix_fmt":"yuv420p","avg_frame_rate":"30000/1001","tags":{"ALPHA_MODE":"1"}},
                        {"codec_type":"audio","codec_name":"opus"}],"format":{"duration":"12.3456"}}"#;
        let p = super::parse_probe(json).unwrap();
        assert_eq!(p.width, Some(1920));
        assert!(p.has_alpha && p.has_audio);
        assert_eq!(p.duration, Some(12.346));
        assert_eq!(p.fps, Some(29.97));
        let json = br#"{"streams":[{"codec_type":"video","codec_name":"h264","width":100,"height":50,"pix_fmt":"yuv420p","avg_frame_rate":"25/1","tags":{"rotate":"90"}}],"format":{}}"#;
        let p = super::parse_probe(json).unwrap();
        assert_eq!((p.width, p.height), (Some(50), Some(100)));
        assert!(!p.has_alpha);
    }
}
