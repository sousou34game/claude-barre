// transcripts : interroge les anciennes conversations Claude Code (~/.claude/projects/*/*.jsonl) sans écrire de Python à chaque fois.
//   node transcripts.mjs sessions                    liste : date, projet, nb de messages/appels, premier message
//   node transcripts.mjs messages [motif]            messages de l'utilisateur (filtrés par regex)
//   node transcripts.mjs commandes [motif]           commandes Bash/PowerShell lancées (+ description)
//   node transcripts.mjs outils                      appels par outil, erreurs, images lues
//   node transcripts.mjs cherche <regex>             tout texte (messages, réponses, commandes) qui correspond
//   node transcripts.mjs stats                       tokens : contexte moyen, cache lu/écrit, sortie, par modèle
// Filtres : --depuis 2026-12-01 (ou 7j) · --projet motif · --session id · --max 60
// Les conversations reprises recopient l'historique : chaque élément n'est compté qu'une fois.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'

const a = process.argv.slice(2)
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d }
const [action = 'sessions', motifBrut] = a.filter((x, i) => !x.startsWith('--') && !['--depuis', '--projet', '--session', '--max'].includes(a[i - 1]))
const motif = motifBrut ? new RegExp(motifBrut, 'i') : null
const max = Number(opt('--max', 60))
const dep = opt('--depuis', '30j')
const depuis = /^\d+j$/.test(dep) ? Date.now() - parseInt(dep) * 86400000 : Date.parse(dep)
const racine = path.join(os.homedir(), '.claude/projects')
const fichiers = []
for (const d of fs.readdirSync(racine, { withFileTypes: true })) {
  if (!d.isDirectory() || (opt('--projet') && !d.name.toLowerCase().includes(opt('--projet').toLowerCase()))) continue
  for (const f of fs.readdirSync(path.join(racine, d.name))) {
    const p = path.join(racine, d.name, f)
    if (f.endsWith('.jsonl') && (!opt('--session') || f.includes(opt('--session'))) && fs.statSync(p).mtimeMs >= depuis) fichiers.push(p)
  }
}
fichiers.sort((x, y) => fs.statSync(x).mtimeMs - fs.statSync(y).mtimeMs)
const vus = new Set(); const sorties = []; const cpt = new Map()
const inc = (k, n = 1) => cpt.set(k, (cpt.get(k) || 0) + n)
const court = s => s.replace(/\s+/g, ' ').trim()
const proj = p => path.basename(path.dirname(p)).replace(/^[a-z]--Users-[^-]+-?/i, '').replace(/^Desktop-/, '') || 'perso'
const texteDe = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text || '').join(' ') : ''

for (const p of fichiers) {
  let nMsg = 0, nApp = 0, premier = '', date = ''
  const rl = readline.createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })
  for await (const l of rl) {
    let o; try { o = JSON.parse(l) } catch { continue }
    if (o.isSidechain || !o.message) continue
    const cle = o.uuid || o.message.id
    const neuf = !vus.has(cle); vus.add(cle)
    const ts = (o.timestamp || '').slice(0, 16).replace('T', ' ')
    if (!date && ts) date = ts
    const m = o.message
    if (o.type === 'user' && typeof m.content === 'string' && !/^<|^This session|^\[Request interrupted/.test(m.content)) {
      if (!neuf) continue
      nMsg++; if (!premier) premier = court(m.content).slice(0, 90)
      if (action === 'messages' && (!motif || motif.test(m.content))) sorties.push(`${ts} [${proj(p)}] ${court(m.content).slice(0, 300)}`)
      if (action === 'cherche' && motif?.test(m.content)) sorties.push(`${ts} [${proj(p)}] UTILISATEUR : ${court(m.content).slice(0, 300)}`)
    }
    if (o.type === 'assistant' && neuf) {
      const u = m.usage
      if (action === 'stats' && u) { inc('appels API'); inc('cache lu', u.cache_read_input_tokens || 0); inc('cache écrit', u.cache_creation_input_tokens || 0); inc('entrée', u.input_tokens || 0); inc('sortie', u.output_tokens || 0); inc('modèle ' + (m.model || '?')) }
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c.type === 'text' && action === 'cherche' && motif?.test(c.text)) { const i = c.text.search(motif); sorties.push(`${ts} [${proj(p)}] CLAUDE : …${court(c.text.slice(Math.max(0, i - 120), i + 200))}…`) }
        if (c.type !== 'tool_use' || vus.has(c.id)) continue
        vus.add(c.id); nApp++
        inc('outil ' + c.name.replace(/^mcp__([^_]+(?:_[^_]+)*)__.*/, 'mcp:$1'))
        if (c.name === 'Read' && /\.(png|jpe?g|webp|gif)$/i.test(c.input?.file_path || '')) inc('images lues')
        const cmd = c.input?.command
        if (cmd && (action === 'commandes' || action === 'cherche') && (!motif || motif.test(cmd) || motif.test(c.input?.description || ''))) sorties.push(`${ts} [${proj(p)}] ${c.name === 'PowerShell' ? 'PS' : 'sh'} ${c.input?.description ? '« ' + c.input.description + ' » ' : ''}:: ${court(cmd).slice(0, 260)}`)
      }
    }
    if (o.type === 'user' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result' && c.is_error && !vus.has('e' + c.tool_use_id)) { vus.add('e' + c.tool_use_id); inc('résultats en erreur') }
  }
  if (action === 'sessions' && nMsg + nApp) sorties.push(`${date} ${proj(p).padEnd(18).slice(0, 18)} ${String(nMsg).padStart(3)} msg ${String(nApp).padStart(5)} appels  ${path.basename(p, '.jsonl').slice(0, 8)}  ${premier}`)
}
if (action === 'outils' || action === 'stats') {
  const k = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' G' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e3 ? (n / 1e3).toFixed(1) + ' k' : String(n)
  for (const [c, v] of [...cpt].sort((x, y) => y[1] - x[1])) console.log(`${k(v).padStart(9)}  ${c}`)
  if (action === 'stats' && cpt.get('appels API')) console.log(`contexte moyen ≈ ${k(Math.round(((cpt.get('cache lu') || 0) + (cpt.get('cache écrit') || 0) + (cpt.get('entrée') || 0)) / cpt.get('appels API')))} tokens`)
} else {
  console.log(sorties.length > max ? `${sorties.length} résultats, ${max} derniers (--max pour plus) :` : `${sorties.length} résultat(s) :`)
  console.log(sorties.slice(-max).join('\n'))
}
console.log(`(${fichiers.length} conversations lues)`)
