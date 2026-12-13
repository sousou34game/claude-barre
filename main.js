// Hey Claude : app invisible. Raccourci global → logo + barre en bas au centre de l'écran,
// la demande part à Claude Code (mode headless, avec tes plugins), la réponse s'affiche et est lue à voix haute.
const { app, BrowserWindow, globalShortcut, ipcMain, screen, Tray, Menu, nativeImage, shell, Notification } = require('electron')
const { spawn, execFile } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const readline = require('node:readline')

const DOSSIER = __dirname
// même dossier de données qu'avant le changement de nom (« Barre Claude » → « Hey Claude »)
app.setPath('userData', path.join(app.getPath('appData'), 'claude-barre'))
// données (config, journal, petits outils) : à côté du code en développement, dans le profil une fois installée
const DONNEES = app.isPackaged ? app.getPath('userData') : __dirname
fs.mkdirSync(DONNEES, { recursive: true })
// fichiers que Python doit lire hors de l'archive asar
const HORS_ASAR = DOSSIER.replace(/app\.asar$/, 'app.asar.unpacked')
const CONFIG = lireConfig()
const LARGEUR = 760
let HAUTEUR = 150 // suit le contenu (message « taille » de la page)
let zone = null
const JOURNAL = path.join(DONNEES, 'barre.log')
function noter(t) { try { fs.appendFileSync(JOURNAL, `${new Date().toISOString().slice(0, 19)} ${t}
`) } catch { /* rien */ } }

function lireConfig() {
  const def = {
    raccourci: 'Control+Space',
    raccourciSecours: 'Control+Shift+Space',
    voix: 'fr-FR-VivienneMultilingualNeural',
    debitVoix: '+0%',
    voixActive: true,
    dossierTravail: os.homedir(),
    nouvelleConversationApresMin: 30,
  }
  try { return { ...def, ...JSON.parse(fs.readFileSync(path.join(DONNEES, 'config.json'), 'utf8')) } }
  catch { fs.writeFileSync(path.join(DONNEES, 'config.json'), JSON.stringify(def, null, 2)); return def }
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0) }
app.setAppUserModelId('claude.barre')

let win, tray
let visible = false
let occupe = false     // une demande tourne
let parle = false      // la voix parle (renvoyé par la page)

// ───────── fenêtre ─────────
function creerFenetre() {
  win = new BrowserWindow({
    width: LARGEUR, height: HAUTEUR, show: false, frame: false, transparent: true, resizable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, focusable: true, fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(DOSSIER, 'preload.js'), backgroundThrottling: false },
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.loadFile(path.join(DOSSIER, 'index.html'))
  // un fichier lâché ne doit jamais remplacer la page
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // clic ailleurs = la barre s'en va (Claude continue de travailler et de parler, Ctrl+Espace la ramène)
  win.on('focus', () => { aEuFocus = true })
  // clic ailleurs = la barre s'en va. Mais si la souris bouge juste après (on attrape un fichier pour le glisser
  // dans la barre), on la laisse ouverte tant que la souris bouge. Surveille aussi le cas où Windows n'a jamais
  // donné le focus à l'ouverture (aucun « blur » n'arrive alors).
  let perdu = 0, p0 = null, pDer = null, dernierMouv = 0, bouge = false
  setInterval(() => {
    if (!visible || glisse) { perdu = 0; return }
    if (win.isFocused()) { aEuFocus = true; perdu = 0; return }
    if (!aEuFocus) return
    const p = screen.getCursorScreenPoint(), t = Date.now()
    if (!perdu) { perdu = t; p0 = pDer = p; dernierMouv = t; bouge = false; return }
    if (Math.hypot(p.x - p0.x, p.y - p0.y) > 8) bouge = true
    if (p.x !== pDer.x || p.y !== pDer.y) { dernierMouv = t; pDer = p }
    // distance du curseur à la barre : un fichier glissé s'en rapproche, un clic ailleurs suivi d'un geste s'en éloigne
    const b = win.getBounds(), dist = q => Math.hypot(Math.max(b.x - q.x, 0, q.x - b.x - b.width), Math.max(b.y - q.y, 0, q.y - b.y - b.height))
    if (!bouge && t - perdu > 220) cacher()
    else if (bouge && (t - dernierMouv > 2500 || dist(p) > dist(p0) + 60)) cacher()
  }, 80)
}
let glisse = false, aEuFocus = false, ouvertA = 0

function placer() {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const z = d.workArea
  zone = z
  win.setBounds({ x: Math.round(z.x + (z.width - LARGEUR) / 2), y: Math.round(z.y + z.height - HAUTEUR), width: LARGEUR, height: HAUTEUR })
}

function montrer() {
  placer()
  visible = true
  aEuFocus = false; ouvertA = Date.now()
  win.showInactive()
  win.show()
  win.focus()
  app.focus({ steal: true })
  win.webContents.send('ouvrir')
  coucou()
  for (const ms of [60, 200, 500]) setTimeout(() => { if (visible && !win.isFocused() && !glisse) { win.focus(); app.focus({ steal: true }) } }, ms)
}

function cacher() {
  if (!visible) return
  visible = false
  win.webContents.send('fermer')
  setTimeout(() => { if (!visible) win.hide() }, 320)
}

function basculer() { visible ? cacher() : montrer() }

// ───────── Claude Code (headless, flux JSON) ─────────
function cheminClaude() {
  const ext = path.join(os.homedir(), '.vscode', 'extensions')
  try {
    const v = fs.readdirSync(ext).filter(n => /^anthropic\.claude-code-[\d.]+-win32-x64$/.test(n))
      .sort((a, b) => cmpVersion(a.match(/[\d.]+(?=-win32)/)[0], b.match(/[\d.]+(?=-win32)/)[0]))
    for (const n of v.reverse()) {
      const exe = path.join(ext, n, 'resources', 'native-binary', 'claude.exe')
      if (fs.existsSync(exe)) return exe
    }
  } catch { /* pas d'extension */ }
  return 'claude'
}
function cmpVersion(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0)
  return 0
}

