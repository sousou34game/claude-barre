# Copie les plugins econome et pilote de ~/.claude/mes-plugins vers ce dépôt (à lancer avant un commit ou une release).
$src = Join-Path $env:USERPROFILE '.claude\mes-plugins'
$dst = Join-Path $PSScriptRoot '..\plugins'
foreach ($p in 'econome', 'pilote') {
  $cible = Join-Path $dst $p
  if (Test-Path $cible) { Remove-Item $cible -Recurse -Force }
  Copy-Item (Join-Path $src $p) $cible -Recurse
  Get-ChildItem $cible -Recurse -Include *.exe, *.log | Remove-Item -Force
}
Write-Host "plugins synchronisés"
