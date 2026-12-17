import type { Register, EngineInterface } from 'claude-code'

// pilote : donne à Claude des yeux et des mains sur le PC Windows.
// Économie : 1) clic par NOM via UI Automation (≈50 tokens, pas d'image)
//            2) liste d'éléments filtrée en texte  3) image seulement si besoin (1024 px, zoom par zone)
//            4) agent Sonnet « pilote:pilote » : la boucle et ses images restent hors de la conversation principale
//            5) pilote.exe compilé (≈0,3 s par action, pas de PowerShell)
// Arrêt : touche Échap pendant qu'il agit (arrête la tâche en cours), ou /pilote off.

type $ = EngineInterface
type Carte = { ox: number; oy: number; echelle: number; iw: number; ih: number }
type Elt = [type: string, nom: string, x: number, y: number, valeur: string, actif: 0 | 1]
type Rep = { ok: boolean; urgence?: boolean; erreur?: string; titre?: string; elements?: Elt[]; total?: number; fenetres?: string[] } & Partial<Carte>
type Bloc = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }

const LARGEUR = 1024
const NET = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319'

const P = {
  dossier: '',
  exe: '',
  actif: true,
  carte: undefined as Carte | undefined,
  elements: [] as Elt[],
  elementsTitre: '', // fenêtre d'où vient la liste (un numéro d'élément ne vaut que pour elle)
  n: 0,
  // overlay : cadre jaune + chat transparent
  overlayExe: '',
  debutTour: 0,   // début du tour principal : un Échap plus récent arrête les actions de ce tour
  overlay: '',
  avecChat: true,
  avecCadre: true,
  derniereAction: 0,
  etat: 'en attente',
  tourPrincipal: false,
  finMs: 0,
  agents: new Set<string>(),
  agentsDepuis: new Map<string, number>(),
  agentsPilote: new Set<string>(),
  fil: [] as [string, string][],
  aEcrire: false,
  // personnage Claude de l'overlay : où il va (pixels réels), ce qu'il fait, ce qu'il dit
  vise: { t: 0, x: -1, y: -1, k: '', x2: -1, y2: -1 },
  bulle: { t: 0, texte: '' },
  // dernière image envoyée à chaque fil (agentId, ou 'principal') : pour ne pas renvoyer un écran identique
  vues: new Map<string, { cle: string; data: string; t: number; dejaDit: boolean }>(),
}
const fil = (e: Record<string, unknown>) => (typeof e.agentId === 'string' && e.agentId ? e.agentId : 'principal')

// ───────── touches ─────────
const TOUCHES: Record<string, number> = {
  ctrl: 0x11, control: 0x11, shift: 0x10, maj: 0x10, alt: 0x12, altgr: 0xa5, win: 0x5b, windows: 0x5b,
  enter: 0x0d, entree: 0x0d, entrée: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, echap: 0x1b, échap: 0x1b,
  tab: 0x09, space: 0x20, espace: 0x20, backspace: 0x08, retour: 0x08, delete: 0x2e, del: 0x2e, suppr: 0x2e,
  insert: 0x2d, home: 0x24, debut: 0x24, end: 0x23, fin: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, haut: 0x26, down: 0x28, bas: 0x28, left: 0x25, gauche: 0x25, right: 0x27, droite: 0x27,
  printscreen: 0x2c, menu: 0x5d, capslock: 0x14, volumeup: 0xaf, volumedown: 0xae, mute: 0xad,
  playpause: 0xb3, next: 0xb0, prev: 0xb1,
}
function vk(nom: string): number {
  const n = nom.toLowerCase()
  if (n in TOUCHES) return TOUCHES[n]!
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(n)) return 0x6f + Number(n.slice(1))
  if (/^[a-z0-9]$/.test(n)) return n.toUpperCase().charCodeAt(0)
  throw new Error(`touche inconnue : « ${nom} »`)
}
const combos = (s: string) => s.trim().split(/\s+/).filter(Boolean).map(c => c.split('+').filter(Boolean).map(vk).join(',')).join(';')

function b64(s: string) {
  let bin = ''
  for (const o of new TextEncoder().encode(s)) bin += String.fromCharCode(o)
  return btoa(bin)
}
const sansAccents = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
// une attente sur minuterie use le budget de temps du hook (au-delà de ~10 s : « no tool.call hook answered ») ;
// un appel $ en cours ne l'use pas : les attentes longues passent donc par pilote.exe (Thread.Sleep)
const pause = async ($: $, ms: number) => {
  if (ms <= 400 || !P.exe) return new Promise<void>(ok => { $.clock.after(ms, () => ok()) })
  await compiler($)
  await $.process.run([P.exe, 'attendre', String(Math.round(ms))], { timeoutMs: ms + 15000 })
}
const borne = (v: unknown, def: number, max: number) => (typeof v === 'number' ? Math.min(Math.max(v, 0), max) : def)