const CONSIGNE_VOIX = `Tu es interrogé depuis « Hey Claude » : une barre flottante ouverte par raccourci clavier, hors de VS Code. TOUT le texte que tu écris est lu à voix haute à l'utilisateur, au fur et à mesure : écris comme tu parlerais à un ami à côté de toi.
- Français oral, naturel et simple, en le tutoyant. Phrases courtes. Aucun jargon technique : jamais de nom d'outil, de commande, de chemin de fichier, de code, d'API ou d'identifiant (dis « le Bloc-notes », « ton fichier de réglages », « internet »).
- Pas de markdown, pas de liste, pas de titre, pas d'emoji.
- Question simple : réponds directement en 1 à 3 phrases.
- Tâche avec des actions (piloter le PC, chercher, régler, modifier) : fais-la vraiment avec tes outils, et RACONTE-la : avant chaque étape importante, une phrase courte qui dit ce que tu fais et pourquoi, comme « Ok, j'ouvre le Bloc-notes. », « Ça n'a pas marché, j'essaie autrement. ». Pas plus d'une phrase par étape, et ne répète jamais la même phrase.
- Quand tu pilotes le PC, tu travailles en DUO avec Mini : un petit personnage Claude à l'écran, avec une voix de petite fille, qui fait les clics et les frappes et réagit toute seule (« D'accord, j'y vais ! », « Clic ! », « Et voilà ! »). Vous êtes deux collègues complices : parle-lui de temps en temps, brièvement et avec chaleur (« Mini, tu peux ouvrir le menu ? », « Bien joué Mini ! »), mais ne décris pas chaque clic, elle le montre déjà. Ne parle jamais à sa place.
- Création ou amélioration de quelque chose de visible (app, site, jeu, interface, image, 3D) : MONTRE l'avancement. Après chaque étape importante, regarde le résultat en image (capture de la page ou de l'appli, rendu) : chaque image que tu regardes s'affiche dans la barre, sous tes mots. Annonce-le simplement (« Je te montre où j'en suis. »).
- Termine par une phrase claire sur le résultat (« Voilà, c'est écrit dans le Bloc-notes. ») et, s'il y a un souci ou une décision à prendre, dis-le simplement.`

let session = { id: null, derniere: 0, conv: null }   // conv = clé de la conversation dans l'historique

