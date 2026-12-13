// Générateur de carte du code : 100 % local, zéro token.
// Pour chaque fichier : sections, fonctions, classes, méthodes, constantes,
// ids HTML, @media CSS, avec leur numéro de ligne exact.

export type Fichier = { chemin: string; texte: string }

export const EXTENSIONS = /\.(m?js|cjs|jsx|tsx?|css|html?|py|vue|svelte)$/i
export const DOSSIERS_IGNORES = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'vendor', 'coverage',
  '.next', '.cache', 'fonts', 'icons', 'images', 'img', '__pycache__', '.venv', 'venv', 'AppData',
])
export const TAILLE_MAX = 300_000 // au-delà : bibliothèque copiée, pas du code du projet

const MOTS_CLES = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try'])

const RE_SECTION = /^\s*(?:\/\/+|\/\*+|<!--|#)\s*[-=─━#*~]{3,}\s*(.+?)\s*[-=─━#*~]{3,}\s*(?:\*+\/|-->)?\s*$/
const RE_SECTION_BLOC = /^(?:\/\*+|<!--)\s*([^*\-=<>][^*]{2,70}?)\s*(?:\*+\/|-->)\s*$/ // /* Titre */ en colonne 0
const RE_FONCTION = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(([^)]*)/
const RE_FLECHE = /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:function\b[^(]*\(([^)]*)|\(([^)]*)\)\s*=>|([\w$]+)\s*=>)/
const RE_CLASSE = /^\s*(?:export\s+)?(?:default\s+)?class\s+([\w$]+)/
const RE_METHODE = /^(\s{2,8})(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([\w$]+)\s*\(([^)]*)\)\s*\{\s*$/
const RE_PROPRIETE_FN = /^(\s{2,8})([\w$]+)\s*:\s*(?:async\s+)?(?:function\s*\(([^)]*)|\(([^)]*)\)\s*=>)/
const RE_DECL_RACINE = /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=/
const RE_PY = /^(\s*)(?:async\s+)?(def|class)\s+(\w+)\s*(\([^)]*\))?/
const RE_MEDIA = /^\s*@(media|keyframes|supports|container)\s+([^{]+)/
const RE_ID = /<([a-zA-Z][\w-]*)\b[^>]*\bid\s*=\s*["']([^"']+)["']/g
const RE_SCRIPT = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/

const court = (s: string, n = 40) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

type Entree = { ligne: number; texte: string; niveau: 0 | 1 } // niveau 1 = détail retiré en premier si trop long

export function entreesFichier(chemin: string, texte: string): Entree[] {
  const lignes = texte.split(/\r?\n/)
  const ext = (chemin.match(/\.(\w+)$/)?.[1] ?? '').toLowerCase()
  const estCss = ext === 'css'
  const estHtml = ext === 'html' || ext === 'htm'
  const estPy = ext === 'py'
  const out: Entree[] = []
  const ids: { ligne: number; t: string }[] = []

  lignes.forEach((l, i) => {
    const n = i + 1
    if (l.length > 400) return // ligne minifiée
    let m: any // groupes de regex : toujours présents quand le motif correspond

    if ((m = l.match(RE_SECTION)) && m[1].length > 1) return void out.push({ ligne: n, texte: '§ ' + court(m[1], 60), niveau: 0 })
    if ((estCss || estHtml) && (m = l.match(RE_SECTION_BLOC))) return void out.push({ ligne: n, texte: '§ ' + court(m[1], 60), niveau: 0 })

    if (estCss) {
      if ((m = l.match(RE_MEDIA))) out.push({ ligne: n, texte: '@' + m[1] + ' ' + court(m[2], 50), niveau: 1 })
      return
    }
    if (estPy) {
      if ((m = l.match(RE_PY))) out.push({ ligne: n, texte: (m[2] === 'class' ? 'class ' : '') + m[3] + (m[4] ? '(' + court(m[4].slice(1, -1)) + ')' : ''), niveau: m[1].length ? 1 : 0 })
      return
    }
    if (estHtml) {
      if ((m = l.match(RE_SCRIPT))) out.push({ ligne: n, texte: 'script ' + m[1], niveau: 0 })
      for (const id of l.matchAll(RE_ID)) ids.push({ ligne: n, t: id[1]!.toLowerCase() + '#' + id[2] })
    }

    if ((m = l.match(RE_CLASSE))) return void out.push({ ligne: n, texte: 'class ' + m[1], niveau: 0 })
    if ((m = l.match(RE_FONCTION))) return void out.push({ ligne: n, texte: m[1] + '(' + court(m[2]) + ')', niveau: 0 })
    if ((m = l.match(RE_FLECHE))) return void out.push({ ligne: n, texte: m[1] + '(' + court(m[2] ?? m[3] ?? m[4] ?? '') + ') =>', niveau: /^\S/.test(l) ? 0 : 1 })
    if ((m = l.match(RE_METHODE)) && !MOTS_CLES.has(m[2])) return void out.push({ ligne: n, texte: '.' + m[2] + '(' + court(m[3]) + ')', niveau: 1 })
    if ((m = l.match(RE_PROPRIETE_FN))) return void out.push({ ligne: n, texte: '.' + m[2] + '(' + court(m[3] ?? m[4] ?? '') + ')', niveau: 1 })
    if (!estHtml && (m = l.match(RE_DECL_RACINE))) out.push({ ligne: n, texte: m[1], niveau: 1 })
  })

  // ids HTML : regroupés par paquets pour rester compact
  for (let k = 0; k < ids.length; k += 6) {
    const paquet = ids.slice(k, k + 6)
    const l0 = paquet[0]!.ligne
    out.push({ ligne: l0, texte: paquet.map(x => x.t + (x.ligne !== l0 ? ':' + x.ligne : '')).join(' '), niveau: 1 })
  }
  return out.sort((a, b) => a.ligne - b.ligne)
}

export function construireCarte(projet: string, fichiers: Fichier[], date: string): string {
  const blocs: string[] = []
  for (const f of [...fichiers].sort((a, b) => a.chemin.localeCompare(b.chemin))) {
    const nb = f.texte.split(/\r?\n/).length
    let e = entreesFichier(f.chemin, f.texte)
    if (e.length > 220) e = e.filter(x => x.niveau === 0)
    blocs.push(`## ${f.chemin} (${nb} l.)` + (e.length ? '\n' + e.map(x => `${x.ligne} ${x.texte}`).join('\n') : ''))
  }
  return [
    `# Carte du code : ${projet}`,
    `Générée ${date} par econome (${fichiers.length} fichiers). Format : <ligne> <élément>. § = section, .x() = méthode, tag#id = élément HTML.`,
    `Usage : repère la ligne ici, puis Read avec offset/limit autour. Ne lis pas un fichier entier sans raison.`,
    '',
    blocs.join('\n\n'),
    '',
  ].join('\n')
}
