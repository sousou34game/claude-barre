// Hey Claude mobile.
// Le serveur (dépôt hey-claude-relais, hébergé sur Railway) est le point de rendez-vous.
// Les deux PC (origine et Shadow) s'y branchent comme « agents » (connexion sortante) : ils reçoivent les ordres
// du téléphone et renvoient tout ce que Claude dit. Shadow connecté = le relais l'utilise, l'origine se met en retrait.
// Le téléphone a tout ce que la barre du PC a : photos et fichiers joints, dictée (Whisper sur le PC), voix,
// raisonnement, historique des conversations, fichiers créés téléchargeables, écran en direct.
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { spawn, execFile } = require('node:child_process')

const RELAIS = 'https://hey-claude-relais-production.up.railway.app'
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.zip': 'application/zip', '.glb': 'model/gltf-binary', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }

function demarrer(o) {
  const { config, noter } = o
  if (!config.codeDistant) { noter('distant : pas de codeDistant dans config.json, mobile désactivé'); return { diffuser() {}, etat: {}, lien: () => '' } }
  const role = config.roleDistant || (/^SHADOW-/i.test(os.hostname()) ? 'shadow' : 'origine')
  const etat = { role, base: null, connecte: false, veille: false, voix: false, tourMobile: false, whisper: false }
  const auth = { authorization: 'Bearer ' + config.codeDistant }
  noter('distant : rôle ' + role)

  // dictée : Whisper (ou faster-whisper) est-il là ? Annoncé au relais ; s'il manque, on installe faster-whisper
  // tout seul (léger, sans carte graphique) et on se rebranche pour l'annoncer.
  const TEST_WHISPER = "import importlib.util as u, sys; sys.exit(0 if u.find_spec('whisper') or u.find_spec('faster_whisper') else 1)"
  const essaiWhisper = () => new Promise(ok => execFile(o.python(), ['-c', TEST_WHISPER], { windowsHide: true, timeout: 60000 }, err => { etat.whisper = !err; ok(!err) }))
  const verifWhisper = essaiWhisper().then(present => {
    if (present) return
    noter('dictée : installation de faster-whisper')
    execFile(o.python(), ['-m', 'pip', 'install', '--user', '--quiet', 'faster-whisper'], { windowsHide: true, timeout: 900000 }, async err => {
      if (err || !(await essaiWhisper())) return noter('dictée : faster-whisper pas installé ' + String(err || '').slice(0, 200))
      noter('dictée : faster-whisper installé, téléchargement du modèle')
      execFile(o.python(), [path.join(o.horsAsar, 'dictee.py'), '--prechauffer'], { windowsHide: true, timeout: 900000 }, e => {
        noter('dictée : modèle ' + (e ? 'pas prêt ' + String(e).slice(0, 200) : 'prêt'))
        if (flux) flux.abort()   // on se rebranche pour annoncer la dictée au téléphone
      })
    })
  })
  let flux = null

  // ───── côté agent (les deux PC) : connexion sortante au relais ─────
  async function brancher() {
    let attente = 5000
    const debut = Date.now()
    try {
      await verifWhisper
      const base = config.relaisUrl || RELAIS
      const cap = ['voix', 'pieces', etat.whisper ? 'whisper' : ''].filter(Boolean).join(',')
      flux = new AbortController()
      const r = await fetch(`${base}/agent?role=${role}&v=${encodeURIComponent(o.version())}&cap=${cap}`, { headers: auth, signal: flux.signal })
      if (!r.ok) throw new Error('relais ' + r.status)
      etat.base = base; etat.connecte = true; noter('distant : branché au relais ' + base)
      let reste = ''
      const dec = new TextDecoder()
      for await (const morceau of r.body) {
        reste += dec.decode(morceau, { stream: true })
        let i
        while ((i = reste.indexOf('\n\n')) >= 0) {
          const bloc = reste.slice(0, i); reste = reste.slice(i + 2)
          const l = bloc.split('\n').find(x => x.startsWith('data: '))
          if (l) try { ordre(JSON.parse(l.slice(6))) } catch (e) { noter('distant : ordre ' + e) }
        }
      }
    } catch (e) { noter('distant : ' + e.message); attente = 15000 }
    // Railway ferme les flux toutes les 15 min : on se rebranche aussitôt (le relais attend 25 s avant de dire qu'on est parti)
    if (Date.now() - debut > 60000) attente = 300
    etat.connecte = false
    setTimeout(brancher, attente)
  }
  function ordre(m) {
    if (m.cmd === 'demander') demanderMobile(m)
    else if (m.cmd === 'arreter') o.arreter()
    else if (m.cmd === 'nouvelle') o.nouvelle()
    else if (m.cmd === 'veille') { etat.veille = true; noter('distant : Shadow a pris le relais, veille') }
    else if (m.cmd === 'reveil') { etat.veille = false; noter('distant : Shadow parti, réveil') }
    else if (m.cmd === 'demarrer-shadow') { noter('distant : démarrage de Shadow demandé'); etat.tourMobile = true; o.demander({ question: PHRASE_SHADOW, mobile: true }) }
    else if (m.cmd === 'ecran') envoyerEcran(1600, 72)
    else if (m.cmd === 'direct') { directJusqua = m.on ? Date.now() + 3 * 60000 : 0; if (m.on) boucleDirect() }
    else if (m.cmd === 'voix') { etat.voix = !!m.on; if (!m.on) voixFile.length = 0 }
    else if (m.cmd === 'historique') poster([{ k: 'histo', liste: o.historique() }]).catch(() => {})
    else if (m.cmd === 'conversation') envoyerConversation(String(m.cle || ''))
    else if (m.cmd === 'telecharger') telecharger(String(m.chemin || ''))
    else if (m.cmd === 'dictee') dicter(String(m.id || ''))
    else if (m.cmd === 'usage') poster([{ k: 'usage', ...o.usage() }]).catch(() => {})
    else if (m.cmd === 'maj') o.maj()
  }

  // ───── une demande du téléphone, avec ses pièces jointes (photos, fichiers) ─────
  const RECUS = path.join(o.donnees, 'mobile')
  async function demanderMobile(m) {
    etat.veille = false
    etat.voix = !!m.voix
    const fichiers = []
    for (const p of Array.isArray(m.pieces) ? m.pieces : []) {
      try {
        const r = await fetch(`${etat.base}/piece?id=${encodeURIComponent(p.id)}`, { headers: auth })
        if (!r.ok) throw new Error('pièce ' + r.status)
        fs.mkdirSync(RECUS, { recursive: true })
        const d = new Date(), z = n => String(n).padStart(2, '0')
        const nom = String(p.nom || 'fichier').replace(/[\\/:*?"<>|]/g, '_')
        const f = path.join(RECUS, `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}h${z(d.getMinutes())}m${z(d.getSeconds())} ${nom}`)
        fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()))
        fichiers.push(f)
      } catch (e) { noter('distant : pièce ' + e.message) }
    }
    const t = String(m.t || '').trim() || (fichiers.length ? (fichiers.length > 1 ? 'Regarde ces fichiers.' : 'Regarde ce fichier.') : '')
    if (!t) return
    noter(`mobile : ${t.slice(0, 80)}${fichiers.length ? ` (+${fichiers.length} pièce(s))` : ''}`)
    etat.tourMobile = true
    o.demander({ question: t, fichiers, mobile: true })
  }

  // ───── historique : une conversation reprise depuis le téléphone ─────
  async function envoyerConversation(cle) {
    const c = o.conversation(cle)
    if (!c) return poster([{ k: 'conv', erreur: 'Conversation introuvable.' }]).catch(() => {})
    // vignettes légères : 2 captures par échange au plus
    for (const e of c.echanges) e.captures = (e.captures || []).slice(0, 2)
    poster([{ k: 'conv', cle, ...c }]).catch(e => noter('distant : conversation ' + e.message))
  }

  // ───── fichier du PC → téléphone (fichier créé par Claude, capture) ─────
  async function telecharger(chemin) {
    try {
      const f = path.resolve(config.dossierTravail || os.homedir(), chemin.trim().replace(/^["']|["']$/g, ''))
      const st = fs.statSync(f)
      if (st.isDirectory()) throw new Error('c’est un dossier')
      if (st.size > 140e6) throw new Error('fichier trop gros pour le téléphone (plus de 140 Mo)')
      const nom = path.basename(f)
      const r = await fetch(`${etat.base}/piece`, { method: 'POST', headers: { ...auth, 'content-type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'x-nom': encodeURIComponent(nom) }, body: fs.readFileSync(f) })
      const j = await r.json()
      if (!j.ok) throw new Error(j.erreur || 'envoi refusé')
      await poster([{ k: 'fichier-pret', id: j.id, nom, chemin }])
    } catch (e) { poster([{ k: 'fichier-pret', erreur: e.message, chemin }]).catch(() => {}) }
  }

  // ───── dictée : audio du téléphone → Whisper sur ce PC → texte ─────
  let whisper = null, nDictee = 0
  const dictees = new Map()
  function serveurDictee() {
    if (whisper) return whisper
    whisper = spawn(o.python(), [path.join(o.horsAsar, 'dictee.py')], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } })
    readline.createInterface({ input: whisper.stdout }).on('line', l => {
      try { const r = JSON.parse(l); const w = dictees.get(r.id); if (w) { dictees.delete(r.id); w(r) } } catch { /* ligne illisible */ }
    })
    whisper.stderr.on('data', d => { if (/error|exception/i.test(String(d))) noter('dictée : ' + String(d).slice(0, 300)) })
    whisper.on('close', () => { whisper = null; for (const w of dictees.values()) w({ erreur: 'la dictée s’est arrêtée' }); dictees.clear() })
    return whisper
  }
  async function dicter(id) {
    const fin = r => poster([{ k: 'dictee', id, t: r.texte || '', erreur: r.erreur || '' }]).catch(() => {})
    try {
      if (!etat.whisper) throw new Error('Whisper n’est pas installé sur ce PC')
      const r = await fetch(`${etat.base}/piece?id=${encodeURIComponent(id)}`, { headers: auth })
      if (!r.ok) throw new Error('audio introuvable')
      const ext = /mp4|m4a|aac/.test(r.headers.get('content-type') || '') ? '.m4a' : /ogg/.test(r.headers.get('content-type') || '') ? '.ogg' : '.webm'
      const f = path.join(os.tmpdir(), `hey-claude-dictee-${Date.now()}${ext}`)
      fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()))
      const n = ++nDictee
      const res = await new Promise(ok => {
        dictees.set(n, ok)
        serveurDictee().stdin.write(JSON.stringify({ id: n, fichier: f }) + '\n')
        setTimeout(() => { if (dictees.has(n)) { dictees.delete(n); ok({ erreur: 'la dictée a pris trop de temps' }) } }, 120000)
      })
      fs.unlink(f, () => {})
      noter('dictée : ' + (res.texte || res.erreur || '').slice(0, 80))
      fin(res)
    } catch (e) { fin({ erreur: e.message }) }
  }

  // ───── écran : capture instantanée (sans passer par Claude) et direct ~1 image/s ─────
  async function capturer(largeur, qualite) {
    const { desktopCapturer, screen } = require('electron')
    const d = screen.getPrimaryDisplay(), l = Math.min(largeur, d.size.width * d.scaleFactor)
    const h = Math.round(l * d.size.height / d.size.width)
    const [src] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: l, height: h } })
    if (!src || src.thumbnail.isEmpty()) throw new Error('capture vide')
    return 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(qualite).toString('base64')
  }
  async function envoyerEcran(largeur, qualite, direct) {
    try { await poster([{ k: 'ecran', src: await capturer(largeur, qualite), direct: !!direct, t: Date.now() }]) }
    catch (e) { noter('distant : écran ' + e.message) }
  }
  let directJusqua = 0, directEnCours = false
  async function boucleDirect() {
    if (directEnCours) return
    directEnCours = true
    while (Date.now() < directJusqua && etat.connecte) {
      const t = Date.now()
      await envoyerEcran(1100, 55, true)
      await new Promise(r => setTimeout(r, Math.max(150, 900 - (Date.now() - t))))
    }
    directEnCours = false
  }

  // ───── Shadow : le script anti-veille doit tourner (sinon Shadow s'éteint) ─────
  if (role === 'shadow') {
    const script = config.antiVeille || path.join(os.homedir(), 'anti-veille', 'anti_veille.py')
    if (fs.existsSync(script)) execFile('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'anti_veille' } | measure | % Count"], { windowsHide: true }, (e, out) => {
      if (Number(String(out).trim()) > 0) return noter('distant : anti-veille déjà lancé')
      const py = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'pythonw.exe')
      try { spawn(fs.existsSync(py) ? py : 'pythonw', [script], { detached: true, stdio: 'ignore', cwd: path.dirname(script) }).unref(); noter('distant : anti-veille lancé') }
      catch (err) { noter('distant : anti-veille ' + err) }
    })
  }
  setTimeout(brancher, 3000)

  // ───── voix : la réponse lue au téléphone avec la même voix que sur le PC ─────
  // phrases regroupées (~140 caractères, la 1re part seule pour démarrer vite), synthèse dans l'ordre
  let aDire = '', dejaDit = 0, nVoix = 0
  const voixFile = []
  let voixEnCours = false
  function lisible(t) {
    return t.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^.*📁.*$/gm, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'le lien').replace(/[*_#`>|]/g, '').replace(/[\u{1F300}-\u{1FAFF}☀-➿]/gu, '').replace(/\s+/g, ' ').trim()
  }
  function parlerSuite(tout) {
    if (!etat.voix || !etat.tourMobile) return
    const reste = aDire.slice(dejaDit)
    if ((reste.match(/```/g) || []).length % 2 && !tout) return
    let fin = 0
    if (tout) fin = reste.length
    else { const re = /[^.!?…\n]*?[.!?…]+(?=\s|$)|[^\n]+\n/g; let m; while ((m = re.exec(reste))) fin = m.index + m[0].length }
    if (!fin) return
    const morceau = reste.slice(0, fin)
    if (!tout && dejaDit > 0 && morceau.trim().length < 140) return
    dejaDit += fin
    const phrase = lisible(morceau)
    if (phrase.length > 1) { voixFile.push({ n: ++nVoix, phrase }); voixSuivante() }
  }
  async function voixSuivante() {
    if (voixEnCours) return
    voixEnCours = true
    while (voixFile.length) {
      const { n, phrase } = voixFile.shift()
      const b64 = await o.parler(phrase)
      if (b64 && etat.voix) await poster([{ k: 'voix', n, t: phrase, src: 'data:audio/mpeg;base64,' + b64 }]).catch(() => {})
    }
    voixEnCours = false
  }

  // évènements de Claude → relais, groupés pour ne pas envoyer une requête par mot
  const KS = ['debut', 'texte', 'outil', 'bloc', 'erreur', 'fin', 'statut', 'image', 'pensee', 'fichier', 'file', 'pris']
  let file = [], envoi = null
  function diffuser(m) {
    if (m.k === 'usage') { if (etat.connecte) poster([{ k: 'usage', ...m }]).catch(() => {}); return }
    if (!etat.connecte || !KS.includes(m.k)) return
    const x = { ...m }; delete x.dire; delete x.fichier
    file.push(x)
    if (m.k === 'debut') { aDire = ''; dejaDit = 0; voixFile.length = 0 }
    if (m.k === 'texte') { aDire += m.t; clearTimeout(etat.pause); etat.pause = setTimeout(() => parlerSuite('pause'), 650); parlerSuite(false) }
    if (m.k === 'bloc' && aDire && !/\n\s*$/.test(aDire)) aDire += '\n\n'
    if (m.k === 'outil') { clearTimeout(etat.pause); parlerSuite('pause') }
    if (m.k === 'fin' || m.k === 'erreur') { clearTimeout(etat.pause); if (!m.arrete) parlerSuite(true); etat.tourMobile = false }
    if (!envoi) envoi = setTimeout(vider, m.k === 'texte' || m.k === 'pensee' ? 120 : 0)
  }
  function poster(lot) {
    return fetch(`${etat.base}/evt?role=${role}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(lot) })
  }
  async function vider() {
    const lot = file; file = []
    try { await poster(lot) }
    catch (e) { noter('distant : envoi ' + e.message) }
    envoi = null
    if (file.length) envoi = setTimeout(vider, 0)
  }
  return { diffuser, etat, lien: () => `https://sousou34game.github.io/hey-claude-mobile/#c=${config.codeDistant}` }
}

const PHRASE_SHADOW = `Démarre mon PC Shadow, c'est une demande venue de mon téléphone : je ne suis pas devant l'écran, fais tout toi-même sans me poser de question.
1. Sur ce PC, ouvre l'application Shadow (Shadow PC) si elle n'est pas déjà ouverte, et lance la connexion à mon Shadow (bouton Démarrer, Lancer, Allumer ou Connecter).
2. IMPORTANT : mon Shadow a un bug, il propose ou lance tout le temps une mise à jour, et cette mise à jour échoue toujours. Dès que tu vois une mise à jour (ou son échec), passe-la : choisis l'option pour démarrer SANS mettre à jour (« Ignorer », « Passer », « Plus tard », « Démarrer sans mettre à jour », « Continuer »…). Si elle est déjà en cours et bloque, annule-la puis relance la connexion sans mise à jour.
3. Attends que le bureau Windows de Shadow s'affiche (ça peut prendre deux ou trois minutes) ; regarde l'écran régulièrement et raconte où tu en es en une phrase courte.
4. Quand le bureau de Shadow est affiché, c'est fini : dis simplement « Shadow est lancé ». Ne ferme rien, ne touche à rien d'autre.`

module.exports = { demarrer }