// ───────── moteur : UN processus Claude Code gardé ouvert et prêt (stream-json en entrée) ─────────
// Avant : un claude.exe lancé à chaque demande = ~12 s de démarrage (plugins, serveurs MCP) avant le 1er mot.
// Maintenant : le processus suivant est déjà chaud ; seuls les plugins utiles à la barre (pilote) sont chargés,
// sans serveurs MCP ; le modèle est choisi ici instantanément (le routeur econome coûtait ~1,5 s par demande).
let moteur = null   // { p, session, modele, enCours }
function reglagesMoteur() {
  const plugins = {}
  try {
    const st = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8'))
    for (const k of Object.keys(st.enabledPlugins || {})) plugins[k] = /^pilote@/.test(k)
  } catch { /* réglages illisibles : on garde ceux de l'utilisateur */ }
  for (const k of ['econome@mes-plugins', 'econome@claude-barre', 'sculpteur@mes-plugins']) plugins[k] = false
  return JSON.stringify({ enabledPlugins: plugins, modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'medium' }, 'claude-opus-5-5': { effortLevel: 'medium' } } })
}
// demande simple (question, réglage, pilotage) → Sonnet ; code, création, projet → Opus
function choisirModele(texte) {
  return texte.length > 400 || /\b(code|coder|programme|programmer|script|appli|application|site|jeu|bug|bugs|d[ée]bogue|d[ée]veloppe|projet|fonction|refais|am[ée]liore|construis|cr[ée]e[rz]? (une|un|moi)|modifie le|plugin|3d|blender)\b/i.test(texte) ? 'opus' : 'sonnet'
}
function lancerMoteur(reprise) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'bypassPermissions', '--append-system-prompt', CONSIGNE_VOIX,
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--settings', reglagesMoteur(), '--model', 'sonnet']
  if (reprise) args.push('--resume', reprise)
  let p
  try { p = spawn(cheminClaude(), args, { cwd: CONFIG.dossierTravail, windowsHide: true, env: { ...process.env, CLAUDE_BARRE: '1' } }) }
  catch (err) { noter('moteur : ' + err); return null }
  const m = { p, session: reprise || null, modele: 'sonnet', enCours: false, erreurs: '' }
  moteur = m
  p.stderr.on('data', d => { m.erreurs = (m.erreurs + d).slice(-2000) })
  p.stdin.on('error', () => { /* processus mort : géré à la fermeture */ })
  readline.createInterface({ input: p.stdout }).on('line', ligne => {
    let j
    try { j = JSON.parse(ligne) } catch { return }
    if (j.session_id) m.session = j.session_id
    if (moteur !== m || !m.enCours) return
    traiter(j)
    if (j.type === 'result') finTour(m, 0)
  })
  p.on('close', code => {
    if (m.enCours) { if (!finRecue) envoyer({ k: 'erreur', t: m.erreurs.trim().split('\n').pop() || `Claude s'est arrêté (code ${code})` }); finTour(m, code) }
    if (moteur === m) { moteur = null; if (!quitter) setTimeout(() => { if (!moteur && !quitter) lancerMoteur(session.id) }, 1500) }
  })
  return m
}
let quitter = false
// conversation changée (nouvelle, historique) : le moteur chaud suit tout de suite
function prechauffer() {
  if (occupe || quitter) return
  if (!moteur || (moteur.session || null) !== (session.id || null)) { tuerMoteur(); lancerMoteur(session.id) }
}
function tuerMoteur() {
  const m = moteur
  moteur = null
  if (m && m.p && m.p.pid) { m.enCours = false; execFile('taskkill', ['/pid', String(m.p.pid), '/T', '/F'], () => {}) }
}
function demander(texte) {
  if (occupe) arreter()
  const maintenant = Date.now()
  if (maintenant - session.derniere > CONFIG.nouvelleConversationApresMin * 60000) { session.id = null; session.conv = null }
  session.derniere = maintenant
  // le moteur chaud doit être sur la bonne conversation (nouvelle, reprise depuis l'historique…)
  if (!moteur || (moteur.session || null) !== (session.id || null) || moteur.p.exitCode !== null) { tuerMoteur(); lancerMoteur(session.id) }
  if (!moteur) { envoyer({ k: 'erreur', t: 'Claude Code introuvable' }); return }
  const m = moteur
  const modele = choisirModele(texte)
  if (modele !== m.modele) { m.modele = modele; m.p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'm' + maintenant, request: { subtype: 'set_model', model: modele } }) + '\n') }
  noter(`demande (${modele}) : ${texte.slice(0, 80)}`)
  occupe = true; m.enCours = true; finRecue = false
  envoyer({ k: 'debut', nouvelle: !session.id })
  m.p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: texte } }) + '\n')
}
function finTour(m, code) {
  if (!m.enCours) return
  m.enCours = false
  occupe = false
  noter(`claude fini code=${code} session=${session.id}`)
  envoyer({ k: 'fin' })
  finRecue = false
  // la barre a été fermée pendant le travail : petite notification, un clic la rouvre sur la réponse
  if (!visible && Notification.isSupported()) {
    const corps = derniereReponse.replace(/```[\s\S]*?```/g, ' ').replace(/[*#`_>]/g, '').replace(/\s+/g, ' ').trim()
    const n = new Notification({ title: 'Hey Claude a fini', body: corps.length > 180 ? corps.slice(0, 177) + '…' : corps || 'Réponse prête.', silent: true, icon: path.join(DOSSIER, 'build', 'icon.png') })
    n.on('click', montrer); n.show()
  }
  derniereReponse = ''
}
// conversation expirée pendant que la barre dort : on prépare déjà un moteur neuf
setInterval(() => {
  if (!occupe && session.id && Date.now() - session.derniere > CONFIG.nouvelleConversationApresMin * 60000) { session.id = null; session.conv = null; tuerMoteur(); lancerMoteur(null) }
}, 60000)

let finRecue = false, derniereReponse = ''
function traiter(j) {
  if (j.session_id) session.id = j.session_id
  const sous = !!j.parent_tool_use_id
  if (j.type === 'stream_event') {
    const ev = j.event
    if (ev.type === 'content_block_delta') {
      if (ev.delta.type === 'text_delta') envoyer({ k: sous ? 'pensee' : 'texte', t: ev.delta.text })
      else if (ev.delta.type === 'thinking_delta') envoyer({ k: 'pensee', t: ev.delta.thinking })
    } else if (ev.type === 'content_block_start' && !sous) {
      if (ev.content_block.type === 'text') envoyer({ k: 'bloc' })
    }
    return
  }
  if (j.type === 'assistant') {
    for (const b of j.message.content || []) {
      if (b.type === 'tool_use') envoyer({ k: 'outil', t: (sous ? '↳ ' : '') + libelle(b.name, b.input || {}), dire: phraseOrale(b.name, b.input || {}) })
      // un sous-agent n'envoie pas toujours de flux partiel : son texte complet va au raisonnement
      if (sous && b.type === 'text' && b.text) envoyer({ k: 'pensee', t: '\n' + b.text + '\n' })
    }
    return
  }
  if (j.type === 'user') { images(j, sous); return }
  if (j.type === 'system' && j.subtype === 'ui_status' && j.text) { envoyer({ k: 'statut', t: j.text }); return }
  if (j.type === 'result' && typeof j.result === 'string') derniereReponse = j.result
  if (j.type === 'result' || j.total_cost_usd !== undefined) {
    finRecue = true
    if (j.is_error) envoyer({ k: 'erreur', t: typeof j.result === 'string' ? j.result : 'erreur' })
  }
}

// ───────── captures : chaque image que Claude regarde s'affiche dans la barre ─────────
const CAPTURES = path.join(DONNEES, 'captures')
let nCapture = 0, derniereSous = 0
function images(j, sous) {
  for (const b of (j.message && j.message.content) || []) {
    if (b.type !== 'tool_result' || !Array.isArray(b.content)) continue
    for (const c of b.content) if (c.type === 'image' && c.source && c.source.data) capture(c.source.data, sous)
  }
}
function vignette(img) {
  const { width } = img.getSize()
  return 'data:image/jpeg;base64,' + (width > 900 ? img.resize({ width: 900, quality: 'good' }) : img).toJPEG(80).toString('base64')
}
function capture(b64, sous) {
  // un agent (pilote) prend beaucoup de captures : une toutes les 8 s suffit pour suivre
  if (sous && Date.now() - derniereSous < 8000) return
  if (sous) derniereSous = Date.now()
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(b64, 'base64'))
    if (img.isEmpty()) return
    fs.mkdirSync(CAPTURES, { recursive: true })
    const f = path.join(CAPTURES, `${Date.now()}-${++nCapture}.jpg`)
    fs.writeFileSync(f, img.toJPEG(90))
    envoyer({ k: 'image', src: vignette(img), fichier: f })
  } catch (err) { noter('capture : ' + err) }
}
function nettoyerCaptures() {
  try { for (const n of fs.readdirSync(CAPTURES)) { const f = path.join(CAPTURES, n); if (Date.now() - fs.statSync(f).mtimeMs > 60 * 864e5) fs.unlinkSync(f) } } catch { /* rien */ }
}

