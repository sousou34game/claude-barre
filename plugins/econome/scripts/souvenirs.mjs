// econome · souvenirs : index léger des anciennes conversations (messages de l'utilisateur + réponses finales)
//   node souvenirs.mjs index <dossier projects> <dossier sortie>
//   node souvenirs.mjs chercher <dossier sortie> <dossier carnets> "<question>"
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const [, , mode, a, b, q] = process.argv
const sansAccent = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

async function indexer(racine, sortie) {
  fs.mkdirSync(sortie, { recursive: true })
  let faits = 0
  for (const d of fs.readdirSync(racine, { withFileTypes: true })) {
    if (!d.isDirectory() || /Temp/i.test(d.name)) continue
    for (const f of fs.readdirSync(path.join(racine, d.name))) {
      if (!f.endsWith('.jsonl')) continue
      const src = path.join(racine, d.name, f)
      const dst = path.join(sortie, f.replace('.jsonl', '.txt'))
      const ms = fs.statSync(src).mtimeMs
      if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= ms) continue
      const blocs = []
      let cwd = '', date = ''
      const rl = readline.createInterface({ input: fs.createReadStream(src, 'utf8'), crlfDelay: Infinity })
      for await (const ligne of rl) {
        if (!ligne.includes('"text"')) continue
        let o; try { o = JSON.parse(ligne) } catch { continue }
        if (o.isSidechain || o.isMeta || o.isCompactSummary) continue
        cwd = o.cwd || cwd; date = (o.timestamp || date).slice(0, 10)
        const c = o.message?.content
        const textes = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text) : []
        for (const t of textes) {
          if (!t || t.startsWith('<') || t.includes('tool_result')) continue
          if (o.type === 'user') blocs.push(`U ${date}: ${t.slice(0, 600).replace(/\s+/g, ' ')}`)
          else if (o.type === 'assistant' && t.length > 40) blocs.push(`A: ${t.slice(0, 1400).replace(/\s+/g, ' ')}`)
        }
      }
      fs.writeFileSync(dst, `# ${f.replace('.jsonl', '')} ${cwd}\n` + blocs.join('\n') + '\n')
      faits++
    }
  }
  console.log(JSON.stringify({ ok: true, indexes: faits }))
}

function chercher(sortie, carnets, question) {
  const mots = [...new Set(sansAccent(question).split(/[^a-z0-9_.-]+/).filter(m => m.length >= 4))]
  if (!mots.length) return console.log(JSON.stringify({ ok: true, extraits: [] }))
  const res = []
  const lire = (fichier, source) => {
    const txt = fs.readFileSync(fichier, 'utf8')
    const lignes = txt.split('\n')
    const entete = lignes[0]
    // un échange = un message U et les réponses A qui suivent
    let ech = []
    const finir = () => {
      if (!ech.length) return
      const t = ech.join('\n'); const n = sansAccent(t)
      let score = 0
      for (const m of mots) if (n.includes(m)) score += 1 + Math.min(3, n.split(m).length - 2) * 0.2
      if (score >= Math.min(2, mots.length)) res.push({ score, source: source || entete, texte: t.slice(0, 1500) })
      ech = []
    }
    for (const l of lignes.slice(1)) { if (l.startsWith('U ')) finir(); ech.push(l) }
    finir()
  }
  for (const f of fs.readdirSync(sortie)) lire(path.join(sortie, f))
  if (fs.existsSync(carnets)) for (const f of fs.readdirSync(carnets)) lire(path.join(carnets, f), `carnet ${f}`)
  res.sort((x, y) => y.score - x.score)
  console.log(JSON.stringify({ ok: true, extraits: res.slice(0, 8) }))
}

if (mode === 'index') await indexer(a, b)
else if (mode === 'chercher') chercher(a, b, q || '')
else console.log(JSON.stringify({ ok: false, erreur: 'mode inconnu' }))