// ───────── pilote.exe ─────────
async function compiler($: $) {
  if (await $.fs.exists(P.exe)) return
  const cs = `${$.plugin.root}/hooks/pilote.cs`.replace(/\//g, '\\')
  const r = await $.process.run([
    `${NET}/csc.exe`, '-nologo', '-optimize', '-platform:x64', `-out:${P.exe.replace(/\//g, '\\')}`,
    '-r:System.Drawing.dll', `-r:${NET}/WPF/UIAutomationClient.dll`, `-r:${NET}/WPF/UIAutomationTypes.dll`, `-r:${NET}/WPF/WindowsBase.dll`, cs,
  ], { timeoutMs: 120000 })
  if (r.exitCode !== 0) throw new Error(`compilation de pilote.exe : ${(r.stdout + r.stderr).trim().slice(0, 800)}`)
  $.clock.after(2000, () => { void menage($).catch(() => {}) })
}

// les .exe des versions précédentes (un par modification de pilote.cs / overlay.cs) s'accumulaient
async function menage($: $) {
  const garder = new Set([P.exe, P.overlayExe].map(p => p.split('/').pop()))
  for (const f of await $.fs.list(P.dossier)) {
    if (f.kind !== 'file' || garder.has(f.name) || !/^(pilote|overlay)-\d+-\d+\.(exe|dll|pdb)$/.test(f.name)) continue
    await $.process.run(['cmd', '/c', 'del', '/q', `${P.dossier}/${f.name}`.replace(/\//g, '\\')], { timeoutMs: 10000 }).catch(() => {}) // en cours d'usage : reste, réessayé plus tard
  }
}

async function exe($: $, args: (string | number)[]): Promise<Rep> {
  await compiler($)
  P.derniereAction = await $.clock.now()
  await viser($, args)
  const r = await $.process.run([P.exe, ...args.map(String)], { timeoutMs: 30000 })
  const ligne = r.stdout.trim().split(/\r?\n/).pop() ?? ''
  try { return JSON.parse(ligne) as Rep } catch { throw new Error(`pilote.exe (code ${r.exitCode}) : ${(r.stderr || r.stdout).trim().slice(0, 600)}`) }
}

// le personnage file vers la cible AVANT l'action (on lui laisse le temps d'arriver : le geste paraît voulu)
async function viser($: $, args: (string | number)[]) {
  const k = String(args[0]), t = P.derniereAction, n = (i: number) => Number(args[i])
  let attendre = 0
  if (k === 'clic' || k === 'bouger' || k === 'molette') { P.vise = { t, x: n(1), y: n(2), k, x2: -1, y2: -1 }; attendre = 280 }
  else if (k === 'glisser') { P.vise = { t, x: n(1), y: n(2), k, x2: n(3), y2: n(4) }; attendre = 280 }
  else if (k === 'texte' || k === 'touches') P.vise = { ...P.vise, t, k: 'tape' }
  else if (k === 'capture') {
    if (args.length > 8) P.vise = { t, x: n(5) + n(7) / 2, y: n(6) + n(8) / 2, k: 'zoom', x2: -1, y2: -1 }
    else P.vise = { ...P.vise, t, k: 'voit' }
  } else if (k === 'elements' || k === 'focus' || k === 'fenetres') P.vise = { ...P.vise, t, k: 'lit' }
  else { ecrireOverlay($); return }
  await ecrireMaintenant($).catch(() => {})
  if (attendre) await pause($, attendre)
}

// ───────── overlay : cadre jaune + chat transparent (overlay.exe lit overlay.txt) ─────────
async function lancerOverlay($: $) {
  if (!(await $.fs.exists(P.overlayExe))) {
    const cs = `${$.plugin.root}/hooks/overlay.cs`.replace(/\//g, '\\')
    const r = await $.process.run([
      `${NET}/csc.exe`, '-nologo', '-optimize', '-platform:x64', '-target:winexe', '-codepage:65001',
      `-out:${P.overlayExe.replace(/\//g, '\\')}`, '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', cs,
    ], { timeoutMs: 120000 })
    if (r.exitCode !== 0) throw new Error(`compilation de overlay.exe : ${(r.stdout + r.stderr).trim().slice(0, 800)}`)
  }
  await ecrireMaintenant($)
  // l'enfant vit tant que le module est chargé. S'il s'arrête (verrou pris par l'overlay d'une session
  // qui se termine, plantage…), on le relance : sinon le personnage disparaissait jusqu'à la session suivante.
  void (async () => {
    for (;;) {
      try { for await (const _ of $.process.spawn({ argv: [P.overlayExe, P.overlay.replace(/\//g, '\\'), `${$.plugin.root}/hooks/voix`.replace(/\//g, '\\')] })) { /* rien à lire */ } }
      catch (err) { $.ui.log(`pilote overlay : ${err}`, { to: 'debug' }) }
      await new Promise<void>(ok => { $.clock.after(3000, () => ok()) })
      await ecrireMaintenant($).catch(() => {})
    }
  })()
}

function etatTexte() {
  const n = P.agents.size
  return P.etat + (n ? ` · ${n} agent${n > 1 ? 's' : ''} au travail` : '')
}

async function ecrireMaintenant($: $) {
  if (!P.overlay) return
  const t = await $.clock.now()
  const pilote = P.agentsPilote.size > 0 && t - P.derniereAction < 180000
  const lignes = [
    `VIE ${t}`, `ACTIF ${P.derniereAction}`, `PILOTE ${pilote ? 1 : 0}`, `ETAT ${etatTexte()}`,
    `OPT ${P.avecChat ? 1 : 0} ${P.avecCadre ? 1 : 0}`,
    `TRAVAIL ${P.tourPrincipal || P.agents.size > 0 ? 1 : 0} ${P.finMs}`,
    `VISE ${P.vise.t} ${P.vise.x} ${P.vise.y} ${P.vise.k || '-'} ${P.vise.x2} ${P.vise.y2}`,
    `BULLE ${P.bulle.t} ${P.bulle.texte.replace(/\s+/g, ' ')}`,
    ...P.fil.map(([k, s]) => `M ${k} ${s}`), 'FIN',
  ]
  await $.fs.write(P.overlay, lignes.join('\n') + '\n')
}

function ecrireOverlay($: $) {
  if (P.aEcrire || !P.overlay) return
  P.aEcrire = true
  $.clock.after(120, () => { P.aEcrire = false; void ecrireMaintenant($).catch(() => {}) })
}

function nettoyer(s: string, max: number) {
  let t = s.replace(/```[\s\S]*?```/g, ' [code] ').replace(/\*\*|__|`|^#+\s*|\|/gm, '').replace(/\s+/g, ' ').trim()
  if (t.length > max) t = t.slice(0, max - 1) + '…'
  return t
}

function ajouter($: $, type: string, texte: string, max: number) {
  const t = nettoyer(texte, max)
  if (!t) return
  P.fil.push([type, t])
  if (P.fil.length > 60) P.fil.splice(0, P.fil.length - 60)
  ecrireOverlay($)
}

// une ligne lisible pour un appel d'outil
function action(nom: string, i: Record<string, unknown>) {
  const s = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : '')
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p
  if (nom.startsWith('mcp__pilote__')) {
    if (s('note')) return s('note')
    const o = nom.slice('mcp__pilote__'.length)
    if (o === 'souris') return `${s('action') || 'clic'} ${s('cible') ? `sur « ${s('cible')} »` : typeof i.x === 'number' ? `en (${i.x}, ${i.y})` : ''}`
    if (o === 'clavier') return s('touches') ? `touches ${s('touches')}` : `tape « ${s('texte').slice(0, 40)} »`
    if (o === 'ecran') return 'regarde l’écran'
    if (o === 'elements') return i.fenetres === true ? 'liste les fenêtres' : `lit les boutons${s('filtre') ? ` (${s('filtre')})` : ''}`
    if (o === 'enchainer') return `enchaîne ${Array.isArray(i.etapes) ? i.etapes.length : ''} actions`
  }
  switch (nom) {
    case 'Bash': case 'PowerShell': return s('description') || s('command').slice(0, 80)
    case 'Read': return `lit ${base(s('file_path'))}`
    case 'Edit': case 'Write': case 'NotebookEdit': return `modifie ${base(s('file_path'))}`
    case 'Grep': return `cherche « ${s('pattern')} »`
    case 'Glob': return `cherche les fichiers ${s('pattern')}`
    case 'Agent': return `lance un agent : ${s('description')}`
    case 'SendMessage': return `écrit à un agent : ${s('summary')}`
    case 'Skill': return `charge la compétence ${s('skill')}`
    case 'WebSearch': return `cherche sur le web : ${s('query')}`
    case 'WebFetch': return `lit une page web`
    case 'AskUserQuestion': return 'te pose une question'
    case 'ToolSearch': return 'charge des outils'
  }
  return s('description') || nom.replace(/^mcp__[^_]+__/, '')
}

type Bloc_ = { type: string; text?: string; thinking?: string; name?: string; input?: unknown }

function suivre($: $, e: { message: { type: string; isMeta?: true; content: unknown }; door: string; agentId?: string }) {
  const m = e.message
  const sous = typeof e.agentId === 'string'
  const blocs: Bloc_[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? (m.content as Bloc_[]) : []
  if (m.type === 'user' && e.door === 'prompt' && !m.isMeta && !sous) {
    ajouter($, 'U', blocs.filter(b => b.type === 'text').map(b => b.text ?? '').join(' '), 240)
    return
  }
  if (m.type !== 'assistant') return
  for (const b of blocs) {
    if (b.type === 'thinking' && b.thinking) ajouter($, sous ? 'p' : 'P', b.thinking, 360)
    else if (b.type === 'text' && b.text) ajouter($, sous ? 'c' : 'C', b.text, sous ? 320 : 700)
    else if (b.type === 'tool_use' && b.name) {
      if (sous && b.name.startsWith('mcp__pilote__')) P.agentsPilote.add(e.agentId!)
      ajouter($, sous ? 't' : 'T', action(b.name, (b.input ?? {}) as Record<string, unknown>), 160)
    }
  }
}

function arreter($: $, pourquoi: string) {
  P.actif = false
  $.ui.status('pilote · ARRÊTÉ')
  $.ui.toast(`pilote arrêté : ${pourquoi}. /pilote on pour reprendre.`)
}

// Échap pendant qu'il agit : overlay.exe écrit l'heure dans stop.txt (vraie touche seulement, pas celles du pilote)
async function stoppeParEchap($: $) {
  if (!P.overlay) return false
  try { const ts = Number(String(await $.fs.read(P.overlay.replace(/overlay\.txt$/, 'stop.txt'))).trim()); return ts > P.debutTour } catch { return false }
}

async function agir($: $, args: (string | number)[]) {
  if (!P.actif) throw new Error('pilote est arrêté par l’utilisateur (/pilote on pour reprendre). N’agis plus, préviens-le.')
  if (await stoppeParEchap($)) throw new Error('L’utilisateur a appuyé sur Échap : il veut que tu ARRÊTES. N’agis plus, dis-lui juste en une phrase que tu as arrêté.')
  const r = await exe($, args)
  if (r.urgence && r.ok === false) { arreter($, 'souris dans le coin haut-gauche'); throw new Error('ARRÊT D’URGENCE demandé par l’utilisateur. N’agis plus, préviens-le.') }
  if (!r.ok) throw new Error(r.erreur ?? 'action impossible')
  if (r.urgence) arreter($, 'souris dans le coin haut-gauche')
  return r
}

// image (coordonnées de la dernière capture) → pixels réels
function reel(x: number, y: number) {
  const c = P.carte ?? { ox: 0, oy: 0, echelle: 1, iw: 0, ih: 0 }
  return { x: Math.round(c.ox + x * c.echelle), y: Math.round(c.oy + y * c.echelle) }
}

// ───────── voir ─────────
async function capture($: $, o: { tous?: boolean; grille?: boolean; zone?: unknown; largeur?: unknown; qui?: string; reelle?: [number, number, number, number] }): Promise<Bloc[]> {
  P.n = (P.n + 1) % 4
  const sortie = `${P.dossier}/ecran-${P.n}.png`
  const args: (string | number)[] = ['capture', sortie, borne(o.largeur, LARGEUR, 1600) || LARGEUR, o.tous ? 1 : 0, o.grille ? 1 : 0]
  if (Array.isArray(o.zone) && o.zone.length === 4 && P.carte) {
    const [x, y, w, h] = o.zone.map(Number) as [number, number, number, number]
    const a = reel(x, y)
    args.push(a.x, a.y, Math.round(w * P.carte.echelle), Math.round(h * P.carte.echelle))
  } else if (o.reelle) args.push(...o.reelle)
  const r = await exe($, args)
  if (!r.ok) throw new Error(r.erreur ?? 'capture impossible')
  if (r.urgence) arreter($, 'souris dans le coin haut-gauche')
  P.carte = { ox: r.ox!, oy: r.oy!, echelle: r.echelle!, iw: r.iw!, ih: r.ih! }
  const { base64 } = await $.fs.read(sortie, { as: 'bytes' })
  // écran inchangé depuis la dernière image vue par CE fil (agent ou conversation) : ~800 tokens épargnés.
  // Une seule fois de suite : si le modèle redemande, il reçoit l'image (elle a pu sortir de son contexte).
  const qui = o.qui ?? 'principal'
  const cle = args.slice(2).join(',')
  const avant = P.vues.get(qui)
  const t = await $.clock.now()
  if (avant && !avant.dejaDit && avant.cle === cle && avant.data === base64 && t - avant.t < 600000) {
    avant.dejaDit = true
    return [{ type: 'text', text: `Écran identique à ta capture précédente (rien n’a bougé, image non renvoyée). Fenêtre : « ${r.titre ?? ''} ». Si une action devait changer l’écran, elle n’a pas eu d’effet visible : attends (enchainer attendre:"…") ou change de méthode.` }]
  }
  P.vues.set(qui, { cle, data: base64, t, dejaDit: false })
  return [
    { type: 'text', text: `Image ${r.iw}×${r.ih}${args.length > 5 ? ' (zoom sur la zone)' : ''}. Fenêtre : « ${r.titre ?? ''} ». x,y = pixels de cette image. Curseur = cercle rouge.${P.actif ? '' : ' PILOTE ARRÊTÉ : n’agis plus.'}` },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
  ]
}

async function lireElements($: $, max = 400) {
  const r = await exe($, ['elements', max])
  if (!r.ok) throw new Error(r.erreur ?? 'éléments illisibles')
  P.elements = r.elements ?? []
  P.elementsTitre = r.titre ?? ''
  return r
}

// met une fenêtre au premier plan (par un morceau de son titre) avant d'agir : rien ne part dans la mauvaise fenêtre
async function focus($: $, fenetre: unknown) {
  if (typeof fenetre !== 'string' || !fenetre.trim()) return ''
  const r = await agir($, ['focus', b64(fenetre.trim())])
  return `Fenêtre « ${r.titre ?? fenetre} » au premier plan. `
}

// attend qu'un titre de fenêtre ou un élément contienne `quoi` (au lieu d'un délai fixe à l'aveugle)
async function attendreQue($: $, quoi: string, maxMs: number) {
  const q = sansAccents(quoi)
  const fin = (await $.clock.now()) + maxMs
  for (;;) {
    const r = await lireElements($)
    if (sansAccents(r.titre ?? '').includes(q)) return `« ${quoi} » trouvé (titre de fenêtre).`
    const t = trouver(quoi)
    if (t.elt) return `« ${quoi} » trouvé (${t.elt[0]} « ${t.elt[1]} »).`
    if ((await $.clock.now()) > fin) throw new Error(`« ${quoi} » n’est pas apparu en ${Math.round(maxMs / 1000)} s (fenêtre : « ${r.titre ?? ''} »)`)
    await pause($, 400)
  }
}

class Introuvable extends Error {}

function ligneElt(e: Elt, i: number) {
  return `${i} ${e[0]} « ${e[1]} »${e[4] ? ` = ${e[4]}` : ''}${e[5] ? '' : ' (grisé)'}`
}

function trouver(cible: string, type?: string): { elt?: Elt; id?: number; autres: number } {
  const c = sansAccents(cible)
  let best = -1, id = -1, autres = 0
  P.elements.forEach((e, i) => {
    if (type && e[0] !== type) return
    const n = sansAccents(e[1])
    let s = n === c ? 4 : n.startsWith(c) ? 3 : n.includes(c) ? 2 : sansAccents(e[4]).includes(c) ? 1 : 0
    if (!s) return
    if (e[5]) s += 0.5
    if (s > best) { best = s; id = i; autres = 0 } else if (s === best) autres++
  })
  return id < 0 ? { autres: 0 } : { elt: P.elements[id], id, autres }
}

// ce que l'outil renvoie après une action
async function retour($: $, e: Record<string, unknown>, fait: string, titre?: string): Promise<{ result: Bloc[] }> {
  const voir = typeof e.voir === 'string' ? e.voir : 'titre'
  if (voir === 'rien') return { result: [{ type: 'text', text: fait }] }
  await pause($, borne(e.attendre_ms, voir === 'titre' ? 250 : 500, 10000))
  if (voir === 'image') return { result: [{ type: 'text', text: fait }, ...(await capture($, { grille: e.grille === true, qui: fil(e) }))] }
  if (voir === 'elements') return { result: [{ type: 'text', text: fait + '\n' + (await texteElements($, typeof e.filtre === 'string' ? e.filtre : '')) }] }
  const r = await exe($, ['titre']).catch(() => undefined)
  return { result: [{ type: 'text', text: `${fait} Fenêtre : « ${r?.titre ?? titre ?? ''} ».` }] }
}

async function texteElements($: $, filtre: string, max = 60) {
  const r = await lireElements($)
  const f = sansAccents(filtre)
  const mots = f.split(/\s+/).filter(Boolean)
  const lignes: string[] = []
  P.elements.forEach((e, i) => {
    if (mots.length && !mots.some(m => sansAccents(e[1] + ' ' + e[4]).includes(m))) return
    if (lignes.length < max) lignes.push(ligneElt(e, i))
  })
  const reste = (mots.length ? P.elements.filter(e => mots.some(m => sansAccents(e[1] + ' ' + e[4]).includes(m))).length : P.elements.length) - lignes.length
  return `Fenêtre « ${r.titre ?? ''} » : ${lignes.length ? lignes.join('\n') : '(aucun élément' + (filtre ? ` pour « ${filtre} »` : '') + ')'}${reste > 0 ? `\n… ${reste} de plus : affine avec filtre.` : ''}`
}

// ───────── textes pour le modèle ─────────
const NOTE = { type: 'string', description: 'Quelques mots pour l’utilisateur : ce que tu fais.' }
const FENETRE = { type: 'string', description: 'Morceau du titre OU nom du programme de la fenêtre à mettre au premier plan AVANT d’agir (ex. "Bloc-notes", "chrome", "discord") ; ressort aussi une appli cachée dans la zone de notification. Conseillé dès que tu tapes du texte.' }
const APRES = {
  voir: { type: 'string', enum: ['titre', 'elements', 'image', 'rien'], description: 'Retour après l’action. titre (défaut, le moins cher) | elements (liste texte, avec filtre) | image | rien.' },
  filtre: { type: 'string', description: 'Avec voir=elements : mots à chercher dans les noms.' },
  attendre_ms: { type: 'number', description: 'Attente avant le retour (défaut 250 ; 800-2000 si une fenêtre/page s’ouvre).' },
}

const CONSIGNES = `Tu pilotes le PC Windows de l'utilisateur avec ecran, elements, souris, clavier, enchainer. Sois rapide et économe : chaque image coûte ~800 tokens, un clic par nom ~50, et chaque appel d'outil relit toute ta conversation.
Enchaîne : quand tu sais déjà les 2+ prochaines actions, fais-les en UN appel enchainer (ex. focus fenêtre → clic "Fichier" → attendre "Enregistrer sous" → taper le nom → Entrée). Utilise attendre:"nom" plutôt qu'un délai fixe : ça attend que la fenêtre ou le bouton apparaisse.
Mauvaise fenêtre = danger : donne fenetre:"morceau du titre ou nom du programme" avant de taper (une appli réduite dans la zone de notification est ressortie) ; en cas d'échec, l'erreur liste les fenêtres ouvertes.
Après une action, vérifie d'abord en texte (titre renvoyé, voir:"elements" avec filtre) ; une capture seulement si ça reste ambigu. Si ecran répond « écran identique », ne recapture pas tout de suite : attends un changement ou change de méthode.
Ordre de préférence :
1. Raccourcis et commandes directes : clavier touches (win+r, ctrl+l, alt+tab, k pour pause YouTube…), « start ms-settings:display » via win+r, ou PowerShell quand une commande fait le travail.
2. souris avec cible:"nom du bouton" (UI Automation, marche aussi dans Chrome) : pas besoin de voir l'écran.
3. elements avec filtre pour découvrir les noms disponibles.
4. ecran (image) seulement si tu dois voir quelque chose de visuel ou si les noms ne suffisent pas ; grille:true pour viser. Texte petit, flou ou détail à vérifier : ZOOME (zone:[x,y,w,h] ou cible:"nom") au lieu de deviner, c'est net et moins cher qu'une vue entière en grand.
Garde voir:"titre" (défaut) et ne demande voir:"image" que quand le résultat doit être vérifié visuellement.
Blender, jeux et logiciels 3D dessinent leur interface eux-mêmes : la liste d'éléments y est vide (images + x,y), et le clavier va à la zone SOUS LA SOURIS : place la souris (souris action:bouger) sur la zone avant de taper.
Ne colle jamais via le presse-papiers sans avoir vérifié que la bonne fenêtre est au premier plan (titre renvoyé). Avant de finir, vérifie que tu n'as rien laissé tapé dans une autre fenêtre.
Avant tout ce qui est irréversible ou engage l'utilisateur (achat, paiement, envoi de message, suppression, mot de passe, fermer un travail non enregistré), arrête-toi et dis-le dans ta réponse finale sans le faire.
Si une méthode échoue deux fois, change de méthode. Si un outil dit ARRÊT D'URGENCE, arrête tout immédiatement.
Réponse finale : 1 à 3 phrases, ce qui a été fait et l'état final.`

// un outil qui échoue renvoie son message au modèle (au lieu d'un refus muet)
function note($: $, t: unknown) {
  if (typeof t !== 'string' || !t.trim()) return
  $.ui.status(`pilote · ${t.trim().slice(0, 80)}`)
  P.bulle = { t: Date.now(), texte: t.trim().slice(0, 70) }   // le personnage le dit dans sa bulle
  noteT = Date.now()
}
// bulle « vraie » : les mots réels de l'action en cours (nom du bouton visé, texte tapé, touches, fenêtre),
// pas une phrase toute faite ; la note de Claude (ses propres mots) garde la priorité pendant 1,5 s
let noteT = 0
const NOMS_TOUCHES: Record<string, string> = { ctrl: 'Ctrl', shift: 'Maj', alt: 'Alt', win: 'Win', enter: 'Entrée', esc: 'Échap', tab: 'Tab', space: 'Espace',
  backspace: 'Retour', delete: 'Suppr', up: '↑', down: '↓', left: '←', right: '→', home: 'Début', end: 'Fin', pageup: 'Page ↑', pagedown: 'Page ↓',
  playpause: 'Lecture/pause', mute: 'Muet', volumeup: 'Volume +', volumedown: 'Volume −' }
function touchesLisibles(t: string) {
  return t.trim().split(/\s+/).map(c => c.split('+').map(k => NOMS_TOUCHES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k)).join(' + ')).join('  ')
}
function court(s: string, n = 26) {
  const t = String(s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
// mini-phrase dite par le personnage, construite avec les vrais mots de l'action
function phraseSouris(action: string, nom: string) {
  const n = `« ${court(nom)} »`
  switch (action) {
    case 'double': return `Double-clic sur ${n}`
    case 'droit': return `Clic droit sur ${n}`
    case 'bouger': return `Je vais sur ${n}`
    case 'molette': return `Je fais défiler ${n}`
    case 'glisser': return `Je déplace ${n}`
    default: return `Je clique sur ${n}`
  }
}
function dit(texte: string) {
  const t = texte.replace(/\s+/g, ' ').trim()
  if (!t || Date.now() - noteT < 1500) return
  P.bulle = { t: Date.now(), texte: t.length > 52 ? t.slice(0, 51) + '…' : t }
}

function refus(err: unknown) {
  return { deny: `pilote : ${err instanceof Error ? err.message : String(err)}` }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const home = ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '').replace(/\\/g, '/')
    P.dossier = `${home}/.claude/pilote`
    const cs = await $.fs.stat(`${$.plugin.root}/hooks/pilote.cs`)
    P.exe = `${P.dossier}/pilote-${cs.size}-${Math.round(cs.mtimeMs)}.exe`
    P.actif = ((await $.store.get('actif')) as boolean | undefined) ?? true
    if (!(await $.fs.exists(P.dossier))) await $.fs.write(`${P.dossier}/.garder`, '')
    $.clock.after(50, () => { void compiler($).catch(err => $.ui.log(`pilote: ${err}`)) })

    await $.tool.register({
      name: 'ecran', isDeferred: false,
      description: 'Capture d’écran nette (image ~800 tokens : à utiliser en dernier recours). Pour lire un détail ou un petit texte, ZOOME au lieu de deviner : zone:[x,y,w,h] (pixels de la dernière image) ou cible:"nom d’un élément" ; la zone revient en pixels réels, agrandie jusqu’à 2×. net:true = vue d’ensemble plus détaillée (~1 800 tokens).',
      inputSchema: {
        type: 'object',
        properties: {
          note: NOTE,
          zone: { type: 'array', items: { type: 'number' }, description: '[x,y,w,h] dans la dernière image : zoom net.' },
          cible: { type: 'string', description: 'Zoom autour de l’élément qui porte ce nom (bouton, champ, texte…), sans capture préalable.' },
          net: { type: 'boolean', description: 'Écran entier en 1568 px au lieu de 1024 (plus de détails, ~2× plus cher).' },
          grille: { type: 'boolean', description: 'Repères tous les 100 px.' },
          tous: { type: 'boolean', description: 'Tous les écrans.' },
          attendre_ms: { type: 'number' },
        },
      },
    })
    await $.tool.register({
      name: 'elements', isDeferred: false,
      description: 'Liste en texte les boutons, liens, champs, onglets… visibles de la fenêtre active (UI Automation, y compris pages web Chrome), numérotés. Bien moins cher qu’une image.',
      inputSchema: { type: 'object', properties: { filtre: { type: 'string', description: 'Mots à chercher dans les noms (conseillé).' }, max: { type: 'number' }, fenetres: { type: 'boolean', description: 'true : liste plutôt les fenêtres ouvertes (titres), de la plus en avant à la plus en arrière.' }, note: NOTE } },
    })
    await $.tool.register({
      name: 'souris', isDeferred: false,
      description: 'Souris. Vise par cible:"nom" (le plus sûr et le moins cher), par element:n (numéro de la dernière liste) ou par x,y (pixels de la dernière image). action : clic (défaut), double, droit, milieu, bouger, glisser (vers x2,y2), molette (crans>0 = haut).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['clic', 'double', 'droit', 'milieu', 'bouger', 'glisser', 'molette'] },
          cible: { type: 'string', description: 'Nom (ou début du nom) de l’élément à viser, ex. "Pause", "Enregistrer".' },
          type: { type: 'string', description: 'Avec cible : bouton, lien, champ, onglet, menu, case, item…' },
          element: { type: 'number' },
          x: { type: 'number' }, y: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
          crans: { type: 'number' }, horizontal: { type: 'boolean' },
          fenetre: FENETRE, note: NOTE, ...APRES,
        },
      },
    })
    await $.tool.register({
      name: 'clavier', isDeferred: false,
      description: 'Clavier. texte : tape tel quel (accents ok, \\n = Entrée). touches : raccourcis séparés par des espaces, ex. "win+r", "ctrl+l", "alt+f4", "tab tab enter", "k". Noms : ctrl shift alt win enter esc tab space backspace delete home end pageup pagedown up down left right f1-f24 playpause mute volumeup volumedown, lettres, chiffres.',
      inputSchema: { type: 'object', properties: { texte: { type: 'string' }, touches: { type: 'string' }, fenetre: FENETRE, note: NOTE, ...APRES } },
    })
    await $.tool.register({
      name: 'enchainer', isDeferred: false,
      description: 'Plusieurs actions souris/clavier en UN appel (bien moins cher que des appels séparés). Chaque étape peut combiner, dans cet ordre : fenetre (premier plan), attendre (jusqu’à ce qu’un titre ou bouton contenant ce texte apparaisse), souris (cible | element | x,y + action), clavier (texte | touches), delai_ms. S’arrête à la première étape qui échoue et dit laquelle.',
      inputSchema: {
        type: 'object',
        properties: {
          etapes: {
            type: 'array', description: 'Jusqu’à 30 étapes, ex. [{"fenetre":"Bloc-notes","touches":"ctrl+s"},{"attendre":"Enregistrer sous"},{"texte":"notes.txt\\n"}]',
            items: {
              type: 'object',
              properties: {
                fenetre: FENETRE,
                attendre: { type: 'string', description: 'Texte attendu dans un titre de fenêtre ou un nom d’élément.' },
                max_ms: { type: 'number', description: 'Attente maximale pour attendre (défaut 8000).' },
                action: { type: 'string', enum: ['clic', 'double', 'droit', 'milieu', 'bouger', 'glisser', 'molette'] },
                cible: { type: 'string' }, type: { type: 'string' }, element: { type: 'number' },
                x: { type: 'number' }, y: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
                crans: { type: 'number' }, horizontal: { type: 'boolean' },
                texte: { type: 'string' }, touches: { type: 'string' },
                delai_ms: { type: 'number' },
              },
            },
          },
          note: NOTE, ...APRES,
        },
        required: ['etapes'],
      },
    })
    await $.agent.register({
      name: 'pilote',
      description: 'Contrôle le PC Windows de l’utilisateur (souris, clavier, écran) pour faire une tâche à sa place : réglages Windows, applications, navigateur, vidéos… Donne-lui la tâche complète en une phrase. Économise les tokens : la boucle et ses captures restent hors de la conversation.',
      prompt: CONSIGNES,
      tools: ['mcp__pilote__ecran', 'mcp__pilote__elements', 'mcp__pilote__souris', 'mcp__pilote__clavier', 'mcp__pilote__enchainer', 'PowerShell', 'Bash'],
      model: 'sonnet',
      effort: 'low',
      maxTurns: 60,
    })
    await $.command.register({ name: 'pilote', description: 'pilote : on | off | chat on|off | cadre on|off' })
    $.ui.status(P.actif ? 'pilote · prêt' : 'pilote · arrêté')

    // overlay : cadre jaune + chat transparent
    const ov = await $.fs.stat(`${$.plugin.root}/hooks/overlay.cs`)
    P.overlayExe = `${P.dossier}/overlay-${ov.size}-${Math.round(ov.mtimeMs)}.exe`
    P.overlay = `${P.dossier}/overlay.txt`
    P.avecChat = false   // chat retiré (la barre Claude le remplace)
    P.avecCadre = ((await $.store.get('cadre')) as boolean | undefined) ?? true
    $.clock.after(300, () => { void lancerOverlay($).catch(err => $.ui.log(`pilote overlay : ${err}`)) })
    $.clock.every(20000, () => { void oublierAgentsFinis($).then(() => ecrireMaintenant($)).catch(() => {}) })   // signe de vie
    return r
  })

  // le fil du chat : chaque ligne de la conversation (principale et agents)
  on('session.append', async ($, e, next) => {
    const r = await next(e)
    try { suivre($, e as unknown as Parameters<typeof suivre>[1]) } catch { /* jamais bloquant */ }
    return r
  })

  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId) { P.agents.add(e.agentId); if (!P.agentsDepuis.has(e.agentId)) P.agentsDepuis.set(e.agentId, await $.clock.now()) }
    else { P.etat = 'réfléchit…'; P.tourPrincipal = true; P.debutTour = await $.clock.now() }
    ecrireOverlay($)
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const id = (e as { agentId?: string }).agentId
    if (id) { P.agents.delete(id); P.agentsPilote.delete(id); P.agentsDepuis.delete(id) }
    else { P.etat = e.reason === 'aborted' ? 'interrompu · à toi' : 'a fini · à toi'; P.tourPrincipal = false }
    if (!P.tourPrincipal && P.agents.size === 0) P.finMs = await $.clock.now()
    ecrireOverlay($)
    return r
  })

  // consigne courte pour la conversation principale
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    return { ...r, sections: [...r.sections, { id: 'pilote:usage', scope: 'session' as const, text: 'Plugin pilote : tu as des yeux et des mains sur le PC de l’utilisateur, sers-t’en DE TOI-MÊME dès que c’est utile, sans attendre qu’il le demande : vérifier visuellement le résultat de ton travail (une appli, un site, un jeu, un réglage), lancer ou tester ce que tu viens de modifier, régler une option qui ne se fait que dans une interface, constater un bug qu’il décrit. Pour plus d’une ou deux actions, délègue à l’agent pilote:pilote (Sonnet, captures hors contexte) avec la tâche complète ; pour une action unique et évidente, utilise directement mcp__pilote__souris cible:"…" ou mcp__pilote__clavier (avec fenetre:"…" pour viser la bonne fenêtre), et pour une courte suite connue d’avance, un seul mcp__pilote__enchainer. Reste prudent : rien d’irréversible ni d’engageant (achat, envoi, suppression, identifiants) sans son accord, et ne prends pas la main pendant qu’il joue ou travaille dans une autre fenêtre sans le prévenir.' }] }
  })

  on('command.run', { command: 'pilote' }, async ($, e) => {
    const a = e.args.trim().toLowerCase()
    if (a === 'on' || a === 'off') {
      P.actif = a === 'on'
      await $.store.set('actif', P.actif)
      $.ui.status(P.actif ? 'pilote · prêt' : 'pilote · arrêté')
    }
    const m = /^(chat|cadre)\s+(on|off)$/.exec(a)
    if (m) {
      const oui = m[2] === 'on'
      if (m[1] === 'chat') P.avecChat = oui; else P.avecCadre = oui
      await $.store.set(m[1]!, oui)
      await ecrireMaintenant($)
    }
    return { text: `pilote ${P.actif ? 'actif' : 'arrêté'} · chat ${P.avecChat ? 'affiché' : 'masqué'} · cadre jaune ${P.avecCadre ? 'activé' : 'désactivé'}. Arrêt : touche Échap pendant qu'il agit.`, isTextDisplayOnly: true as const }
  })

  on('tool.call', { tool: 'mcp__pilote__ecran' }, async ($, e) => {
    try { return await outil_ecran($, e as unknown as Record<string, unknown>) } catch (err) { return refus(err) }
  })

  on('tool.call', { tool: 'mcp__pilote__elements' }, async ($, e) => {
    try { return await outil_elements($, e as unknown as Record<string, unknown>) } catch (err) { return refus(err) }
  })

  on('tool.call', { tool: 'mcp__pilote__souris' }, async ($, e) => {
    try { return await outil_souris($, e as unknown as Record<string, unknown>) } catch (err) { return refus(err) }
  })

  on('tool.call', { tool: 'mcp__pilote__clavier' }, async ($, e) => {
    try { return await outil_clavier($, e as unknown as Record<string, unknown>) } catch (err) { return refus(err) }
  })

  on('tool.call', { tool: 'mcp__pilote__enchainer' }, async ($, e) => {
    try { return await outil_enchainer($, e as unknown as Record<string, unknown>) } catch (err) { return refus(err) }
  })
}

// un agent arrêté sans fin de tour (tué, planté) restait compté « au travail » pour toujours sur l'overlay
async function oublierAgentsFinis($: $) {
  if (!P.agents.size) return
  const liste = await $.agent.list()
  const t = await $.clock.now()
  for (const id of [...P.agents]) {
    const a = liste.find(x => x.id === id)
    const fini = a ? ['completed', 'failed', 'killed'].includes(a.status) : t - (P.agentsDepuis.get(id) ?? t) > 60000
    if (fini) { P.agents.delete(id); P.agentsPilote.delete(id); P.agentsDepuis.delete(id) }
  }
}

async function outil_ecran($: $, e: Record<string, unknown>): Promise<{ result: Bloc[] }> {
    note($, e.note)
    if (typeof e.attendre_ms === 'number') await pause($, borne(e.attendre_ms, 0, 10000))
    let reelle: [number, number, number, number] | undefined
    if (typeof e.cible === 'string' && e.cible.trim() && !Array.isArray(e.zone)) {
      await lireElements($)
      const t = trouver(e.cible.trim())
      if (!t.elt) throw new Error(`aucun élément nommé « ${e.cible} » pour zoomer (essaie elements avec filtre, ou zone:[x,y,w,h])`)
      reelle = [Math.max(0, t.elt[2] - 360), Math.max(0, t.elt[3] - 200), 720, 400]
    }
    return { result: await capture($, { tous: e.tous === true, grille: e.grille === true, zone: e.zone, reelle, largeur: e.net === true ? 1568 : undefined, qui: fil(e) }) }
  }

async function outil_elements($: $, e: Record<string, unknown>): Promise<{ result: Bloc[] }> {
    note($, e.note)
    if (typeof e.filtre === 'string' && e.filtre.trim()) dit(`Je cherche « ${court(e.filtre)} »`)
    if (e.fenetres === true) {
      const r = await exe($, ['fenetres'])
      if (!r.ok) throw new Error(r.erreur ?? 'fenêtres illisibles')
      return { result: [{ type: 'text', text: `Fenêtres ouvertes (de la plus en avant à la plus en arrière) :\n${(r.fenetres ?? []).map((f, i) => `${i} « ${f} »`).join('\n') || '(aucune)'}` }] }
    }
    return { result: [{ type: 'text', text: await texteElements($, typeof e.filtre === 'string' ? e.filtre : '', borne(e.max, 60, 300) || 60) }] }
  }

async function outil_souris($: $, e: Record<string, unknown>): Promise<{ result: Bloc[] }> {
    note($, e.note)
    const f = await focus($, e.fenetre)
    try {
      const { fait, titre } = await faireSouris($, e)
      return retour($, e, f + fait, titre)
    } catch (err) {
      if (err instanceof Introuvable) return { result: [{ type: 'text', text: f + err.message }] }
      throw err
    }
  }

async function faireSouris($: $, e: Record<string, unknown>): Promise<{ fait: string; titre?: string }> {
    const action = typeof e.action === 'string' ? e.action : 'clic'
    let p: { x: number; y: number }
    let quoi: string
    if (typeof e.cible === 'string' && e.cible.trim()) {
      const ty = typeof e.type === 'string' ? e.type : undefined
      await lireElements($)
      let t = trouver(e.cible, ty)
      // page ou menu encore en train de s'ouvrir : on réessaie un peu ici plutôt que de rendre la main au modèle
      // (un échec coûte un appel complet, qui relit toute la conversation)
      for (let essai = 0; !t.elt && essai < 3; essai++) { await pause($, 400); await lireElements($); t = trouver(e.cible, ty) }
      if (!t.elt) {
        const proches = await texteElements($, e.cible.split(/\s+/)[0] ?? '', 15)
        throw new Introuvable(`Aucun élément nommé « ${e.cible} ». ${proches}`)
      }
      p = { x: t.elt[2], y: t.elt[3] }
      dit(phraseSouris(action, t.elt[1]))
      quoi = `${t.elt[0]} « ${t.elt[1]} »${t.autres ? ` (${t.autres} autre(s) correspondance(s) : précise si ce n’est pas le bon)` : ''}`
    } else if (typeof e.element === 'number' && P.elements[e.element]) {
      // un numéro ne vaut que pour la fenêtre où la liste a été lue
      const maintenant = (await exe($, ['titre'])).titre ?? ''
      if (maintenant !== P.elementsTitre) throw new Error(`la liste d’éléments vient de « ${P.elementsTitre} », la fenêtre active est « ${maintenant} » : relis elements ou vise par cible`)
      const el = P.elements[e.element]!
      p = { x: el[2], y: el[3] }
      dit(phraseSouris(action, el[1]))
      quoi = `${el[0]} « ${el[1]} »`
    } else if (typeof e.x === 'number' && typeof e.y === 'number') {
      p = reel(e.x, e.y)
      quoi = `(${e.x}, ${e.y})`
    } else throw new Error('donne cible, element ou x,y')

    let r: Rep
    if (action === 'glisser') { const q = reel(Number(e.x2), Number(e.y2)); r = await agir($, ['glisser', p.x, p.y, q.x, q.y]) }
    else if (action === 'molette') r = await agir($, ['molette', p.x, p.y, Math.round(Number(e.crans ?? -3)), e.horizontal === true ? 1 : 0])
    else if (action === 'bouger') r = await agir($, ['bouger', p.x, p.y])
    else r = await agir($, ['clic', p.x, p.y, action === 'droit' ? 'droit' : action === 'milieu' ? 'milieu' : 'gauche', action === 'double' ? 2 : 1])
    return { fait: `${action} sur ${quoi} fait.`, titre: r.titre }
  }

async function outil_clavier($: $, e: Record<string, unknown>): Promise<{ result: Bloc[] }> {
    note($, e.note)
    const f = await focus($, e.fenetre)
    const { fait, titre } = await faireClavier($, e)
    return retour($, e, f + fait, titre)
  }

async function faireClavier($: $, e: Record<string, unknown>): Promise<{ fait: string; titre?: string }> {
    const fait: string[] = []
    let r: Rep | undefined
    if (typeof e.texte === 'string' && e.texte) { dit(`J'écris « ${court(e.texte, 30)} »`); r = await agir($, ['texte', b64(e.texte)]); fait.push(`texte tapé (${e.texte.length} car.)`) }
    if (typeof e.touches === 'string' && e.touches.trim()) { dit(`J'appuie sur ${touchesLisibles(e.touches)}`); r = await agir($, ['touches', combos(e.touches)]); fait.push(`touches « ${e.touches.trim()} »`) }
    if (!fait.length) throw new Error('donne "texte" ou "touches"')
    return { fait: fait.join(', ') + '.', titre: r?.titre }
  }

// plusieurs actions en UN appel : chaque appel d'outil relit toute la conversation, enchaîner coûte bien moins cher
async function outil_enchainer($: $, e: Record<string, unknown>): Promise<{ result: Bloc[] }> {
    note($, e.note)
    const etapes = Array.isArray(e.etapes) ? (e.etapes as Record<string, unknown>[]).slice(0, 30) : []
    if (!etapes.length) throw new Error('donne "etapes" : une liste d’actions')
    const journal: string[] = []
    let titre: string | undefined
    for (const [i, s] of etapes.entries()) {
      const n = `${i + 1}.`
      try {
        let fait = await focus($, s.fenetre)
        if (typeof s.attendre === 'string' && s.attendre.trim()) fait += (await attendreQue($, s.attendre.trim(), borne(s.max_ms, 8000, 60000) || 8000)) + ' '
        if ((typeof s.cible === 'string' && s.cible.trim()) || typeof s.element === 'number' || typeof s.x === 'number') {
          const r = await faireSouris($, s); fait += r.fait + ' '; titre = r.titre
        }
        if ((typeof s.texte === 'string' && s.texte) || (typeof s.touches === 'string' && s.touches.trim())) {
          const r = await faireClavier($, s); fait += r.fait + ' '; titre = r.titre
        }
        if (typeof s.delai_ms === 'number') { await pause($, borne(s.delai_ms, 0, 10000)); fait += `pause ${s.delai_ms} ms. ` }
        journal.push(`${n} ${fait.trim() || '(étape vide)'}`)
        await pause($, 150)
      } catch (err) {
        journal.push(`${n} ÉCHEC : ${err instanceof Error ? err.message : String(err)}`)
        journal.push(`Arrêt à l’étape ${i + 1}/${etapes.length} ; les suivantes n’ont pas été faites.`)
        return retour($, { ...e, voir: e.voir === 'rien' ? 'titre' : e.voir }, journal.join('\n'), titre)
      }
    }
    return retour($, e, journal.join('\n') + `\nToutes les étapes (${etapes.length}) faites.`, titre)
  }
