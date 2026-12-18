// relancer : arrête une app / un serveur, le relance détaché, attend qu'il soit prêt et montre la fin de son journal.
//   node relancer.mjs --lancer "npx electron ." --dossier ~/claude-barre [--tuer "claude-barre"] [--port 3100]
//                     [--journal app.log] [--pret-url URL | --pret-port N | --pret-texte "prêt"] [--max 90] [--env K=V,K2=V2]
// --tuer : arrête les processus dont la LIGNE DE COMMANDE contient ce motif (jamais ce script ni Claude)
// --port : arrête le processus qui écoute sur ce port
// --journal : fichier où écrire la sortie (défaut : <dossier>/relancer.log) ; --pret-texte cherche dans ce journal
// ELECTRON_RUN_AS_NODE est toujours retiré de l'environnement (sinon Electron démarre comme Node).
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const a = process.argv.slice(2)
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d }
const chemin = p => p && p.replace(/^~(?=[\\/]|$)/, os.homedir()).replace(/^\/([a-zA-Z])\//, '$1:/')
const ps = cmd => { try { return execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim() } catch (e) { return (e.stdout || '').trim() } }
const ici = path.dirname(fileURLToPath(import.meta.url))

if (opt('--tuer')) {
  const m = opt('--tuer').replace(/'/g, "''")
  const r = ps(`$moi=${process.pid}; $ps=Get-CimInstance Win32_Process | ? { $_.CommandLine -and $_.CommandLine -like '*${m}*' -and $_.ProcessId -ne $moi -and $_.ProcessId -ne ${process.ppid} -and $_.CommandLine -notmatch 'relancer\\.mjs|claude\\.exe|attendre\\.mjs' }; $ps | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ($ps | Measure-Object).Count`)
  console.log(`arrêtés (motif « ${opt('--tuer')} ») : ${r || 0}`)
}
if (opt('--port')) {
  const r = ps(`$c=Get-NetTCPConnection -LocalPort ${Number(opt('--port'))} -State Listen -ErrorAction SilentlyContinue; $c | % { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }; ($c | Measure-Object).Count`)
  console.log(`port ${opt('--port')} libéré : ${r || 0} processus`)
}
if (opt('--tuer') || opt('--port')) await new Promise(r => setTimeout(r, 800))

if (!opt('--lancer')) process.exit(0)
const dossier = chemin(opt('--dossier', process.cwd()))
const journal = chemin(opt('--journal')) ? path.resolve(dossier, chemin(opt('--journal'))) : path.join(dossier, 'relancer.log')
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
for (const kv of (opt('--env') || '').split(',').filter(Boolean)) { const i = kv.indexOf('='); env[kv.slice(0, i)] = kv.slice(i + 1) }
const tailleAvant = fs.existsSync(journal) ? fs.statSync(journal).size : 0
const fd = fs.openSync(journal, 'a')
const p = spawn(opt('--lancer'), { cwd: dossier, env, shell: true, detached: true, stdio: ['ignore', fd, fd], windowsHide: true })
p.unref()
console.log(`lancé : pid ${p.pid} · ${opt('--lancer')} · dans ${dossier} · journal ${journal}`)

let code = 0
const att = opt('--pret-url') ? ['--url', opt('--pret-url')] : opt('--pret-port') ? ['--port', opt('--pret-port')] : opt('--pret-texte') ? ['--fichier', journal, '--texte', opt('--pret-texte'), '--nouveau'] : null
if (att) {
  try { console.log(execFileSync(process.execPath, [path.join(ici, 'attendre.mjs'), ...att, '--max', opt('--max', '90'), '--pas', '1'], { encoding: 'utf8' }).trim()) }
  catch (e) { console.log((e.stdout || '').trim()); code = 1 }
} else await new Promise(r => setTimeout(r, 3000))

// fin du journal écrite depuis le lancement
try {
  const t = fs.readFileSync(journal, 'utf8').slice(tailleAvant).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim().split('\n')
  console.log(`--- journal (${t.length} lignes depuis le lancement, 15 dernières) ---\n${t.slice(-15).map(l => l.slice(0, 220)).join('\n')}`)
  if (t.some(l => /error|erreur|exception|EADDRINUSE|cannot find/i.test(l))) { console.log('⚠ erreur repérée dans le journal'); code = code || 1 }
} catch {}
const vivant = ps(`(Get-Process -Id ${p.pid} -ErrorAction SilentlyContinue) -ne $null`)
console.log(`processus ${p.pid} : ${vivant === 'True' ? 'toujours actif' : 'TERMINÉ (a quitté ou planté)'}`)
process.exit(code)
