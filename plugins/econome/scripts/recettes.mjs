// econome · atelier automatique : extrait les commandes réussies des sessions récentes, par session
//   node recettes.mjs <dossier projects> <jours> → JSON { ok, digest }
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const [, , racine, jours = '10'] = process.argv
const depuis = Date.now() - Number(jours) * 86400000
const sessions = []
for (const d of fs.readdirSync(racine, { withFileTypes: true })) {
  if (!d.isDirectory() || /Temp/i.test(d.name)) continue
  for (const f of fs.readdirSync(path.join(racine, d.name))) {
    const p = path.join(racine, d.name, f)
    if (f.endsWith('.jsonl') && fs.statSync(p).mtimeMs >= depuis) sessions.push(p)
  }
}
const out = []
for (const p of sessions) {
  const appels = new Map(); const ok = []
  let cwd = ''
  const rl = readline.createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })
  for await (const l of rl) {
    if (!l.includes('tool_use') && !l.includes('tool_result')) continue
    let o; try { o = JSON.parse(l) } catch { continue }
    if (o.isSidechain) continue
    cwd = o.cwd || cwd
    for (const c of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (c.type === 'tool_use' && (c.name === 'Bash' || c.name === 'PowerShell')) appels.set(c.id, `${c.name === 'PowerShell' ? 'PS' : 'sh'} | ${(c.input?.description || '').slice(0, 80)} :: ${String(c.input?.command || '').replace(/\s+/g, ' ').slice(0, 260)}`)
      if (c.type === 'tool_result' && appels.has(c.tool_use_id) && !c.is_error) ok.push(appels.get(c.tool_use_id))
    }
  }
  const utiles = ok.filter(x => !/:: (sleep|Start-Sleep|ls|cat|echo|pwd|cd [^;&|]+$)/.test(x))
  if (utiles.length >= 3) out.push(`## session ${path.basename(p).slice(0, 8)} (${cwd})\n` + utiles.slice(-40).join('\n'))
}
let digest = out.join('\n\n')
if (digest.length > 70000) digest = digest.slice(-70000)
console.log(JSON.stringify({ ok: true, sessions: out.length, digest }))
