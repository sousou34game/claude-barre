// verif-plugin : vérifie un plugin/mod Claude Code en une commande (type-check + validate + fins de ligne).
//   node verif-plugin.mjs <dossier du plugin> [--test]
// - tsc avec les types de l'API (.claude-plugin/types si présents, sinon le claude-code.d.ts le plus récent du skill plugin-authoring)
// - `claude plugin validate` avec le claude.exe de l'extension VS Code (celui du PATH est trop vieux)
// - signale les fichiers en CRLF (ont déjà cassé la lecture des leçons) ; --test lance aussi `claude plugin test`
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const a = process.argv.slice(2)
const dossier = path.resolve((a.find(x => !x.startsWith('--')) || '.').replace(/^~(?=[\\/]|$)/, os.homedir()).replace(/^\/([a-zA-Z])\//, '$1:/'))
const H = os.homedir()
let ok = true
const run = (exe, args, opts = {}) => { try { return { code: 0, out: execFileSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, ...opts }) } } catch (e) { return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') } } }
const plusRecent = fichiers => fichiers.filter(f => fs.existsSync(f)).sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0]

// 1. claude.exe de l'extension
const ext = path.join(H, '.vscode/extensions')
const claude = plusRecent(fs.existsSync(ext) ? fs.readdirSync(ext).filter(d => d.startsWith('anthropic.claude-code-')).map(d => path.join(ext, d, 'resources/native-binary/claude.exe')) : [])

// 2. types
let types = path.join(dossier, '.claude-plugin/types/claude-code/index.d.ts')
if (!fs.existsSync(types)) {
  const base = path.join(os.tmpdir(), 'claude/bundled-skills')
  const cands = []
  if (fs.existsSync(base)) for (const v of fs.readdirSync(base)) for (const h of fs.readdirSync(path.join(base, v))) cands.push(path.join(base, v, h, 'plugin-authoring/types/claude-code.d.ts'))
  types = plusRecent(cands)
}
const src = ['hooks', 'types'].map(d => path.join(dossier, d)).filter(d => fs.existsSync(d))
if (!types) console.log('tsc : types de l\'API introuvables (charger une fois le skill plugin-authoring) — étape sautée')
else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verif-plugin-'))
  const g = p => p.replace(/\\/g, '/')
  fs.writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'es2023', lib: ['es2023'], types: [], module: 'esnext', moduleResolution: 'bundler', strict: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment' },
    include: [g(types), ...src.flatMap(d => [g(d) + '/*.ts', g(d) + '/*.tsx'])],
    exclude: src.flatMap(d => [g(d) + '/*.test.ts', g(d) + '/*.test.tsx']),
  }, null, 1))
  const r = run('npx', ['-y', '-p', 'typescript@5.6.3', 'tsc', '-p', path.join(tmp, 'tsconfig.json')], { shell: true, cwd: tmp })
  const errs = r.out.split('\n').filter(l => /error TS/.test(l))
  console.log(errs.length || r.code ? `tsc : ${errs.length} erreur(s)\n${errs.slice(0, 25).map(l => '  ' + l.replace(/\\/g, '/').replace(g(dossier) + '/', '').slice(0, 260)).join('\n')}` : 'tsc : 0 erreur')
  if (errs.length || r.code) ok = false
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. validate (+ test)
if (!claude) console.log('validate : claude.exe de l\'extension VS Code introuvable — étape sautée')
else for (const cmd of ['validate', ...(a.includes('--test') ? ['test'] : [])]) {
  const r = run(claude, ['plugin', cmd, dossier])
  const lignes = r.out.trim().split('\n')
  console.log(`${cmd} : ${r.code ? 'ÉCHEC' : 'OK'}${r.code || lignes.length < 8 ? '\n' + lignes.slice(-25).map(l => '  ' + l.slice(0, 240)).join('\n') : ` (${lignes.length} lignes, fin : ${lignes.at(-1).slice(0, 160)})`}`)
  if (r.code) ok = false
}

// 4. CRLF
const crlf = []
const parcourir = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (/^(node_modules|\.git|types)$/.test(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) parcourir(p); else if (/\.(tsx?|mjs|js|json|md)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('\r\n')) crlf.push(path.relative(dossier, p)) } }
parcourir(dossier)
console.log(crlf.length ? `CRLF : ${crlf.join(', ')} (convertir en LF)` : 'fins de ligne : LF partout')
console.log(ok ? '=> PLUGIN OK' : '=> PROBLÈMES')
process.exit(ok ? 0 : 1)
