# Prueba real del arrastre en Windows (GitHub Actions, escritorio de verdad, ratón simulado):
#  1. Arrastrar un recurso de Krea a OTRO programa (una ventana que hace de Premiere) → recibe el archivo.
#  2. Arrastrar un recurso a una carpeta de la barra lateral → el archivo se mueve en el disco.
#  3. Arrastrar una carpeta de la barra lateral dentro de otra → la carpeta se mueve en el disco.
# Trabaja solo en C:\e2e (carpeta temporal de la máquina de pruebas).
param(
  [string]$Exe = "target/release/krea.exe"
)
$ErrorActionPreference = 'Stop'
$out = Join-Path $PWD 'e2e-out'
New-Item -ItemType Directory -Force $out | Out-Null
$root = 'C:\e2e'
$pack = "$root\Pack"
Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$pack\A\Sub", "$pack\B" | Out-Null
$png = [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==')
[IO.File]::WriteAllBytes("$pack\A\clip_a.png", $png)
[IO.File]::WriteAllBytes("$pack\A\Sub\clip_sub.png", [byte[]]($png + 1))
[IO.File]::WriteAllBytes("$pack\B\clip_b.png", [byte[]]($png + 2))

# Biblioteca de prueba con la carpeta «Pack» añadida tal cual.
cargo run --release -q -p krea-core --example addroot -- "$env:APPDATA\Krea\v2" "$env:LOCALAPPDATA\Krea\cache2" $pack
if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar la biblioteca de prueba' }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  public static void MoveTo(int x, int y) {
    int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
    mouse_event(0x8001, x * 65535 / (w - 1), y * 65535 / (h - 1), 0, UIntPtr.Zero); // MOVE | ABSOLUTE
  }
  public static void Down() { mouse_event(0x2, 0, 0, 0, UIntPtr.Zero); }
  public static void Up() { mouse_event(0x4, 0, 0, 0, UIntPtr.Zero); }
}
'@
Add-Type -AssemblyName System.Drawing
function Drag([int]$x1, [int]$y1, [int]$x2, [int]$y2) {
  [void][W]::SetCursorPos($x1, $y1); [W]::MoveTo($x1, $y1); Start-Sleep -Milliseconds 200
  [W]::Down(); Start-Sleep -Milliseconds 150
  for ($i = 1; $i -le 8; $i++) { [W]::MoveTo($x1 + $i * 2, $y1 + $i); Start-Sleep -Milliseconds 40 }
  Start-Sleep -Milliseconds 700 # Krea pide las rutas e inicia el arrastre del sistema
  $n = 40
  for ($i = 1; $i -le $n; $i++) {
    [W]::MoveTo([int]($x1 + 16 + ($x2 - $x1 - 16) * $i / $n), [int]($y1 + 8 + ($y2 - $y1 - 8) * $i / $n)); Start-Sleep -Milliseconds 35
  }
  for ($i = 0; $i -lt 6; $i++) { [W]::MoveTo($x2 + ($i % 2), $y2); Start-Sleep -Milliseconds 80 }
  [W]::Up(); Start-Sleep -Milliseconds 1200 # soltar
}
function Shot([string]$path) {
  $w = [W]::GetSystemMetrics(0); $h = [W]::GetSystemMetrics(1)
  $b = [System.Drawing.Bitmap]::new($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen(0, 0, 0, 0, $b.Size)
  $g.Dispose(); $b.Save($path); $b.Dispose()
}

$sw = [W]::GetSystemMetrics(0); $sh = [W]::GetSystemMetrics(1)
"Pantalla: ${sw}x${sh}"

# «Premiere» de prueba: una ventana de Windows que acepta archivos soltados y apunta cuáles recibió.
$dropX = $sw - 290; $dropY = $sh - 270
$target = @'
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object Windows.Forms.Form
$f.Text = 'Editor de prueba'; $f.TopMost = $true; $f.StartPosition = 'Manual'
$f.Left = [int]$args[0]; $f.Top = [int]$args[1]; $f.Width = 270; $f.Height = 230; $f.AllowDrop = $true
$f.BackColor = 'DarkSlateBlue'
$f.Add_DragEnter({ param($s, $e) if ($e.Data.GetDataPresent([Windows.Forms.DataFormats]::FileDrop)) { $e.Effect = 'Copy' } })
$f.Add_DragOver({ param($s, $e) if ($e.Data.GetDataPresent([Windows.Forms.DataFormats]::FileDrop)) { $e.Effect = 'Copy' } })
$f.Add_DragDrop({ param($s, $e) [IO.File]::WriteAllLines('C:\e2e\dropped.txt', [string[]]$e.Data.GetData([Windows.Forms.DataFormats]::FileDrop)) })
[Windows.Forms.Application]::Run($f)
'@
Set-Content "$root\droptarget.ps1" $target
$editor = Start-Process powershell.exe -ArgumentList '-NoProfile', '-STA', '-File', "$root\droptarget.ps1", $dropX, $dropY -PassThru

# Krea con el depurador de WebView2 (solo en la prueba) para saber dónde está cada cosa en pantalla.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
$krea = Start-Process $Exe -PassThru
Start-Sleep 14
$krea.Refresh()
$hwnd = $krea.MainWindowHandle
"Ventana de Krea: $hwnd"
[void][W]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, 1100, [Math]::Min(720, $sh - 40), 0x0040)
[void][W]::SetForegroundWindow($hwnd)
Start-Sleep 2

