// Hey Claude mobile.
// Le serveur (dépôt hey-claude-relais, hébergé sur Railway) est le point de rendez-vous.
// Les deux PC (origine et Shadow) s'y branchent comme « agents » (connexion sortante) : ils reçoivent les ordres
// du téléphone et renvoient tout ce que Claude dit. Shadow connecté = le relais l'utilise, l'origine se met en retrait.
const os = require('node:os')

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
  }
  setTimeout(brancher, 3000)

  // évènements de Claude → relais, groupés pour ne pas envoyer une requête par mot
  let file = [], envoi = null
  function diffuser(m) {
    if (!etat.connecte || !['debut', 'texte', 'outil', 'bloc', 'erreur', 'fin', 'statut'].includes(m.k)) return
    file.push({ k: m.k, t: m.t })
    if (!envoi) envoi = setTimeout(vider, m.k === 'texte' ? 120 : 0)
  }
  async function vider() {
    const lot = file; file = []
    try { await fetch(`${etat.base}/evt?role=${role}`, { method: 'POST', headers: { authorization: 'Bearer ' + config.codeDistant, 'content-type': 'application/json' }, body: JSON.stringify(lot) }) }
    catch (e) { noter('distant : envoi ' + e.message) }
    envoi = null
    if (file.length) envoi = setTimeout(vider, 0)
  }
  return { diffuser, etat, lien: () => `https://sousou34game.github.io/hey-claude-mobile/#c=${config.codeDistant}` }
}

const PHRASE_SHADOW = `Démarre mon PC Shadow, c'est une demande venue de mon téléphone. Sur ce PC, ouvre l'application Shadow (Shadow PC) et lance la connexion à mon Shadow ; s'il y a un bouton Démarrer, Lancer ou Connecter, clique dessus. Attends que le bureau Windows de Shadow s'affiche (ça peut prendre une ou deux minutes), puis dis simplement que Shadow est lancé. Ne ferme rien d'autre.`

module.exports = { demarrer }
