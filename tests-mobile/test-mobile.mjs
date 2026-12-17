// Test bout à bout de la page mobile : relais local + faux PC (Shadow) + iPhone émulé.
import { chromium, devices } from 'file:///C:/Users/Shadow/.claude/econome/outils/node_modules/playwright-core/index.mjs'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

const SORTIE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w:)/, '$1')
const RELAIS = 'http://localhost:8799', CODE = 'test'
const relais = spawn('node', ['server.mjs'], { cwd: 'C:/Users/Shadow/hey-claude-relais', env: { ...process.env, RELAIS_CODE: CODE, PORT: '8799' } })
relais.stderr.on('data', d => process.stdout.write('[relais] ' + d))
// page servie en http
const page0 = http.createServer((q, r) => {
  const f = path.join('C:/Users/Shadow/hey-claude-mobile', q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0])
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.json') ? 'application/json' : 'image/png' }); r.end(fs.readFileSync(f))
}).listen(8798)
await new Promise(r => setTimeout(r, 1200))

// ───── faux PC ─────
const auth = { authorization: 'Bearer ' + CODE }
const poster = l => fetch(`${RELAIS}/evt?role=shadow`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(l) })
const journal = []
const pause = ms => new Promise(r => setTimeout(r, ms))
const PNG = 'data:image/png;base64,' + fs.readFileSync('C:/Users/Shadow/hey-claude-mobile/icone.png').toString('base64')
async function agent() {
  const r = await fetch(`${RELAIS}/agent?role=shadow&v=1.9.0&cap=voix,pieces,whisper`, { headers: auth })
  let reste = ''
  for await (const m of r.body) {
    reste += new TextDecoder().decode(m)
    let i
    while ((i = reste.indexOf('\n\n')) >= 0) {
      const l = reste.slice(0, i).split('\n').find(x => x.startsWith('data: ')); reste = reste.slice(i + 2)
      if (l) ordre(JSON.parse(l.slice(6)))
    }
  }
}
async function ordre(o) {
  journal.push(o.cmd)
  if (o.cmd === 'demander') {
    const tailles = []
    for (const p of o.pieces) { const r = await fetch(`${RELAIS}/piece?id=${p.id}`, { headers: auth }); tailles.push(p.nom + ':' + (await r.arrayBuffer()).byteLength) }
    journal.push('pieces ' + tailles.join(','))
    await poster([{ k: 'debut', modele: 'opus', mobile: true, q: o.t }])
    await poster([{ k: 'pensee', t: "L'utilisateur veut un test. Je regarde la photo puis je réponds." }])
    await poster([{ k: 'outil', t: '📄 lit photo.png' }])
    await poster([{ k: 'image', src: PNG }])
    for (const t of ['Voilà, j’ai regardé ta **photo**. ', 'Voici ce que je vois :\n\n- un logo orange\n- un fond sombre\n\n', 'Le code : `npm test`\n\n```js\nconsole.log(1)\n```\n\n', 'Plus d’infos sur https://exemple.fr\n📁 C:\\Users\\Shadow\\Videos\\rendu.mp4\n']) { await poster([{ k: 'texte', t }]); await pause(150) }
    await poster([{ k: 'fichier', chemin: 'C:\\Users\\Shadow\\jeu\\index.html', cree: true }])
    await poster([{ k: 'fin' }])
  }
  if (o.cmd === 'historique') await poster([{ k: 'histo', liste: [{ cle: 'a1', titre: 'Mon jeu de voitures', maj: Date.now() - 3600e3, n: 4, active: true }, { cle: 'b2', titre: 'Réglages du son', maj: Date.now() - 86400e3 * 2, n: 1 }] }])
  if (o.cmd === 'conversation') await poster([{ k: 'conv', cle: o.cle, titre: 'Mon jeu', echanges: [{ q: 'Fais un jeu de voitures', r: 'C’est fait, **le jeu** est prêt.\n📁 C:\\jeu\\index.html', fichiers: [], captures: [{ src: PNG }] }] }])
  if (o.cmd === 'telecharger') {
    const r = await fetch(`${RELAIS}/piece`, { method: 'POST', headers: { ...auth, 'content-type': 'text/html', 'x-nom': encodeURIComponent('index.html') }, body: '<h1>jeu</h1>' })
    const j = await r.json(); await poster([{ k: 'fichier-pret', id: j.id, nom: 'index.html', chemin: o.chemin }])
  }
  if (o.cmd === 'dictee') {
    const r = await fetch(`${RELAIS}/piece?id=${o.id}`, { headers: auth }); const n = (await r.arrayBuffer()).byteLength
    journal.push('audio ' + n + ' ' + r.headers.get('content-type'))
    await poster([{ k: 'dictee', id: o.id, t: 'Bonjour Claude, ouvre mon jeu.' }])
  }
}
agent().catch(e => console.log('agent', e.message))
await pause(500)

