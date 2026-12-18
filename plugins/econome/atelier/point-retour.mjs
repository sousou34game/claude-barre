// point-retour : sauvegarde avant une modification risquée, restauration en un geste.
//   node point-retour.mjs creer <nom> <chemin> [<chemin>…]   copie fichiers/dossiers (sans node_modules, .git, dist, build…)
//   node point-retour.mjs lister                               derniers points de retour
//   node point-retour.mjs diff <nom>                           fichiers modifiés / ajoutés / supprimés depuis
//   node point-retour.mjs restaurer <nom> [--sec]              remet les fichiers sauvegardés (--sec : sans sauvegarder l'état actuel avant)
// <nom> peut être un début de nom ou « dernier ». Stockage : ~/.claude/sauvegardes/<date>-<nom>/
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

const RACINE = path.join(os.homedir(), '.claude/sauvegardes')
const IGNORE = /^(node_modules|\.git|dist|build|target|bin|obj|\.next|__pycache__|\.venv|venv)$/
const [, , action, nom, ...chemins] = process.argv
const ch = p => path.resolve(p.replace(/^~(?=[\\/]|$)/, os.homedir()).replace(/^\/([a-zA-Z])\//, '$1:/'))
const hash = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')
const liste = (src, base = src, out = []) => {
  if (!fs.existsSync(src)) return out
  if (fs.statSync(src).isFile()) { out.push(path.relative(base, src) || path.basename(src)); return out }
  for (const e of fs.readdirSync(src, { withFileTypes: true })) { if (IGNORE.test(e.name)) continue; const p = path.join(src, e.name); e.isDirectory() ? liste(p, base, out) : out.push(path.relative(base, p)) }
  return out
}
const points = () => fs.existsSync(RACINE) ? fs.readdirSync(RACINE).filter(d => fs.existsSync(path.join(RACINE, d, 'manifeste.json'))).sort() : []
const trouver = n => { const p = points(); const r = n === 'dernier' ? p.at(-1) : p.filter(d => d.includes(n)).at(-1); if (!r) { console.log(`point « ${n} » introuvable`); process.exit(1) } return path.join(RACINE, r) }

function creer(n, cs) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-')
  const dest = path.join(RACINE, `${stamp}-${n.replace(/[^\w.-]/g, '_')}`)
  const man = { cree: new Date().toISOString(), elements: [] }
  let n_ = 0, taille = 0
  cs.map(ch).forEach((src, i) => {
    if (!fs.existsSync(src)) { console.log(`absent, ignoré : ${src}`); return }
    const estFichier = fs.statSync(src).isFile()
    const fichiers = estFichier ? [path.basename(src)] : liste(src)
    const base = estFichier ? path.dirname(src) : src
    for (const f of fichiers) { const d = path.join(dest, String(i), f); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(path.join(base, f), d); n_++; taille += fs.statSync(d).size }
    man.elements.push({ i, source: src, fichier: estFichier, fichiers })
  })
  fs.writeFileSync(path.join(dest, 'manifeste.json'), JSON.stringify(man, null, 1))
  console.log(`point de retour : ${dest}\n${n_} fichiers, ${(taille / 1e6).toFixed(1)} Mo — restaurer : node point-retour.mjs restaurer ${path.basename(dest)}`)
  return dest
}

if (action === 'creer' && nom && chemins.length) creer(nom, chemins)
else if (action === 'lister') { for (const d of points().slice(-15)) { const m = JSON.parse(fs.readFileSync(path.join(RACINE, d, 'manifeste.json'))); console.log(`${d}  ←  ${m.elements.map(e => e.source).join(', ')}`) } }
else if ((action === 'diff' || action === 'restaurer') && nom) {
  const dir = trouver(nom); const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifeste.json')))
  const diffs = []
  for (const e of m.elements) {
    const base = e.fichier ? path.dirname(e.source) : e.source
    const actuels = new Set(e.fichier ? [path.basename(e.source)].filter(f => fs.existsSync(path.join(base, f))) : liste(e.source))
    for (const f of e.fichiers) { const cur = path.join(base, f); if (!fs.existsSync(cur)) diffs.push(['supprimé', cur, e, f]); else if (hash(cur) !== hash(path.join(dir, String(e.i), f))) diffs.push(['modifié', cur, e, f]); actuels.delete(f) }
    for (const f of actuels) diffs.push(['ajouté', path.join(base, f), e, f])
  }
  if (action === 'diff') { console.log(diffs.length ? diffs.map(([k, p]) => `${k.padEnd(9)} ${p}`).join('\n') : 'aucune différence'); process.exit(0) }
  if (!diffs.length) { console.log('déjà identique au point de retour'); process.exit(0) }
  if (!process.argv.includes('--sec')) creer('avant-restauration', m.elements.map(e => e.source))
  let r = 0
  for (const [k, cur, e, f] of diffs) { if (k === 'ajouté') continue; fs.mkdirSync(path.dirname(cur), { recursive: true }); fs.copyFileSync(path.join(dir, String(e.i), f), cur); r++ }
  const ajoutes = diffs.filter(d => d[0] === 'ajouté')
  console.log(`restauré : ${r} fichiers depuis ${path.basename(dir)}${ajoutes.length ? `\nfichiers ajoutés depuis (laissés en place) :\n${ajoutes.map(d => '  ' + d[1]).join('\n')}` : ''}`)
}
else { console.log('usage : node point-retour.mjs creer <nom> <chemins…> | lister | diff <nom> | restaurer <nom> [--sec]'); process.exit(2) }
