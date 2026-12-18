// econome · test de bout en bout : pilote une session claude (stream-json) message par message.
//   node tester.mjs <claude.exe> <cwd> <scenario.json> <journal-sortie.jsonl>
// scenario : [{ "texte": "...", "pauseAvantMs": 0, "resultats": 1 }]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
const [, , exe, cwd, fichierScenario, sortie] = process.argv
const scenario = JSON.parse(fs.readFileSync(fichierScenario, 'utf8'))
const p = spawn(exe, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'], { cwd, env: { ...process.env, ECONOME_TEST: '1' } })
const log = fs.createWriteStream(sortie)
let tampon = '', attente = null, resultats = 0
const outils = []
p.stdout.on('data', d => {
  tampon += d
  let i
  while ((i = tampon.indexOf('\n')) >= 0) {
    const l = tampon.slice(0, i); tampon = tampon.slice(i + 1)
    log.write(l + '\n')
    let o; try { o = JSON.parse(l) } catch { continue }
    if (o.type === 'assistant') for (const c of o.message?.content ?? []) if (c.type === 'tool_use') outils.push(c.name + ' ' + JSON.stringify(c.input).slice(0, 90))
    if (o.type === 'result') { resultats++; console.log(`  ↳ résultat : ${String(o.result ?? '').replace(/\s+/g, ' ').slice(0, 600)}`); attente?.() }
  }
})
p.stderr.on('data', d => { if (!/sign-in/.test(String(d))) process.stderr.write(d) })
const dormir = ms => new Promise(r => setTimeout(r, ms))
for (const [n, m] of scenario.entries()) {
  if (m.pauseAvantMs) { console.log(`… pause ${m.pauseAvantMs / 1000} s`); await dormir(m.pauseAvantMs) }
  console.log(`\n▶ M${n + 1} : ${m.texte.slice(0, 90)}`)
  outils.length = 0
  const vise = resultats + (m.resultats ?? 1)
  p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: m.texte } }) + '\n')
  const debut = Date.now()
  while (resultats < vise && Date.now() - debut < (m.maxMs ?? 400000)) await new Promise(r => { attente = r; setTimeout(r, 2000) })
  if (outils.length) console.log('  outils : ' + outils.join(' | '))
}
p.stdin.end()
await dormir(3000); p.kill()