// ───────── historique : conversations + demandes ─────────
const HISTO = path.join(DONNEES, 'historique.json')
let histo = { conversations: [], demandes: [] }
try { histo = { ...histo, ...JSON.parse(fs.readFileSync(HISTO, 'utf8')) } } catch { /* premier lancement */ }
let minuteurHisto = 0
function sauverHisto() { clearTimeout(minuteurHisto); minuteurHisto = setTimeout(() => { try { fs.writeFileSync(HISTO, JSON.stringify(histo)) } catch { /* rien */ } }, 300) }
function memoriser(e) {
  if (!e || !e.q || !session.id) return
  let c = session.conv && histo.conversations.find(x => x.cle === session.conv)
  if (!c) { c = { cle: session.id, titre: e.q.slice(0, 90), cree: Date.now(), echanges: [] }; session.conv = c.cle } else histo.conversations.splice(histo.conversations.indexOf(c), 1)
  histo.conversations.unshift(c)
  c.reprise = session.id; c.maj = Date.now()
  c.echanges.push({ q: e.q, r: String(e.r || '').slice(0, 20000), captures: (e.captures || []).filter(f => typeof f === 'string').slice(0, 30), t: Date.now() })
  if (c.echanges.length > 60) c.echanges.splice(0, c.echanges.length - 60)
  histo.conversations = histo.conversations.slice(0, 150)
  sauverHisto()
}

function libelle(nom, i) {
  const s = k => (typeof i[k] === 'string' ? i[k] : '')
  const base = p => p.split(/[\\/]/).pop()
  if (nom.startsWith('mcp__pilote__')) {
    if (s('note')) return '🖱 ' + s('note')
    const o = nom.slice(13)
    return '🖱 ' + ({ souris: 'clique', clavier: 'tape au clavier', ecran: 'regarde l’écran', elements: 'lit les boutons', enchainer: 'enchaîne des actions' }[o] || o)
  }
  switch (nom) {
    case 'Bash': case 'PowerShell': return '⌘ ' + (s('description') || s('command').slice(0, 70))
    case 'Read': return '📄 lit ' + base(s('file_path'))
    case 'Edit': case 'Write': return '✏️ modifie ' + base(s('file_path'))
    case 'Grep': return '🔎 cherche « ' + s('pattern') + ' »'
    case 'Glob': return '🔎 cherche des fichiers'
    case 'Agent': case 'Task': return '🤖 agent : ' + s('description')
    case 'WebSearch': return '🌐 cherche : ' + s('query')
    case 'WebFetch': return '🌐 lit une page web'
    case 'Skill': return '🧩 compétence ' + s('skill')
    case 'ToolSearch': return '🧰 charge des outils'
  }
  return '⚙ ' + (s('description') || nom.replace(/^mcp__[^_]+__/, ''))
}

// ce que la voix dit d'une action quand Claude ne l'a pas commentée lui-même (agent pilote surtout)
function phraseOrale(nom, i) {
  const s = k => (typeof i[k] === 'string' ? i[k] : '')
  if (nom.startsWith('mcp__pilote__')) return ''   // Mini (le personnage) annonce déjà ses gestes à voix haute
  switch (nom) {
    case 'Read': return 'Je lis un fichier.'
    case 'Edit': case 'Write': return 'Je modifie un fichier.'
    case 'Grep': case 'Glob': return 'Je cherche dans tes fichiers.'
    case 'Bash': case 'PowerShell': return 'Je lance une petite commande.'
    case 'WebSearch': return 'Je cherche sur internet.'
    case 'WebFetch': return 'Je lis une page internet.'
    case 'Agent': case 'Task': return s('subagent_type').startsWith('pilote') ? 'Mini, à toi de jouer !' : 'Je confie une partie du travail à un assistant.'
  }
  return ''
}

// arrêter la réponse en cours : le moteur est remplacé par un neuf sur la même conversation (rien n'est perdu)
function arreter() {
  if (!occupe) return
  occupe = false
  tuerMoteur()
  lancerMoteur(session.id)
}

function envoyer(m) { if (win && !win.isDestroyed()) win.webContents.send('claude', m) }

// ───────── voix (edge-tts, serveur python persistant) ─────────
let tts = null, ttsN = 0
const ttsAttente = new Map()
function serveurVoix() {
  if (tts) return tts
  tts = spawn(PYTHON, [path.join(HORS_ASAR, 'voix.py')], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } })
  readline.createInterface({ input: tts.stdout }).on('line', l => {
    try { repondreVoix(JSON.parse(l)) } catch { /* ligne illisible */ }
  })
  tts.on('close', () => { tts = null; for (const w of ttsAttente.values()) w.ok(null); ttsAttente.clear() })
  return tts
}
function repondreVoix(r) {
  const w = ttsAttente.get(r.id); if (!w) return
  ttsAttente.delete(r.id)
  noter(`voix #${r.id} ${r.fichier ? 'ok' : 'ERREUR ' + r.erreur}`)
  if (r.fichier) {
    const b = fs.readFileSync(r.fichier); fs.unlink(r.fichier, () => {})
    w.ok(b.toString('base64'))
  } else w.ok(null)
}
const VOIX_EDGE = [
  { id: 'fr-FR-VivienneMultilingualNeural', nom: 'Vivienne', desc: 'Femme · naturelle, chaleureuse' },
  { id: 'fr-FR-RemyMultilingualNeural', nom: 'Rémy', desc: 'Homme · naturel, posé' },
  { id: 'fr-FR-DeniseNeural', nom: 'Denise', desc: 'Femme · claire, classique' },
  { id: 'fr-FR-HenriNeural', nom: 'Henri', desc: 'Homme · grave, classique' },
]
// voix naturelles locales (Qwen3-TTS sur la carte graphique) si l'environnement est installé
const QWEN_DIR = path.join(os.homedir(), 'claude-barre-voix')
const QWEN_PY = path.join(QWEN_DIR, 'venv', 'Scripts', 'python.exe')
const QWEN_VOIX = path.join(QWEN_DIR, 'voix')
const qwenInstalle = () => fs.existsSync(QWEN_PY) && fs.existsSync(QWEN_VOIX)
const VOIX_QWEN_TOUTES = [
  { id: 'qwen:malik', nom: 'Malik', desc: 'Homme · dynamique, décontracté', repli: 'fr-FR-RemyMultilingualNeural' },
  { id: 'qwen:hugo', nom: 'Hugo', desc: 'Homme · chaleureux, détendu', repli: 'fr-FR-RemyMultilingualNeural' },
  { id: 'qwen:antoine', nom: 'Antoine', desc: 'Homme · grave, posé', repli: 'fr-FR-HenriNeural' },
  { id: 'qwen:lea', nom: 'Léa', desc: 'Femme · douce, souriante', repli: 'fr-FR-VivienneMultilingualNeural' },
  { id: 'qwen:camille', nom: 'Camille', desc: 'Femme · claire, assurée', repli: 'fr-FR-VivienneMultilingualNeural' },
  { id: 'qwen:jade', nom: 'Jade', desc: 'Femme · pétillante', repli: 'fr-FR-DeniseNeural' },
]
const VOIX = []
// liste des voix : naturelles (si installées et activées) puis edge ; Malik par défaut dès que les voix naturelles arrivent
function majVoix() {
  const q = qwenInstalle() && CONFIG.voixNaturelle !== false
    ? VOIX_QWEN_TOUTES.filter(v => fs.existsSync(path.join(QWEN_VOIX, v.id.slice(5) + '.wav'))) : []
  VOIX.splice(0, VOIX.length, ...q, ...VOIX_EDGE)
  if (q.length && !CONFIG.voixQwenDefaut) { CONFIG.voixQwenDefaut = true; CONFIG.voix = q[0].id; sauverConfig() }
  if (!VOIX.some(v => v.id === CONFIG.voix) && !(CONFIG.voix || '').startsWith('qwen:')) { CONFIG.voix = VOIX[0].id; sauverConfig() }
}
majVoix()

