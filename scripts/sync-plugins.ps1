# Copie les plugins econome et pilote de ~/.claude/mes-plugins vers ce dépôt (à lancer avant un commit ou une release).
$src = Join-Path $env:USERPROFILE '.claude\mes-plugins'
$dst = Join-Path $PSScriptRoot '..\plugins'
foreach ($p in 'econome', 'pilote') {
  $cible = Join-Path $dst $p
  if (Test-Path $cible) { Remove-Item $cible -Recurse -Force }
  Copy-Item (Join-Path $src $p) $cible -Recurse
  Get-ChildItem $cible -Recurse -Include *.exe, *.log | Remove-Item -Force
}
# version des plugins = version de l'app : une nouvelle release met à jour les plugins déjà installés
$version = (Get-Content (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json).version
foreach ($p in 'econome', 'pilote') {
  $f = Join-Path $dst "$p\.claude-plugin\plugin.json"
  $j = Get-Content $f -Raw -Encoding UTF8
  $j = $j -replace '"version":\s*"[^"]*"', ('"version": "' + $version + '"')
  [IO.File]::WriteAllText((Resolve-Path $f), $j, (New-Object Text.UTF8Encoding $false))
}
Write-Host "plugins synchronisés (version $version)"
