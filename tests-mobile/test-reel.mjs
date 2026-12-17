// Test réel : page en ligne + relais Railway + Shadow (Hey Claude 1.9.0, Whisper, Claude).
import { chromium, devices } from 'file:///C:/Users/Shadow/.claude/econome/outils/node_modules/playwright-core/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const ICI = path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w:)/, '$1')
const CODE = fs.readFileSync(path.join(os.homedir(), '.relais-code.txt'), 'utf8').trim()
const pause = ms => new Promise(r => setTimeout(r, ms))
const b = path.join(os.homedir(), 'AppData/Local/ms-playwright'), d = fs.readdirSync(b).filter(x => /^chromium-\d+$/.test(x)).sort((a, c) => +c.split('-')[1] - +a.split('-')[1])[0]
const nav = await chromium.launch({ executablePath: path.join(b, d, 'chrome-win64/chrome.exe'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + path.join(ICI, 'dictee.wav'), '--autoplay-policy=no-user-gesture-required'] })
const ctx = await nav.newContext({ ...devices['iPhone 13'], permissions: ['microphone'] })
await ctx.addInitScript(c => { localStorage.c = c; localStorage.voix = '1'; localStorage.choix = 'shadow' }, CODE)
const p = await ctx.newPage()
const erreurs = []
p.on('pageerror', e => erreurs.push('exception ' + e.message))
await p.exposeFunction('noterVoix', () => { voix++ })
let voix = 0
await p.addInitScript(() => { const o = window.Audio; window.Audio = function (...a) { const x = new o(...a); const pl = x.play.bind(x); x.play = () => { if (!String(x.src).startsWith('data:audio/wav')) window.noterVoix(); return pl() }; return x } })
await p.goto('https://sousou34game.github.io/hey-claude-mobile/?v=' + Date.now())
await p.waitForFunction(() => document.body.dataset.etape === 'chat', null, { timeout: 15000 })
console.log('page en conversation avec', await p.textContent('#nom-pc'))
// 1) dictée réelle (Whisper sur Shadow)
const t0 = Date.now()
await p.click('#envoyer')
await p.waitForFunction(() => document.body.classList.contains('enreg'), null, { timeout: 5000 })
await pause(5000)
await p.click('#enreg-ok')
await p.waitForFunction(() => document.body.classList.contains('transcrit'), null, { timeout: 10000 })
await p.waitForFunction(() => !document.body.classList.contains('transcrit'), null, { timeout: 120000 })
console.log(`dictée (${((Date.now() - t0) / 1000).toFixed(1)} s) :`, JSON.stringify(await p.inputValue('#saisie')))
// 2) photo + question réelle à Claude, avec la voix
await p.fill('#saisie', 'Test de la voix depuis le téléphone : réponds juste bonjour en deux phrases courtes.')
const t1 = Date.now()
await p.click('#envoyer')
await p.waitForFunction(() => { const r = [...document.querySelectorAll('.echange .r')].pop(); return r && !r.querySelector('.activite') && r.querySelector('.txt').textContent.length > 5 && document.querySelector('.echange:last-child .q')?.textContent.includes('Test de la voix') }, null, { timeout: 180000 })
await pause(6000)
console.log(`réponse (${((Date.now() - t1) / 1000).toFixed(1)} s) :`, JSON.stringify((await p.textContent('.echange:last-child .r .txt')).slice(0, 300)))
console.log('modèle :', await p.textContent('.echange:last-child .r .modele'), '· morceaux de voix joués :', voix)
await p.screenshot({ path: path.join(ICI, 'reel.png') })
console.log('erreurs :', erreurs.length ? erreurs.join('\n') : 'aucune')
await nav.close()