let qwen = null, qwenPret = false
const QWEN_ANNULE = path.join(os.tmpdir(), 'claude-barre-voix', `annule-${process.pid}.txt`)
// voix coupée : le serveur saute les phrases déjà demandées (id < prochain id)
function annulerVoix() { try { fs.mkdirSync(path.dirname(QWEN_ANNULE), { recursive: true }); fs.writeFileSync(QWEN_ANNULE, String(ttsN + 1)) } catch { /* rien */ } }
function serveurQwen() {
  if (qwen || !qwenInstalle() || CONFIG.voixNaturelle === false) return qwen
  qwenPret = false
  qwen = spawn(QWEN_PY, [path.join(HORS_ASAR, 'voix_qwen.py'), QWEN_VOIX, QWEN_ANNULE], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } })
  let erreurs = ''
  qwen.stderr.on('data', d => { erreurs = (erreurs + d).slice(-600) })
  readline.createInterface({ input: qwen.stdout }).on('line', l => {
    try {
      const r = JSON.parse(l)
      if (r.pret) { qwenPret = true; noter('voix Qwen prête'); if (win && !win.isDestroyed()) win.webContents.send('voix-pret'); return }
      if (r.morceau) {
        const b = fs.readFileSync(r.morceau); fs.unlink(r.morceau, () => {})
        if (win && !win.isDestroyed()) win.webContents.send('voix-morceau', { id: r.id, b64: b.toString('base64') })
      } else if (win && !win.isDestroyed()) {
        if (r.erreur) noter(`voix #${r.id} ERREUR ${r.erreur}`)
        win.webContents.send('voix-morceau', { id: r.id, fin: true })
      }
    } catch { /* ligne illisible */ }
  })
  qwen.on('close', c => { noter('voix Qwen arrêtée ' + c + (c ? ' : ' + erreurs.replace(/\s+/g, ' ').slice(-300) : '')); qwen = null; qwenPret = false })
  return qwen
}
function sauverConfig() { try { fs.writeFileSync(path.join(DONNEES, 'config.json'), JSON.stringify(CONFIG, null, 2)) } catch { /* rien */ } }

function parler(texte, voix = CONFIG.voix) {
  return new Promise(ok => {
    const id = ++ttsN
    ttsAttente.set(id, { ok }); noter('dire : ' + texte.slice(0, 140))
    const q = voix.startsWith('qwen:') && serveurQwen()
    if (q && qwenPret) {  // flux : la page reçoit les morceaux par « voix-morceau »
      ttsAttente.delete(id)
      q.stdin.write(JSON.stringify({ id, texte, voix: voix.slice(5) }) + '\n')
      return ok({ flux: id })
    } else {  // modèle encore en chargement (ou absent) : voix edge proche en attendant
      const v = VOIX_QWEN_TOUTES.find(x => x.id === voix) || VOIX.find(x => x.id === voix)
      serveurVoix().stdin.write(JSON.stringify({ id, texte, voix: v && v.repli ? v.repli : voix, debit: CONFIG.debitVoix }) + '\n')
    }
    setTimeout(() => { if (ttsAttente.has(id)) { ttsAttente.delete(id); ok(null) } }, 20000)
  })
}

