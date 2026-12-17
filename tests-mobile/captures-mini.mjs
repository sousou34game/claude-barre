// Captures du design : accueil (sans PC), conversation vide, réflexion, réponse.
import { chromium, devices } from 'file:///C:/Users/Shadow/.claude/econome/outils/node_modules/playwright-core/index.mjs'
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn } from 'node:child_process'
const ICI = path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w:)/, '$1')
const RELAIS = 'http://localhost:8797', CODE = 'test', auth = { authorization: 'Bearer ' + CODE }
const relais = spawn('node', ['server.mjs'], { cwd: 'C:/Users/Shadow/hey-claude-relais', env: { ...process.env, RELAIS_CODE: CODE, PORT: '8797' } })
const srv = http.createServer((q, r) => { const f = path.join('C:/Users/Shadow/hey-claude-mobile', q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) { r.writeHead(404); return r.end() } r.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' }); r.end(fs.readFileSync(f)) }).listen(8796)
const pause = ms => new Promise(r => setTimeout(r, ms))
await pause(1200)
const poster = l => fetch(`${RELAIS}/evt?role=shadow`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(l) })
async function agent() {
  const r = await fetch(`${RELAIS}/agent?role=shadow&v=1.9.1&cap=voix,pieces,whisper`, { headers: auth }); let reste = ''
  for await (const m of r.body) { reste += new TextDecoder().decode(m); let i
    while ((i = reste.indexOf('\n\n')) >= 0) { const l = reste.slice(0, i).split('\n').find(x => x.startsWith('data: ')); reste = reste.slice(i + 2)
      if (l) { const o = JSON.parse(l.slice(6)); if (o.cmd === 'demander') (async () => {
        await poster([{ k: 'debut', modele: 'sonnet', mobile: true, q: o.t }]); await poster([{ k: 'outil', t: '🔎 cherche dans le projet' }]); await pause(2500)
        for (const t of ['Ton dernier projet, c’est **le jeu de voitures** 🏎️. ', 'Il te reste :\n\n- le menu de pause\n- les sons du moteur\n\n', 'Je m’attaque au menu ?']) { await poster([{ k: 'texte', t }]); await pause(200) }
        await poster([{ k: 'fin' }]) })() } } } }
const b = path.join(os.homedir(), 'AppData/Local/ms-playwright'), d = fs.readdirSync(b).filter(x => /^chromium-\d+$/.test(x)).sort((a, c) => +c.split('-')[1] - +a.split('-')[1])[0]
const nav = await chromium.launch({ executablePath: path.join(b, d, 'chrome-win64/chrome.exe') })
const ctx = await nav.newContext({ ...devices['iPhone 13'], hasTouch: true })
await ctx.addInitScript(([b, c]) => { localStorage.base = b; localStorage.c = c }, [RELAIS, CODE])
const p = await ctx.newPage(); const err = []; p.on('pageerror', e => err.push(e.message))
await p.goto('http://localhost:8796/'); await pause(4200)
console.log('étape sans PC :', await p.evaluate(() => document.body.dataset.etape))
await p.screenshot({ path: path.join(ICI, 'd1-accueil.png') })
agent().catch(() => {})
await p.waitForFunction(() => document.body.dataset.etape === 'chat', null, { timeout: 10000 }); await pause(1800)
await p.screenshot({ path: path.join(ICI, 'd2-vide.png') })
await p.click('.suggestions button:nth-child(2)'); await pause(1200)
await p.screenshot({ path: path.join(ICI, 'd3-reflexion.png') })
await p.waitForFunction(() => !document.body.classList.contains('occupe'), null, { timeout: 10000 }); await pause(800)
await p.screenshot({ path: path.join(ICI, 'd4-reponse.png') })
await p.fill('#saisie', 'Oui vas-y'); await pause(500)
await p.screenshot({ path: path.join(ICI, 'd5-saisie.png') })
console.log('erreurs :', err.length ? err.join('\n') : 'aucune')
await nav.close(); relais.kill(); srv.close(); process.exit(0)
