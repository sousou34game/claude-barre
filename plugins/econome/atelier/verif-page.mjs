// verif-page : ouvre une page web ou un jeu HTML et rend un RAPPORT TEXTE au lieu d'une capture.
// node verif-page.mjs <url|fichier.html> [--attendre 1500] [--eval "expression JS"] [--clic "sélecteur"] [--fps] [--capture]
// Vérifie en bureau (1280x800) et mobile (390x844) : erreurs console/page, requêtes échouées,
// débordement horizontal (et les éléments fautifs), images cassées, éléments vides ou hors écran.
// --capture : enregistre les captures et donne leur chemin (à lire seulement si l'œil est vraiment nécessaire).
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
const has = n => args.includes(n)
const cible = args.find(a => !a.startsWith('--') && !['--attendre', '--eval', '--clic'].includes(args[args.indexOf(a) - 1]))
if (!cible) { console.log('usage : node verif-page.mjs <url|fichier.html> [--attendre ms] [--eval "js"] [--clic "sel"] [--fps] [--capture]'); process.exit(2) }
const local = cible.replace(/^\/([a-zA-Z])\//, '$1:/') // chemin Git Bash /c/... → C:/...
const url = /^https?:|^file:/.test(cible) ? cible : pathToFileURL(path.resolve(local)).href
const attendre = Number(opt('--attendre', 1200))

function chrome() {
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright')
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]) : []
  for (const d of dirs) { const exe = path.join(base, d, 'chrome-win64/chrome.exe'); if (fs.existsSync(exe)) return exe }
  return undefined // playwright-core cherchera seul (échoue si rien d'installé)
}

const navig = await chromium.launch({ executablePath: chrome(), headless: true })
const sortie = []
let pb = 0
for (const [nom, vp] of [['bureau', { width: 1280, height: 800 }], ['mobile', { width: 390, height: 844 }]]) {
  const page = await navig.newPage({ viewport: vp, deviceScaleFactor: 1, isMobile: nom === 'mobile', hasTouch: nom === 'mobile' })
  const logs = new Map(); const echecs = new Set()
  const note = (k) => logs.set(k, (logs.get(k) ?? 0) + 1)
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') note(`${m.type()}: ${m.text().slice(0, 200)}`) })
  page.on('pageerror', e => note(`exception: ${String(e.message).slice(0, 200)}`))
  page.on('requestfailed', r => echecs.add(`${r.failure()?.errorText ?? 'échec'} ${r.url().slice(0, 120)}`))
  page.on('response', r => { if (r.status() >= 400) echecs.add(`HTTP ${r.status()} ${r.url().slice(0, 120)}`) })
  const t0 = Date.now()
  try { await page.goto(url, { waitUntil: 'load', timeout: 30000 }) } catch (e) { sortie.push(`[${nom}] CHARGEMENT ÉCHOUÉ : ${e.message.split('\n')[0]}`); pb++; await page.close(); continue }
  const tCharge = Date.now() - t0
  await page.waitForTimeout(attendre)
  if (opt('--clic')) { try { await page.click(opt('--clic'), { timeout: 5000 }); await page.waitForTimeout(500) } catch (e) { note(`clic impossible sur ${opt('--clic')} : ${e.message.split('\n')[0]}`) } }

  const etat = await page.evaluate(() => {
    const W = innerWidth, H = innerHeight
    const sel = el => el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '')
    const deborde = []
    // dans un conteneur qui défile ou coupe (carrousel, barre d'onglets) : dépasser est voulu
    const coupe = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true } return false }
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      const r = el.getBoundingClientRect()
      if (r.width && r.right > W + 1 && getComputedStyle(el).position !== 'fixed' && !coupe(el) && !/(auto|scroll)/.test(getComputedStyle(el).overflowX)) deborde.push(`${sel(el)} (droite ${Math.round(r.right)}px > ${W})`)
      if (deborde.length >= 6) break
    }
    const imgs = [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.src.slice(0, 100)).slice(0, 5)
    const canvas = [...document.querySelectorAll('canvas')].map(c => `${c.width}x${c.height}`)
    const texte = (document.body?.innerText ?? '').trim()
    return {
      titre: document.title, largeurDoc: document.documentElement.scrollWidth, hauteurDoc: document.documentElement.scrollHeight, W, H,
      deborde, imgs, canvas, nbMots: texte ? texte.split(/\s+/).length : 0, debut: texte.slice(0, 160).replace(/\s+/g, ' '),
      viewport: !!document.querySelector('meta[name=viewport]'),
      liensVides: [...document.querySelectorAll('a')].filter(a => !a.getAttribute('href') || a.getAttribute('href') === '#').length,
    }
  })
  let fps = ''
  if (has('--fps') || etat.canvas.length) {
    const n = await page.evaluate(() => new Promise(res => { let c = 0; const t = performance.now(); const f = () => { c++; performance.now() - t < 2000 ? requestAnimationFrame(f) : res(c / 2) }; requestAnimationFrame(f) }))
    fps = ` · ~${Math.round(n)} images/s (headless, indicatif)`
  }
  let ev = ''
  if (opt('--eval')) { try { ev = JSON.stringify(await page.evaluate(opt('--eval'))).slice(0, 1500) } catch (e) { ev = 'ERREUR ' + e.message.split('\n')[0] } }

  const l = [`[${nom} ${etat.W}x${etat.H}] « ${etat.titre} » chargé en ${tCharge} ms · page ${etat.largeurDoc}x${etat.hauteurDoc}${etat.canvas.length ? ' · canvas ' + etat.canvas.join(', ') : ''}${fps}`]
  if (nom === 'mobile' && !etat.viewport) { l.push('  ✗ pas de <meta name="viewport"> : sur téléphone la page est affichée en 980px dézoomée'); pb++ }
  if (etat.largeurDoc > etat.W + 1) { l.push(`  ✗ défilement horizontal : ${etat.largeurDoc}px > ${etat.W}px`); pb++ }
  if (etat.deborde.length) { l.push(`  ✗ éléments qui dépassent : ${etat.deborde.join(' ; ')}`); pb++ }
  if (etat.imgs.length) { l.push(`  ✗ images cassées : ${etat.imgs.join(' ; ')}`); pb++ }
  for (const [m, c] of logs) { l.push(`  ✗ ${m}${c > 1 ? ` (×${c})` : ''}`); pb++ }
  for (const m of [...echecs].slice(0, 8)) { l.push(`  ✗ ${m}`); pb++ }
  if (etat.liensVides) l.push(`  · ${etat.liensVides} lien(s) sans destination`)
  if (!etat.nbMots && !etat.canvas.length) { l.push('  ✗ page vide (aucun texte, aucun canvas)'); pb++ }
  else if (nom === 'bureau') l.push(`  · ${etat.nbMots} mots · début : « ${etat.debut} »`)
  if (ev) l.push(`  · eval → ${ev}`)
  if (has('--capture')) {
    const f = path.join(os.tmpdir(), `verif-${nom}-${Date.now()}.png`)
    await page.screenshot({ path: f, fullPage: false })
    l.push(`  · capture : ${f}`)
  }
  sortie.push(l.join('\n'))
  await page.close()
}
await navig.close()
console.log(sortie.join('\n'))
console.log(pb ? `→ ${pb} problème(s)` : '→ OK, aucun problème détecté')
process.exit(pb ? 1 : 0)