// ───────── dictée : Win+H (saisie vocale Windows) ─────────
function dictee() {
  const exe = path.join(DONNEES, 'outils', 'winh.exe')
  const lancer = () => execFile(exe, [], () => {})
  if (fs.existsSync(exe)) return lancer()
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  const cs = path.join(DONNEES, 'outils', 'winh.cs')
  fs.writeFileSync(cs, `using System;using System.Runtime.InteropServices;using System.Threading;
static class P{[DllImport("user32.dll")]static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);
static void Main(){Thread.Sleep(60);keybd_event(0x5B,0,0,UIntPtr.Zero);keybd_event(0x48,0,0,UIntPtr.Zero);keybd_event(0x48,0,2,UIntPtr.Zero);keybd_event(0x5B,0,2,UIntPtr.Zero);}}`)
  execFile('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['-nologo', '-target:winexe', `-out:${exe}`, cs], err => { if (!err) lancer() })
}

// ───────── démarrage automatique avec Windows ─────────
function demarrageAuto() {
  if (!app.isPackaged) {
    // en développement : raccourci « electron.exe <dossier> » dans le dossier Démarrage
    const demarrage = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    const lnk = path.join(demarrage, 'Hey Claude.lnk')
    if (fs.existsSync(lnk)) return
    fs.rmSync(path.join(demarrage, 'Barre Claude.lnk'), { force: true })
    const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk.replace(/'/g, "''")}');$s.TargetPath='${process.execPath.replace(/'/g, "''")}';$s.Arguments='"${DOSSIER.replace(/'/g, "''")}"';$s.WorkingDirectory='${DOSSIER.replace(/'/g, "''")}';$s.WindowStyle=7;$s.Save()`
    execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, () => {})
  } else app.setLoginItemSettings({ openAtLogin: true })
}

// ───────── IPC ─────────
ipcMain.on('taille', (_, h) => {
  HAUTEUR = Math.max(120, Math.min(950, h))
  if (!win || !zone) return
  const b = win.getBounds()
  if (b.height !== HAUTEUR) win.setBounds({ x: b.x, y: Math.round(zone.y + zone.height - HAUTEUR), width: LARGEUR, height: HAUTEUR })
})
ipcMain.on('demander', (_, t) => demander(t))
// image collée dans la barre (Ctrl+V) : enregistrée en PNG, son chemin est joint à la demande
ipcMain.handle('coller-image', (_, octets) => {
  const dossier = path.join(DONNEES, 'collages'); fs.mkdirSync(dossier, { recursive: true })
  const d = new Date(), z = n => String(n).padStart(2, '0')
  const f = path.join(dossier, `capture ${z(d.getDate())}-${z(d.getMonth() + 1)} ${z(d.getHours())}h${z(d.getMinutes())}m${z(d.getSeconds())}.png`)
  fs.writeFileSync(f, Buffer.from(octets)); return f
})
ipcMain.on('voix-annuler', () => annulerVoix())
ipcMain.on('arreter', () => { arreter(); envoyer({ k: 'fin', arrete: true }) })
ipcMain.on('nouvelle', () => { arreter(); session.id = null; session.conv = null; prechauffer() })
ipcMain.on('memoriser', (_, e) => memoriser(e))
ipcMain.on('demande', (_, q) => { histo.demandes = [q, ...histo.demandes.filter(x => x !== q)].slice(0, 200); sauverHisto() })
ipcMain.handle('historique', () => ({
  conversations: histo.conversations.map(c => ({ cle: c.cle, titre: c.titre, maj: c.maj, n: c.echanges.length, texte: c.echanges.map(e => e.q).join(' ').slice(0, 2000) })),
  demandes: histo.demandes,
  active: session.conv,
}))
ipcMain.handle('conversation', (_, cle) => {
  const c = histo.conversations.find(x => x.cle === cle)
  if (!c) return null
  arreter(); session.conv = c.cle; session.id = c.reprise || c.cle; session.derniere = Date.now(); prechauffer()
  return { titre: c.titre, echanges: c.echanges.map(e => ({ q: e.q, r: e.r, captures: e.captures.filter(f => fs.existsSync(f)).map(f => { try { return { src: vignette(nativeImage.createFromPath(f)), fichier: f } } catch { return null } }).filter(Boolean) })) }
})
ipcMain.on('ouvrir-capture', (_, f) => { if (typeof f === 'string' && path.resolve(f).startsWith(path.resolve(CAPTURES))) shell.openPath(f) })
ipcMain.on('cacher', () => cacher())
ipcMain.on('glisse', (_, v) => { glisse = v; if (!v && visible) { win.focus(); app.focus({ steal: true }) } })
// tour de parole avec Mini (le personnage du pilote) : elle ne parle pas pendant Claude, et Claude attend qu'elle ait fini
const DUO_CLAUDE = path.join(os.tmpdir(), 'claude-duo-claude.txt'), DUO_PERSO = path.join(os.tmpdir(), 'claude-duo-perso.txt')
ipcMain.handle('perso-parle', () => { try { return Math.max(0, Number(fs.readFileSync(DUO_PERSO, 'utf8')) - Date.now()) } catch { return 0 } })
ipcMain.on('parle', (_, v) => { parle = v; try { fs.writeFileSync(DUO_CLAUDE, `${v ? 1 : 0} ${Date.now()}`) } catch { /* pas grave */ } noter(`parole ${v}`); if (!v && visible && !occupe && win && !win.isFocused()) setTimeout(() => { if (!parle && !occupe && !win.isFocused()) cacher() }, 6000) })
ipcMain.on('log', (_, t) => noter('page ' + t))
ipcMain.on('dictee', () => dictee())
ipcMain.on('icone', (_, url) => { if (tray) tray.setImage(nativeImage.createFromDataURL(url)) })
ipcMain.handle('voix', (_, t) => parler(t))
ipcMain.handle('config', () => ({ raccourci: raccourciActif, voixActive: CONFIG.voixActive, voix: CONFIG.voix, liste: VOIX, qwenPret }))
ipcMain.handle('voix-essai', (_, id) => {
  const v = VOIX.find(x => x.id === id)
  return parler(`Salut, moi c'est ${v ? v.nom : 'Claude'}. Dis-moi ce que je peux faire pour toi.`, id)
})
ipcMain.on('voix-choisir', (_, id) => { CONFIG.voix = id; sauverConfig() })
ipcMain.on('voix-active', (_, v) => { CONFIG.voixActive = v; sauverConfig() })

let raccourciActif = ''
app.whenReady().then(() => {
  creerFenetre()
  lancerMoteur(null)   // Claude déjà prêt pour la 1re demande
  for (const r of [CONFIG.raccourci, CONFIG.raccourciSecours]) {
    try { if (globalShortcut.register(r, basculer)) { raccourciActif = r; break } } catch { /* raccourci invalide */ }
  }
  tray = new Tray(nativeImage.createEmpty())
  tray.setToolTip(`Hey Claude · ${raccourciActif.replace('Control', 'Ctrl').replace('Space', 'Espace')}`)
  construireMenu = () => tray.setContextMenu(Menu.buildFromTemplate([
    ...(majPrete ? [{ label: `✨ Installer la nouvelle version (${majPrete.v})`, click: installerMaj }, { type: 'separator' }] : []),
    { label: `Ouvrir (${raccourciActif.replace('Control', 'Ctrl').replace('Space', 'Espace')})`, click: montrer },
    { label: 'Choisir la voix…', click: () => { montrer(); setTimeout(() => win.webContents.send('panneau-voix'), 350) } },
    { label: 'Voix naturelle (carte graphique)', type: 'checkbox', checked: CONFIG.voixNaturelle !== false, click: m => {
      CONFIG.voixNaturelle = m.checked; sauverConfig()
      if (m.checked) { majVoix(); serveurQwen(); installerVoixNaturelle() } else { if (qwen) qwen.kill(); majVoix() }
    } },
    { label: 'Nouvelle conversation', click: () => { arreter(); session.id = null; session.conv = null; prechauffer() } },
    { label: "Petit Claude à l'ouverture", type: 'checkbox', checked: CONFIG.coucou !== false, click: m => { CONFIG.coucou = m.checked; sauverConfig() } },
    { type: 'separator' },
    { label: 'Quitter', click: () => app.quit() },
  ]))
  construireMenu()
  setTimeout(verifierMaj, 30000); setInterval(verifierMaj, 6 * 3600 * 1000)
  tray.on('click', montrer)
  installation().catch(err => noter('installation : ' + err)).finally(() => { serveurVoix(); serveurQwen() })
  demarrageAuto()
  nettoyerCaptures()
  preparerPerso().catch(err => noter('personnage : ' + err))
  if (process.argv.includes('--ouvrir')) win.webContents.once('did-finish-load', () => setTimeout(montrer, 300))
})
// ───────── à l'ouverture (Ctrl+Espace) : le petit personnage Claude (overlay du plugin pilote) sort de la barre et dit « Hey ! » ─────────
let persoExe = '', persoVoix = ''
async function preparerPerso() {
  const hooks = path.join(app.isPackaged ? process.resourcesPath : DOSSIER, 'plugins', 'pilote', 'hooks')
  const cs = path.join(hooks, 'overlay.cs')
  if (!fs.existsSync(cs)) return
  const st = fs.statSync(cs)
  const dos = path.join(DONNEES, 'intro')
  const exe = path.join(dos, `overlay-${st.size}-${Math.round(st.mtimeMs)}.exe`)
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(dos, { recursive: true })
    for (const f of fs.readdirSync(dos)) if (/^overlay-.*\.exe$/.test(f)) try { fs.unlinkSync(path.join(dos, f)) } catch { /* encore ouvert */ }
    const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    await new Promise((ok, ko) => execFile(csc, ['-nologo', '-optimize', '-platform:x64', '-target:winexe', '-codepage:65001',
      `-out:${exe}`, '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', cs], { windowsHide: true, timeout: 120000 },
      (err, out) => err ? ko(new Error(String(out || err).slice(0, 400))) : ok()))
  }
  persoExe = exe; persoVoix = path.join(hooks, 'voix')
}
let posLogo = null   // position du logo dans la fenêtre une fois la barre déployée (mesurée une fois)
function coucou() {
  if (!persoExe || CONFIG.coucou === false) return
  const lancer = ([x, y]) => {
    if (!visible) return
    const b = win.getBounds()
    // il sort du logo de la barre (pixels réels de l'écran : l'overlay est DPI-aware)
    const p = screen.dipToScreenPoint({ x: Math.round(b.x + x), y: Math.round(b.y + y) })
    spawn(persoExe, ['--coucou', persoVoix, String(p.x), String(p.y)], { detached: true, stdio: 'ignore' }).unref()
  }
  if (posLogo) return lancer(posLogo)
  // première fois : on attend la fin du déploiement de la barre pour mesurer le logo
  win.webContents.executeJavaScript(`new Promise(ok => setTimeout(() => { const r = document.getElementById('orbe').getBoundingClientRect(); ok([r.left + r.width / 2, r.top]) }, 650))`)
    .then(pos => { posLogo = pos; lancer(pos) }).catch(err => noter('coucou : ' + err))
}

