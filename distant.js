// Hey Claude mobile.
// Le serveur (dépôt hey-claude-relais, hébergé sur Railway) est le point de rendez-vous.
// Les deux PC (origine et Shadow) s'y branchent comme « agents » (connexion sortante) : ils reçoivent les ordres
// du téléphone et renvoient tout ce que Claude dit. Shadow connecté = le relais l'utilise, l'origine se met en retrait.
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')

const RELAIS = 'https://hey-claude-relais-production.up.railway.app'

function demarrer(o) {
  const { config, noter } = o
  if (!config.codeDistant) { noter('distant : pas de codeDistant dans config.json, mobile désactivé'); return { diffuser() {}, etat: {}, lien: () => '' } }
  const role = config.roleDistant || (/^SHADOW-/i.test(os.hostname()) ? 'shadow' : 'origine')
  const etat = { role, base: null, connecte: false, veille: false, adresse: null }
  noter('distant : rôle ' + role)

  // ───── côté agent (les deux PC) : connexion sortante au relais ─────
  async function trouverBase() { return config.relaisUrl || RELAIS }
  async function brancher() {
    let attente = 5000
    try {
      const base = await trouverBase()
      if (!base) throw new Error('relais pas encore prêt')
      const r = await fetch(`${base}/agent?role=${role}`, { headers: { authorization: 'Bearer ' + config.codeDistant } })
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
    etat.connecte = false
    setTimeout(brancher, attente)
  }
  function ordre(m) {
    if (m.cmd === 'demander') { etat.veille = false; noter('mobile : ' + m.t.slice(0, 80)); o.demander(m.t) }
    else if (m.cmd === 'arreter') o.arreter()
    else if (m.cmd === 'nouvelle') o.nouvelle()
    else if (m.cmd === 'veille') { etat.veille = true; noter('distant : Shadow a pris le relais, veille') }
    else if (m.cmd === 'reveil') { etat.veille = false; noter('distant : Shadow parti, réveil') }
    else if (m.cmd === 'demarrer-shadow') { noter('distant : démarrage de Shadow demandé'); o.demander(PHRASE_SHADOW) }
    else if (m.cmd === 'ecran') envoyerEcran(1600, 72)
    else if (m.cmd === 'direct') { directJusqua = m.on ? Date.now() + 3 * 60000 : 0; if (m.on) boucleDirect() }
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
    try { poster([{ k: 'ecran', src: await capturer(largeur, qualite), direct: !!direct, t: Date.now() }]) }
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

  // évènements de Claude → relais, groupés pour ne pas envoyer une requête par mot
  let file = [], envoi = null
  function diffuser(m) {
    if (!etat.connecte || !['debut', 'texte', 'outil', 'bloc', 'erreur', 'fin', 'statut', 'image'].includes(m.k)) return
    file.push(m.k === 'image' ? { k: 'image', src: m.src } : { k: m.k, t: m.t })
    if (!envoi) envoi = setTimeout(vider, m.k === 'texte' ? 120 : 0)
  }
  function poster(lot) {
    return fetch(`${etat.base}/evt?role=${role}`, { method: 'POST', headers: { authorization: 'Bearer ' + config.codeDistant, 'content-type': 'application/json' }, body: JSON.stringify(lot) })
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
