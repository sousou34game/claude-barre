// attendre : remplace les « sleep N » — attend qu'une condition soit vraie, puis rend la main (code 0) ou abandonne (code 1).
// À lancer avec run_in_background : on est prévenu à la fin, sans relire le contexte entre-temps.
//   node attendre.mjs --url http://localhost:3000 [--texte "Bienvenue"]   page qui répond (et contient le texte)
//   node attendre.mjs --port 3100                                         port qui écoute
//   node attendre.mjs --fichier app.log --texte "prêt" [--nouveau]        journal qui contient le texte (--nouveau : écrit APRÈS le lancement)
//   node attendre.mjs --stable fichier                                    fichier qui a fini de grossir (rendu, téléchargement)
//   node attendre.mjs --processus larp [--absent]                         processus présent (ou disparu)
//   node attendre.mjs --cmd "commande" [--texte T]                        commande qui réussit (et dont la sortie contient T)
// Options : --max 300 (secondes, défaut 300) · --pas 2 (secondes entre deux essais)
import fs from 'node:fs'
import net from 'node:net'
import { execSync } from 'node:child_process'

const a = process.argv.slice(2)
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d }
const has = n => a.includes(n)
const max = Number(opt('--max', 300)) * 1000, pas = Number(opt('--pas', 2)) * 1000
const texte = opt('--texte')
const chemin = p => p && p.replace(/^\/([a-zA-Z])\//, '$1:/')
const t0 = Date.now()
let dernier = ''

const tailleDepart = opt('--fichier') && fs.existsSync(chemin(opt('--fichier'))) ? fs.statSync(chemin(opt('--fichier'))).size : 0
let tailles = []

async function essai() {
  if (opt('--url')) {
    try {
      const r = await fetch(opt('--url'), { signal: AbortSignal.timeout(8000), headers: { 'cache-control': 'no-cache' } })
      const corps = await r.text()
      dernier = `HTTP ${r.status}, ${corps.length} car.`
      return r.ok && (!texte || corps.includes(texte))
    } catch (e) { dernier = e.cause?.code || e.message; return false }
  }
  if (opt('--port')) {
    return new Promise(res => {
      const s = net.connect(Number(opt('--port')), '127.0.0.1')
      s.once('connect', () => { s.destroy(); dernier = 'port ouvert'; res(true) })
      s.once('error', e => { dernier = e.code; res(false) })
      s.setTimeout(3000, () => { s.destroy(); dernier = 'délai'; res(false) })
    })
  }
  if (opt('--fichier')) {
    const f = chemin(opt('--fichier'))
    if (!fs.existsSync(f)) { dernier = 'fichier absent'; return false }
    const fd = fs.openSync(f, 'r'); const taille = fs.fstatSync(fd).size
    const debut = has('--nouveau') ? Math.min(tailleDepart, taille) : Math.max(0, taille - 4_000_000)
    const buf = Buffer.alloc(taille - debut); fs.readSync(fd, buf, 0, buf.length, debut); fs.closeSync(fd)
    const t = buf.toString('utf8')
    dernier = (t.trim().split('\n').pop() || '').slice(0, 160)
    return texte ? t.includes(texte) : t.length > 0
  }
  if (opt('--stable')) {
    const f = chemin(opt('--stable'))
    if (!fs.existsSync(f)) { dernier = 'fichier absent'; return false }
    tailles.push(fs.statSync(f).size); tailles = tailles.slice(-3)
    dernier = `${tailles.at(-1)} octets`
    return tailles.length === 3 && tailles.every(x => x === tailles[0]) && tailles[0] > 0
  }
  if (opt('--processus')) {
    let present = false
    try { present = execSync(`tasklist /FI "IMAGENAME eq ${opt('--processus').replace(/\.exe$/i, '')}.exe" /NH`, { encoding: 'utf8' }).toLowerCase().includes(opt('--processus').toLowerCase().replace(/\.exe$/, '')) } catch {}
    dernier = present ? 'présent' : 'absent'
    return has('--absent') ? !present : present
  }
  if (opt('--cmd')) {
    try { const o = execSync(opt('--cmd'), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }); dernier = o.trim().split('\n').pop()?.slice(0, 160) || 'ok'; return !texte || o.includes(texte) }
    catch (e) { dernier = `code ${e.status ?? '?'}`; return false }
  }
  console.log('usage : node attendre.mjs (--url U | --port N | --fichier F | --stable F | --processus nom | --cmd "c") [--texte T] [--max s]')
  process.exit(2)
}

while (true) {
  if (await essai()) { console.log(`OK après ${Math.round((Date.now() - t0) / 1000)} s — ${dernier}`); process.exit(0) }
  if (Date.now() - t0 > max) { console.log(`ABANDON après ${max / 1000} s — dernier état : ${dernier}`); process.exit(1) }
  await new Promise(r => setTimeout(r, pas))
}
