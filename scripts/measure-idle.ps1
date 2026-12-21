# Abre Krea con una biblioteca vacía de prueba, espera a que quede en reposo y mide memoria y CPU
# (suma de Krea.exe y sus procesos de WebView2). Lo usa GitHub Actions; también sirve en tu PC.
param([string]$Exe = 'Krea.exe', [int]$Settle = 20, [int]$Sample = 10)
$p = Start-Process -FilePath $Exe -PassThru
Start-Sleep -Seconds $Settle
function Get-Tree($id) {
  $all = Get-CimInstance Win32_Process
  $ids = @($id); $grew = $true
  while ($grew) { $grew = $false; foreach ($x in $all) { if ($ids -contains $x.ParentProcessId -and -not ($ids -contains $x.ProcessId)) { $ids += $x.ProcessId; $grew = $true } } }
  $ids
}
$ids = Get-Tree $p.Id
$procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
$ws = ($procs | Measure-Object WorkingSet64 -Sum).Sum / 1MB
$priv = ($procs | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB
$cpu0 = ($procs | Measure-Object CPU -Sum).Sum
Start-Sleep -Seconds $Sample
$cpu1 = (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object CPU -Sum).Sum
$cpuPct = (($cpu1 - $cpu0) / $Sample) * 100 / [Environment]::ProcessorCount
"| Medida (Windows, biblioteca vacía, en reposo) | Valor |"
"|---|---:|"
"| Procesos (Krea + WebView2) | $($procs.Count) |"
"| Memoria (conjunto de trabajo) | {0:N0} MB |" -f $ws
"| Memoria privada | {0:N0} MB |" -f $priv
"| CPU media en reposo | {0:N2} % |" -f $cpuPct
Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue
