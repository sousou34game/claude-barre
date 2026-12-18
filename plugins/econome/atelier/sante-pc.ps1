# sante-pc : état du PC en un appel (RAM, CPU, GPU, disque, gros consommateurs) et, en option, mesure d'un processus.
#   powershell -NoProfile -File sante-pc.ps1 [-Processus larp] [-Duree 10]
# -Processus : RAM, CPU (% d'un cœur et du PC) mesuré sur -Duree secondes, threads, titre de fenêtre, état (répond ou non)
param([string]$Processus = '', [int]$Duree = 5, [int]$Top = 8)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$o = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$coeurs = [Environment]::ProcessorCount
"RAM : {0} Go libres / {1} Go" -f [math]::Round($o.FreePhysicalMemory/1MB,1), [math]::Round($o.TotalVisibleMemorySize/1MB,1)
"CPU : {0} ({1} cœurs logiques) — charge {2} %" -f $cpu.Name.Trim(), $coeurs, $cpu.LoadPercentage
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) { $g = (& nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits) -split ',\s*'; "GPU : {0} — {1} % · VRAM {2}/{3} Mo · {4} °C" -f $g[0],$g[1],$g[2],$g[3],$g[4] }
else { "GPU : " + ((Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join ', ') }
Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -gt 0 } | ForEach-Object { "Disque {0}: {1} Go libres / {2} Go" -f $_.Name, [math]::Round($_.Free/1GB), [math]::Round(($_.Used+$_.Free)/1GB) }
"--- plus gros consommateurs de RAM (groupés par programme) ---"
Get-Process | Group-Object ProcessName | ForEach-Object { [pscustomobject]@{ Nom = $_.Name; Go = [math]::Round(($_.Group | Measure-Object WorkingSet64 -Sum).Sum/1GB, 2); N = $_.Count } } |
  Sort-Object Go -Descending | Select-Object -First $Top | ForEach-Object { "{0,6} Go  {1} ({2})" -f $_.Go, $_.Nom, $_.N }
if ($Processus) {
  "--- $Processus ---"
  $p = Get-Process $Processus
  if (-not $p) { "pas lancé"; exit 1 }
  $a = ($p | Measure-Object CPU -Sum).Sum; $t = Get-Date
  Start-Sleep -Seconds $Duree
  $p = Get-Process $Processus
  if (-not $p) { "s'est arrêté pendant la mesure"; exit 1 }
  $b = ($p | Measure-Object CPU -Sum).Sum; $s = ((Get-Date) - $t).TotalSeconds
  $pct = ($b - $a) / $s * 100
  $p1 = $p | Sort-Object WorkingSet64 -Descending | Select-Object -First 1
  "RAM : {0} Go (privée {1} Go) · threads {2} · instances {3}" -f [math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum/1GB,2), [math]::Round(($p | Measure-Object PrivateMemorySize64 -Sum).Sum/1GB,2), ($p | ForEach-Object { $_.Threads.Count } | Measure-Object -Sum).Sum, $p.Count
  "CPU sur {0} s : {1:N0} % d'un cœur = {2:N0} % du PC" -f [math]::Round($s), $pct, ($pct / $coeurs)
  "fenêtre : « {0} » · répond : {1} · lancé à {2:HH:mm:ss}" -f $p1.MainWindowTitle, $p1.Responding, $p1.StartTime
}
