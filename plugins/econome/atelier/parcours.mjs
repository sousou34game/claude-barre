// parcours : joue un scénario sur une page/app web (clics, saisie, attentes) et rend UNE planche de captures + un rapport texte.
// Remplace les dizaines d'appels playwright/captures/Read d'images d'un test d'interface.
//   node parcours.mjs <url|fichier.html> --etapes "capture:accueil; clic:#start; attendre:800; taper:#nom=Ali; touche:Enter; capture:jeu"
//        [--mobile | --bureau | --les-deux (défaut)] [--h 700] [--sortie dossier] [--attendre 1000]
// Étapes (séparées par ;) :
//   capture:nom          capture de l'écran (va sur la planche)
//   clic:sélecteur       clic (sélecteur CSS, ou texte=Jouer pour un texte visible)
//   taper:sélecteur=txt  remplit un champ          touche:Enter / ArrowLeft / Space …
//   attendre:ms | attendre:sélecteur              défiler:px (molette)   eval:expression JS (résultat dans le rapport)
//   taille:390x844       change la fenêtre        tenir:touche=ms (maintient une touche, pour un jeu)
// Sortie : chemin de la planche (une seule image à lire si l'œil est nécessaire) + erreurs console par étape.
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const a = process.argv.slice(2)
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d }
const has = n => a.includes(n)
const avecValeur = ['--etapes', '--h', '--sortie', '--attendre']
const cible = a.find((x, i) => !x.startsWith('--') && !avecValeur.includes(a[i - 1]))
if (!cible || !opt('--etapes')) { console.log('usage : node parcours.mjs <url|fichier> --etapes "capture:a; clic:#b; …" [--mobile|--bureau] [--h 700]'); process.exit(2) }
const local = cible.replace(/^\/([a-zA-Z])\//, '$1:/')
const url = /^https?:|^file:/.test(cible) ? cible : pathToFileURL(path.resolve(local)).href
const sortie = path.resolve(opt('--sortie', path.join(os.tmpdir(), 'parcours-' + Date.now().toString(36))))
fs.mkdirSync(sortie, { recursive: true })
const etapes = opt('--etapes').split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return i < 0 ? [s, ''] : [s.slice(0, i).trim(), s.slice(i + 1).trim()] })
const formats = has('--mobile') ? [['mobile', 390, 844]] : has('--bureau') ? [['bureau', 1280, 800]] : [['bureau', 1280, 800], ['mobile', 390, 844]]

function chrome() {
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright')
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort((x, y) => +y.split('-')[1] - +x.split('-')[1]) : []
  for (const d of dirs) { const exe = path.join(base, d, 'chrome-win64/chrome.exe'); if (fs.existsSync(exe)) return exe }
}
const loc = (page, s) => s.startsWith('texte=') ? page.getByText(s.slice(6), { exact: false }).first() : page.locator(s).first()

const navig = await chromium.launch({ executablePath: chrome(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })
const captures = []; const rapport = []; let pb = 0
for (const [nom, w, h] of formats) {
  const page = await navig.newPage({ viewport: { width: w, height: h }, isMobile: nom === 'mobile', hasTouch: nom === 'mobile' })
  let erreurs = []
  page.on('console', m => { if (m.type() === 'error') erreurs.push(m.text().slice(0, 180)) })
  page.on('pageerror', e => erreurs.push('exception : ' + String(e.message).slice(0, 180)))
  page.on('response', r => { if (r.status() >= 400) erreurs.push(`HTTP ${r.status()} ${r.url().slice(0, 100)}`) })
  try { await page.goto(url, { waitUntil: 'load', timeout: 30000 }) } catch (e) { rapport.push(`[${nom}] CHARGEMENT ÉCHOUÉ : ${e.message.split('\n')[0]}`); pb++; continue }
  await page.waitForTimeout(Number(opt('--attendre', 1000)))
  let n = 0
  for (const [k, v] of etapes) {
    n++
    const lib = `[${nom}] ${n}. ${k}${v ? ':' + v.slice(0, 50) : ''}`
    try {
      if (k === 'capture') { const f = path.join(sortie, `${nom}-${String(n).padStart(2, '0')}-${(v || 'capture').replace(/[^\w-]/g, '_')}.png`); await page.screenshot({ path: f }); captures.push({ f, legende: `${nom} · ${v || n}` }) }
      else if (k === 'clic') { await loc(page, v).click({ timeout: 5000 }); await page.waitForTimeout(300) }
      else if (k === 'taper') { const i = v.indexOf('='); await loc(page, v.slice(0, i)).fill(v.slice(i + 1), { timeout: 5000 }) }
      else if (k === 'touche') await page.keyboard.press(v)
      else if (k === 'tenir') { const [t, ms] = v.split('='); await page.keyboard.down(t); await page.waitForTimeout(Number(ms || 500)); await page.keyboard.up(t) }
      else if (k === 'attendre') { if (/^\d+$/.test(v)) await page.waitForTimeout(Number(v)); else await loc(page, v).waitFor({ timeout: 10000 }) }
      else if (k === 'defiler') { await page.mouse.wheel(0, Number(v || 600)); await page.waitForTimeout(300) }
      else if (k === 'taille') { const [W, H] = v.split('x').map(Number); await page.setViewportSize({ width: W, height: H }) }
      else if (k === 'eval') { const r = await page.evaluate(v); rapport.push(`${lib} → ${JSON.stringify(r)?.slice(0, 400)}`) }
      else throw new Error('étape inconnue')
    } catch (e) { rapport.push(`${lib} ÉCHEC : ${e.message.split('\n')[0].slice(0, 200)}`); pb++ }
    if (erreurs.length) { rapport.push(`${lib} erreurs : ${[...new Set(erreurs)].slice(0, 5).join(' | ')}`); pb++; erreurs = [] }
  }
  const deb = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 0)
  if (deb > 1) { rapport.push(`[${nom}] débordement horizontal de ${deb}px`); pb++ }
  await page.close()
}

// planche : les captures côte à côte, légendées, dessinées par le navigateur lui-même
let planche = ''
if (captures.length) {
  const H = Number(opt('--h', 700))
  const page = await navig.newPage({ viewport: { width: 400, height: H + 40 } })
  const imgs = captures.map(c => `<figure><img src="data:image/png;base64,${fs.readFileSync(c.f).toString('base64')}"><figcaption>${c.legende}</figcaption></figure>`).join('')
  await page.setContent(`<style>body{margin:0;background:#2b2b2b;display:flex;gap:10px;padding:8px;width:max-content;font:13px system-ui;color:#ddd}figure{margin:0}img{height:${H}px;display:block;border-radius:4px}figcaption{padding-top:4px}</style>${imgs}`)
  await page.waitForTimeout(100)
  planche = path.join(sortie, 'planche.png')
  await page.screenshot({ path: planche, fullPage: true })
}
await navig.close()
console.log(rapport.length ? rapport.join('\n') : 'aucune erreur, toutes les étapes ont réussi')
console.log(`${captures.length} captures dans ${sortie}${planche ? `\nPLANCHE : ${planche}` : ''}`)
process.exit(pb ? 1 : 0)