$page = (Invoke-RestMethod http://127.0.0.1:9222/json) | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
$wsUrl = $page.webSocketDebuggerUrl
"Página: $($page.url)"
function Eval([string]$expr) {
  $ws = [System.Net.WebSockets.ClientWebSocket]::new()
  $ws.ConnectAsync([Uri]$wsUrl, [Threading.CancellationToken]::None).Wait()
  $msg = @{ id = 1; method = 'Runtime.evaluate'; params = @{ expression = $expr; returnByValue = $true; awaitPromise = $true } } | ConvertTo-Json -Depth 5 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, [Threading.CancellationToken]::None).Wait()
  $buf = [byte[]]::new(1048576); $sb = [Text.StringBuilder]::new()
  do {
    $r = $ws.ReceiveAsync([ArraySegment[byte]]::new($buf), [Threading.CancellationToken]::None).Result
    [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
  } while (-not $r.EndOfMessage)
  $ws.Dispose()
  ($sb.ToString() | ConvertFrom-Json).result.result.value
}
$layoutJs = @'
(() => {
  const c = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, h: b.height }; };
  const card = (re) => [...document.querySelectorAll('.lib-scroll [data-krea-drag]')].find((e) => re.test((e.textContent || '') + ' ' + (e.getAttribute('title') || '')));
  const nav = (name) => [...document.querySelectorAll('.nav-item[data-folder-id]')].find((e) => e.getAttribute('title') === name);
  return JSON.stringify({ dpr: devicePixelRatio, cardA: c(card(/clip[ _]?a(?![a-z])/i)), A: c(nav('A')), B: c(nav('B')), cards: document.querySelectorAll('[data-krea-drag]').length,
    nav: [...document.querySelectorAll('.nav-item[data-folder-id]')].map((e) => e.getAttribute('title')) });
})()
'@
function Layout() { Eval $layoutJs | ConvertFrom-Json }
function Screen($p) {
  $pt = New-Object W+POINT; $pt.X = 0; $pt.Y = 0
  [void][W]::ClientToScreen($hwnd, [ref]$pt)
  @{ X = [int]($pt.X + $p.x * $L.dpr); Y = [int]($pt.Y + $p.y * $L.dpr) }
}

$fail = @()
$L = Layout
"Disposición: $($L | ConvertTo-Json -Compress)"
Shot "$out\0-inicio.png"
if (-not $L.cardA -or -not $L.B) { $fail += 'No se encontró la tarjeta o la carpeta en pantalla' }

# 1) A otro programa (como Premiere).
if ($L.cardA) {
  $from = Screen $L.cardA
  Drag $from.X $from.Y ($dropX + 130) ($dropY + 120)
  Start-Sleep 2
  Shot "$out\1-a-otro-programa.png"
  if ((Test-Path "$root\dropped.txt") -and ((Get-Content "$root\dropped.txt") -match 'clip_a\.png')) { 'OK 1: el editor recibió el archivo: ' + (Get-Content "$root\dropped.txt") }
  else { $fail += '1: el otro programa no recibió el archivo' }
}

# 2) A una carpeta de Krea (barra lateral) = mover en el disco.
$L = Layout
if ($L.cardA -and $L.B) {
  $from = Screen $L.cardA; $to = Screen $L.B
  Drag $from.X $from.Y $to.X $to.Y
  Start-Sleep 3
  Shot "$out\2-a-carpeta.png"
  if ((Test-Path "$pack\B\clip_a.png") -and -not (Test-Path "$pack\A\clip_a.png")) { 'OK 2: clip_a.png se movió a B en el disco' }
  else { $fail += '2: el archivo no se movió a la carpeta B' }
}

# 3) Carpeta dentro de otra (barra lateral) = mover la carpeta en el disco.
$L = Layout
if ($L.A -and $L.B) {
  $from = Screen $L.B; $to = Screen $L.A
  Drag $from.X $from.Y $to.X $to.Y
  Start-Sleep 3
  Shot "$out\3-carpeta-en-carpeta.png"
  if (Test-Path "$pack\A\B\clip_b.png") { 'OK 3: la carpeta B se movió dentro de A en el disco' }
  else { $fail += '3: la carpeta B no se movió dentro de A' }
}

Get-ChildItem -Recurse $pack | ForEach-Object { $_.FullName } | Out-File "$out\arbol.txt"
Get-Content "$env:LOCALAPPDATA\Krea\logs\krea.log" -ErrorAction SilentlyContinue | Out-File "$out\krea.log"
Stop-Process -Id $krea.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $editor.Id -Force -ErrorAction SilentlyContinue
Get-Content "$out\arbol.txt"
if ($fail.Count) { $fail | ForEach-Object { "FALLO $_" }; exit 1 }
'Todas las pruebas de arrastre pasaron.'
