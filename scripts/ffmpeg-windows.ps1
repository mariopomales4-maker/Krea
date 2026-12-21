# Descarga FFmpeg y ffprobe para Windows (compilaciones de BtbN en GitHub) y los deja como «sidecars» de Tauri.
$ErrorActionPreference = 'Stop'
$url = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'
Invoke-WebRequest $url -OutFile ffmpeg.zip
Expand-Archive ffmpeg.zip -DestinationPath ffmpeg-tmp -Force
$bin = Get-ChildItem ffmpeg-tmp -Recurse -Filter ffmpeg.exe | Select-Object -First 1
New-Item -ItemType Directory -Force src-tauri/binaries | Out-Null
Copy-Item $bin.FullName src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe -Force
Copy-Item (Join-Path $bin.DirectoryName 'ffprobe.exe') src-tauri/binaries/ffprobe-x86_64-pc-windows-msvc.exe -Force
Get-ChildItem ffmpeg-tmp -Recurse -Filter LICENSE* | Select-Object -First 1 | Copy-Item -Destination src-tauri/binaries/FFMPEG-LICENSE.txt -Force
Remove-Item ffmpeg.zip, ffmpeg-tmp -Recurse -Force
& src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe -version | Select-Object -First 1