// ───── iPhone émulé ─────
const nav = await chromium.launch({ executablePath: (() => { const b = path.join(os.homedir(), 'AppData/Local/ms-playwright'); const d = fs.readdirSync(b).filter(x => /^chromium-\d+$/.test(x)).sort((a, c) => +c.split('-')[1] - +a.split('-')[1])[0]; return path.join(b, d, 'chrome-win64/chrome.exe') })(),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
const ctx = await nav.newContext({ ...devices['iPhone 13'], permissions: ['microphone'], hasTouch: true })
await ctx.addInitScript(([b, c]) => { localStorage.base = b; localStorage.c = c; localStorage.voix = '1' }, [RELAIS, CODE])
const p = await ctx.newPage()
const erreurs = []
p.on('pageerror', e => erreurs.push('exception ' + e.message))
p.on('console', m => { if (m.type() === 'error') erreurs.push('console ' + m.text()) })
await p.goto('http://localhost:8798/')
await p.waitForFunction(() => document.body.dataset.etape === 'chat', null, { timeout: 8000 })
const etapes = []
const ok = (n, v) => { etapes.push((v ? '✓ ' : '✗ ') + n); }
// pièce jointe
fs.writeFileSync(path.join(SORTIE, 'photo.png'), fs.readFileSync('C:/Users/Shadow/hey-claude-mobile/icone.png'))
await p.setInputFiles('#fichier-in', path.join(SORTIE, 'photo.png'))
await p.waitForSelector('.piece.fini', { timeout: 5000 }).then(() => ok('photo téléversée', true), () => ok('photo téléversée', false))
await p.fill('#saisie', 'Regarde cette photo et dis-moi ce que tu vois')
await p.screenshot({ path: path.join(SORTIE, 'm1-saisie.png') })
await p.click('#envoyer')
await p.waitForSelector('.r .txt pre', { timeout: 8000 }).then(() => ok('réponse markdown', true), () => ok('réponse markdown', false))
await pause(800)
ok('photo dans la bulle', await p.$('.q .pj img') !== null)
ok('raisonnement', await p.$('.pensee.plein') !== null)
ok('modèle Opus', (await p.textContent('.r .modele')) === 'Opus')
ok('capture', await p.$('.r .captures img') !== null)
ok('puce fichier 📁', await p.$('.r .txt .fichier-chip') !== null)
ok('puce fichier créé', await p.$('.r > .fichiers .fichier-chip') !== null)
ok('lien cliquable', await p.$('.r .txt a[href="https://exemple.fr"]') !== null)
ok('fin du tour', !(await p.evaluate(() => document.body.classList.contains('occupe'))))
await p.screenshot({ path: path.join(SORTIE, 'm2-reponse.png') })
// téléchargement d'un fichier créé
await p.click('.r > .fichiers .fichier-chip')
await p.waitForSelector('a.fichier-chip.pret', { timeout: 5000 }).then(() => ok('fichier reçu du PC', true), () => ok('fichier reçu du PC', false))
// historique
await p.click('#btn-histo')
await p.waitForSelector('.ligne-histo', { timeout: 5000 }).then(() => ok('liste historique', true), () => ok('liste historique', false))
await pause(500)
await p.screenshot({ path: path.join(SORTIE, 'm3-histo.png') })
await p.click('.ligne-histo')
await p.waitForFunction(() => document.querySelector('#fil').textContent.includes('Fais un jeu de voitures'), null, { timeout: 5000 }).then(() => ok('conversation reprise', true), () => ok('conversation reprise', false))
await pause(600)
// plus
await p.click('#btn-plus'); await pause(600)
await p.screenshot({ path: path.join(SORTIE, 'm4-plus.png') })
await p.click('#voile', { position: { x: 30, y: 60 } }); await pause(500)
// dictée
await p.click('#envoyer')
await p.waitForFunction(() => document.body.classList.contains('enreg'), null, { timeout: 4000 }).then(() => ok('enregistrement', true), () => ok('enregistrement', false))
await pause(1800)
await p.screenshot({ path: path.join(SORTIE, 'm5-micro.png') })
await p.click('#enreg-ok')
await p.waitForFunction(() => document.querySelector('#saisie').value.includes('ouvre mon jeu'), null, { timeout: 8000 }).then(() => ok('dictée → texte', true), () => ok('dictée → texte', false))
// rejeu à la reconnexion : pas de doublon
const avant = await p.evaluate(() => document.querySelector('#fil').innerHTML.length)
await p.evaluate(() => { es.close(); es = null; brancher() }); await pause(1500)
ok('pas de doublon après reconnexion', avant === await p.evaluate(() => document.querySelector('#fil').innerHTML.length))
console.log(etapes.join('\n'))
console.log('ordres reçus par le PC :', journal.join(' | '))
console.log('erreurs :', erreurs.length ? erreurs.join('\n') : 'aucune')
await nav.close(); relais.kill(); page0.close(); process.exit(0)