// ───────── mises à jour : nouvelle release GitHub → téléchargée en silence, installée en un clic ─────────
const DEPOT = 'sousou34game/hey-claude'
let majPrete = null, construireMenu = () => {}
const plusRecente = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false }
async function verifierMaj() {
  if (!app.isPackaged || majPrete) return
  try {
    const h = { 'User-Agent': 'hey-claude', Accept: 'application/vnd.github+json' }
    const r = await fetch(`https://api.github.com/repos/${DEPOT}/releases/latest`, { headers: h })
    if (!r.ok) return
    const j = await r.json(), v = String(j.tag_name || '').replace(/^v/, '')
    if (!plusRecente(v, app.getVersion())) return
    const a = (j.assets || []).find(x => /\.exe$/i.test(x.name))
    if (!a) return
    const dest = path.join(os.tmpdir(), a.name)
    if (!fs.existsSync(dest) || fs.statSync(dest).size !== a.size) {
      const d = await fetch(a.browser_download_url, { headers: { 'User-Agent': 'hey-claude' } })
      if (!d.ok) return
      fs.writeFileSync(dest + '.part', Buffer.from(await d.arrayBuffer()))
      if (fs.statSync(dest + '.part').size !== a.size) return
      fs.renameSync(dest + '.part', dest)
    }
    majPrete = { v, exe: dest }
    noter('mise à jour prête : ' + v)
    construireMenu()
    if (Notification.isSupported()) {
      const n = new Notification({ title: `Hey Claude ${v} est prête`, body: 'Clique ici pour l’installer (quelques secondes, Hey Claude redémarre tout seul).', icon: path.join(DOSSIER, 'build', 'icon.png') })
      n.on('click', installerMaj); n.show()
    }
  } catch (err) { noter('mise à jour : ' + err) }
}
function installerMaj() {
  if (!majPrete) return
  noter('installation de la mise à jour ' + majPrete.v)
  // installeur NSIS silencieux ; --force-run relance Hey Claude une fois installé
  spawn(majPrete.exe, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
  setTimeout(() => app.quit(), 300)
}

// ───────── premier lancement (version installée) : voix + plugins econome et pilote ─────────
let PYTHON = 'python'
function lancer(cmd, args, ms = 300000) {
  return new Promise(ok => execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 1 << 24 }, (err, out, errs) => ok({ ok: !err, out: String(out || ''), err: String(errs || err || '') })))
}
// voix naturelles locales : venv Python + Qwen3-TTS accéléré, seulement avec une carte NVIDIA (en fond, ~4 Go)
let installationVoix = false
async function installerVoixNaturelle() {
  if (installationVoix || CONFIG.voixNaturelle === false) return
  // extraits de référence des voix livrés avec l'app
  const refs = app.isPackaged ? path.join(process.resourcesPath, 'voix-ref') : path.join(DOSSIER, 'voix-ref')
  if (fs.existsSync(refs)) for (const f of fs.readdirSync(refs)) {
    const cible = path.join(QWEN_VOIX, f)
    if (!fs.existsSync(cible)) { fs.mkdirSync(QWEN_VOIX, { recursive: true }); fs.copyFileSync(path.join(refs, f), cible) }
  }
  if (fs.existsSync(QWEN_PY) && (await lancer(QWEN_PY, ['-c', 'import faster_qwen3_tts, soundfile'], 120000)).ok) { majVoix(); return }
  if (!(await lancer('nvidia-smi', ['-L'], 20000)).ok) { noter('voix naturelle : pas de carte NVIDIA, on garde edge'); return }
  installationVoix = true
  noter('voix naturelle : installation (torch + Qwen3-TTS, plusieurs minutes)')
  const etapes = [
    [PYTHON, ['-m', 'venv', path.join(QWEN_DIR, 'venv')]],
    [QWEN_PY, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip']],
    [QWEN_PY, ['-m', 'pip', 'install', '--quiet', 'torch', '--index-url', 'https://download.pytorch.org/whl/cu128']],
    [QWEN_PY, ['-m', 'pip', 'install', '--quiet', 'faster-qwen3-tts', 'soundfile', 'transformers==5.15.1']],
  ]
  for (const [cmd, args] of etapes) {
    if (args[1] === 'venv' && fs.existsSync(QWEN_PY)) continue
    const r = await lancer(cmd, args, 3600000)
    if (!r.ok) { noter('voix naturelle : échec ' + args.slice(0, 4).join(' ') + ' : ' + r.err.slice(-300)); installationVoix = false; return }
  }
  installationVoix = false
  noter('voix naturelle installée (le modèle se télécharge au premier chargement)')
  majVoix(); serveurQwen()
}

async function installation() {
  // 1) Python + edge-tts pour la voix
  for (const py of ['python', 'py']) {
    const r = await lancer(py, ['-c', 'import sys; print(sys.version)'], 20000)
    if (r.ok && /^3\./.test(r.out.trim())) { PYTHON = py; break }
  }
  if (!(await lancer(PYTHON, ['-c', 'import edge_tts'], 20000)).ok) {
    noter('installation : edge-tts')
    const r = await lancer(PYTHON, ['-m', 'pip', 'install', '--user', '--quiet', 'edge-tts'])
    noter(r.ok ? 'edge-tts installé' : 'edge-tts : échec ' + r.err.slice(0, 300))
    if (tts) { tts.kill(); tts = null }
  }
  installerVoixNaturelle()
  // 2) plugins econome + pilote (livrés avec l'app), seulement s'ils ne sont pas déjà là
  if (!app.isPackaged) return
  // nouvelle version de l'app : les plugins livrés sont plus récents → mise à jour de ceux déjà installés
  if (CONFIG.pluginsInstalles && CONFIG.pluginsVersion !== app.getVersion()) {
    const claude = cheminClaude()
    fs.cpSync(path.join(process.resourcesPath, 'plugins'), path.join(DONNEES, 'plugins'), { recursive: true, force: true })
    const m = await lancer(claude, ['plugin', 'marketplace', 'update', 'claude-barre'], 120000)
    noter('marketplace mise à jour : ' + (m.ok ? 'ok' : m.err.slice(0, 200)))
    for (const n of ['econome', 'pilote']) {
      const r = await lancer(claude, ['plugin', 'update', `${n}@claude-barre`], 180000)
      noter(`plugin ${n} : ` + (r.ok ? 'mis à jour' : r.err.slice(0, 200)))
    }
    CONFIG.pluginsVersion = app.getVersion(); sauverConfig()
    return
  }
  if (CONFIG.pluginsInstalles) return
  const claude = cheminClaude()
  const liste = await lancer(claude, ['plugin', 'list', '--json'], 60000)
  if (!liste.ok) { noter('plugins : Claude Code introuvable (' + liste.err.slice(0, 200) + ')'); return }
  let deja = []
  try { deja = JSON.parse(liste.out).map(p => String(p.id).split('@')[0]) } catch { /* rien */ }
  const manquants = ['econome', 'pilote'].filter(n => !deja.includes(n))
  if (manquants.length) {
    const cible = path.join(DONNEES, 'plugins')
    fs.cpSync(path.join(process.resourcesPath, 'plugins'), cible, { recursive: true, force: true })
    const m = await lancer(claude, ['plugin', 'marketplace', 'add', cible], 120000)
    noter('marketplace : ' + (m.ok ? 'ok' : m.err.slice(0, 300)))
    for (const n of manquants) {
      const r = await lancer(claude, ['plugin', 'install', `${n}@claude-barre`], 180000)
      noter(`plugin ${n} : ` + (r.ok ? 'installé' : r.err.slice(0, 300)))
    }
  }
  CONFIG.pluginsInstalles = true; CONFIG.pluginsVersion = app.getVersion(); sauverConfig()
}

app.on('second-instance', () => montrer())
app.on('will-quit', () => { globalShortcut.unregisterAll(); quitter = true; tuerMoteur(); if (tts) tts.kill() })
app.on('window-all-closed', e => e.preventDefault())
