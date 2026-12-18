import { atom, read, update } from 'claude-code'
import type { Register, EngineInterface, RenderElement } from 'claude-code'
import { construireCarte, planFichier, EXTENSIONS, DOSSIERS_IGNORES, TAILLE_MAX, type Fichier } from './carte.ts'
import { nettoyer, plier } from './sortie.ts'
import type { Popup, GenrePopup } from '../types'

// Plan du chantier et numéros (n°1 … n°18) : ../SOMMAIRE.md

// ───────── popups : une petite carte au-dessus de la zone de saisie, qui s'efface seule ─────────
const POPUP = atom({ plugin: 'econome', key: 'popup' } as const, null)
const LOOK: Record<GenrePopup, { icone: string; couleur: string }> = {
  lecon: { icone: '🧠', couleur: 'claude' },
  compact: { icone: '🗜️', couleur: 'success' },
  clear: { icone: '🧹', couleur: 'suggestion' },
  modele: { icone: '⚡', couleur: 'merged' },
  carnet: { icone: '📒', couleur: 'warning' },
  lecons: { icone: '🎓', couleur: 'claude' },
  copilote: { icone: '🧭', couleur: 'suggestion' },
}
let popupId = 0
async function popup($: EngineInterface, p: Omit<Popup, 'id'>, ms = 9000) {
  const id = ++popupId
  await update($, POPUP, () => ({ ...p, id }))
  $.clock.after(ms, () => { void update($, POPUP, cur => (cur?.id === id ? null : cur)) })
}

// ───────── réglages ─────────
const ROUTEUR = 'haiku'         // n°7 : le routeur rapide (Haiku 5.5)…
const ROUTEUR_SECOURS = 'sonnet' // …et Sonnet si Haiku ne rend rien d'exploitable
const SONNET = 'sonnet'          // consolidation des leçons, recettes, loupe
const MAX_MESSAGE = 3000        // caractères du message lus par le routeur
const SEUIL_CLEAR = 8000        // tokens de contexte en dessous desquels un /clear ne rapporte rien
const MARQUEURS_PROJET = ['.git', 'package.json', 'index.html', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'project.godot']
let COMPACT_MIN = 100000      // en dessous, une compaction ne rapporte rien : le routeur ne la propose pas
const PALIER_SECU = 250000      // filet : au-delà, compaction en fin de tour même sans pause naturelle
let CACHE_FROID_MS = 55 * 60000 // n°4 : le cache du prompt expire après 1 h ; marge de 5 min
let FROID_AVANT_MS = 50 * 60000 // compaction faite PENDANT l'absence, tant que le cache est encore chaud
let COMPACT_ETAPE = 160000     // fin de tour au-delà : compaction tout de suite (temps masqué, pendant que l'utilisateur lit)
const VERSION = '0.2.0'
let FROID_COMPACT = 100000    // n°4 : au retour d'une pause, compacter si le contexte dépasse ça
let BASCULE_LIBRE = 30000     // n°3 : sous ce contexte, changer de modèle ne coûte presque rien
const MAX_INDEX = 7000         // caractères de l'index de l'atelier injectés dans les règles
const LECONS_GLOBAL = 24        // leçons générales gardées au plus (sur la façon de comprendre et servir l'utilisateur)
const LECONS_PROJET = 8         // leçons par projet au plus (pièges techniques, préférences propres au projet)
const OUBLI_JOURS = 45          // une leçon vue une seule fois et jamais reconfirmée disparaît après ce délai
// images lues avec Read : 31 % de tout le contexte relu (mesuré sur 97 sessions, 1 319 tokens/image en moyenne).
const IMAGE_LUE = /\.(png|jpe?g|bmp)$/i
const PIXELS_MAX = 1150000   // = limite native de l'API : on ne floute plus les captures (qualité visuelle)
const BORD_MAX = 1568
// n°5 : lecture poussée
const LECTURE_GROSSE = 2500     // lignes au-delà desquelles un Read entier reçoit le début + le plan
const LECTURE_DEBUT = 600
// n°8/13 : sorties
const VESTIAIRE_DEFAUT = 9000   // caractères au-delà desquels une sortie est pliée
const VESTIAIRE_PLACES = 60     // fichiers tournants
// n°11 : copilote
const COPILOTE_MAX_LIGNES = 320
const COPILOTE_MAX_CARTE = 45000
// n°15 : recettes
const RECETTES_TOUS_LES = 24 * 3600000

const SYSTEME_CONSOLIDER = `Tu tiens le carnet de leçons d'un assistant de code, appris de ses ratés avec UN utilisateur. On te donne le carnet actuel et de nouvelles leçons brutes. Rends le carnet mis à jour.

Format : une leçon par ligne, exactement :
- [portée] (×n, AAAA-MM-JJ) texte
portée = global (façon de comprendre et de servir l'utilisateur, valable sur TOUS ses projets) ou le nom du projet (piège technique, préférence propre au projet). n = nombre de fois où la leçon a été constatée. date = dernière fois constatée.

Règles :
- Fusionne les leçons qui disent la même chose (additionne n, garde la date la plus récente) et généralise en une règle claire et actionnable.
- Une leçon récente qui contredit une ancienne la remplace (l'utilisateur a changé d'avis).
- Une leçon marquée global qui ne vaut visiblement que pour un projet ou une appli (un module, une voix, une API précise) : range-la sous ce projet si son nom apparaît dans les leçons, sinon garde-la global.
- Supprime les leçons à n=1 dont la date a plus de ${OUBLI_JOURS} jours, et celles trop anecdotiques pour resservir.
- Au plus ${LECONS_GLOBAL} leçons global et ${LECONS_PROJET} par projet. Si ça déborde, FUSIONNE d'abord les leçons voisines (même thème : UI/esthétique, vérification, autonomie, communication…) en une règle plus générale qui garde l'essentiel de chacune ; ne supprime qu'ensuite, en gardant celles au n le plus haut, puis les plus récentes.
- Chaque texte : 160 caractères max, à l'impératif, adressé à l'assistant, sans détail jetable (pas de numéro de ligne ni de valeur ponctuelle).
- Réponds UNIQUEMENT avec les lignes du carnet, rien d'autre. Carnet vide : réponds VIDE.`

// consignes données au résumeur à CHAQUE compaction (palier, /compact, automatique)
function pyramide(transcript: string) {
  return `RÉSUMÉ EN PYRAMIDE (plugin econome) : plus une partie de la conversation est ancienne, plus elle est condensée ; plus elle est récente, plus elle est précise.
- Sujets anciens et terminés : une ligne chacun (ce qui a été fait, résultat, fichiers).
- Milieu : décisions prises et leur raison, fichiers créés/modifiés avec chemins exacts, ce qui a été essayé et a échoué (pour ne pas le refaire), préférences exprimées par l'utilisateur.
- Tâche en cours : détaillée — objectif exact, état actuel, prochaines étapes, erreurs exactes non résolues, valeurs, chemins, commandes et réglages précis.
- Derniers messages de l'utilisateur : presque mot pour mot.
- Ne recopie jamais un contenu de fichier, un log ni la description d'une capture : le chemin suffit, il pourra être relu.
- Chaque échange est archivé mot pour mot (numéroté #n) et récupérable avec l'outil mcp__econome__rappel : pour un vieux détail, une ligne avec son numéro d'échange suffit.
- Termine par cette ligne exacte : « Détail perdu ? Transcript brut : ${transcript || '~/.claude/projects/<dossier>/<session>.jsonl'} (chercher dedans avec Grep, ne pas le lire en entier). »`
}

type $ = EngineInterface
type Modele = 'sonnet' | 'opus'
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type Decision = { model: Modele; effort: Effort; clear: boolean; compact: boolean; contexte: string; raison: string }
type Compteur = { tours: number; entree: number; cacheEcrit: number; cacheLu: number; sortie: number }
type Stats = { depuis: string; usd: number; routeur: Compteur; parModele: Record<string, Compteur>; clears: number; compactions?: number }
type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }

// n°18 : le thermostat — chaque système compte ses effets ; les règles en déduisent s'il reste allumé
type Thermo = {
  depuis: string
  copilote: { essais: number; touches: number }
  lecture: { limitees: number; redemandees: number }
  vestiaire: { plies: number; rouverts: number; gagne: number; seuil: number }
  nettoyage: { gagne: number }
  bascules: { evitees: number; faites: number }
  compaction: { ok: number; echecs: number; gagne: number; froid: number }
  routeur: { rapide: number; haiku: number; secours: number }
  effort: { montees: number; baisses: number }
  coach: { notes: number }
  attentes?: number
  memoire?: number
  loupe: { appels: number; gagne: number }
  souvenirs: { appels: number; trouves: number }
}
function thermoVide(): Thermo {
  return {
    depuis: maintenant(),
    copilote: { essais: 0, touches: 0 }, lecture: { limitees: 0, redemandees: 0 },
    vestiaire: { plies: 0, rouverts: 0, gagne: 0, seuil: VESTIAIRE_DEFAUT }, nettoyage: { gagne: 0 },
    bascules: { evitees: 0, faites: 0 }, compaction: { ok: 0, echecs: 0, gagne: 0, froid: 0 },
    routeur: { rapide: 0, haiku: 0, secours: 0 }, effort: { montees: 0, baisses: 0 },
    coach: { notes: 0 }, loupe: { appels: 0, gagne: 0 }, souvenirs: { appels: 0, trouves: 0 },
  }
}
// un système qui fait perdre se coupe, mais retente 1 fois sur 8 pour voir si ça a changé
function allume(essais: number, reussites: number, tauxMin: number) {
  if (essais < 10) return true
  if (reussites / essais >= tauxMin) return true
  return Math.random() < 0.125
}
const copiloteAllume = () => allume(T.copilote.essais, T.copilote.touches, 0.3)
const lectureAllumee = () => allume(T.lecture.limitees, T.lecture.limitees - T.lecture.redemandees, 0.5)
// les compteurs vieillissent : au-delà de 60 essais on divise par 2 (le thermostat suit les habitudes récentes)
function vieillir() {
  if (T.copilote.essais > 60) { T.copilote.essais /= 2; T.copilote.touches /= 2 }
  if (T.lecture.limitees > 60) { T.lecture.limitees /= 2; T.lecture.redemandees /= 2 }
  if (T.vestiaire.plies > 60) { T.vestiaire.plies /= 2; T.vestiaire.rouverts /= 2 }
  // vestiaire : trop de sorties rouvertes → plier moins tôt ; presque jamais → plier plus tôt
  if (T.vestiaire.plies >= 10) {
    const taux = T.vestiaire.rouverts / T.vestiaire.plies
    if (taux > 0.35) T.vestiaire.seuil = Math.min(30000, Math.round(T.vestiaire.seuil * 1.3))
    else if (taux < 0.05) T.vestiaire.seuil = Math.max(5000, Math.round(T.vestiaire.seuil * 0.9))
  }
}
let T: Thermo = thermoVide()

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const rang = (x: Effort) => EFFORTS.indexOf(x)

// état du module : repart de zéro à chaque rechargement, relu depuis $.store au session.start
const E = {
  actif: false,
  decision: undefined as Decision | undefined,
  base: '',
  home: '',
  projets: [] as string[],
  cartesSales: new Set<string>(),   // n°10 : seulement les projets touchés
  dernierCout: 0,
  mesure: 'stats',
  conv: 'defaut',
  clearAuto: false,
  compactEnCours: false,
  reprise: false,
  projet: '',         // dossier projet de lancement ('' = dossier perso)
  projetActif: '',    // n°6 : projet déduit des fichiers modifiés (racine)
  projetsVus: new Set<string>(),
  carnet: '',
  outils: '',
  lecons: '',
  leconsBrutes: '',
  consolidation: false,
  compteParHook: false,
  palierEnAttente: false,
  compactVoulue: false,
  tourEnCours: false,
  finTour: 0,                                   // n°4 : heure de la fin du dernier tour
  lus: new Map<string, number>(),               // fichiers lus (minuscule → mtime) : le copilote ne les renvoie pas
  demandesEntieres: new Set<string>(),          // n°5 : Read limité déjà fait → la 2e demande passe entière
  copilote: [] as string[],                     // n°11 : fichiers proposés pour ce tour
  copiloteTouche: false,
  etape: { n: 0, erreur: false, trivial: true }, // n°14
  coachTour: { petits: 0, images: 0, navig: 0, dit: new Set<string>() },
  node: 'node',
  scripts: '',
  vestiaireN: 0,
  pret: null as Promise<void> | null,
  testCompact: false,
  test: false,
  filtresNotes: new Set<string>(), // ECONOME_TEST_COMPACT=1 : compaction forcée en fin de tour (tests de bout en bout)
  off: false,          // ECONOME_OFF=1 : claude annexe (loupe) → econome ne fait rien du tout
  sid: '',             // id de session : l'état survit à /reload-plugins
  tourId: 0,           // change à chaque message : annule une compaction « absence » programmée
  dernierMessage: '',
  tourFichiers: new Set<string>(),   // mémoire de conversation : ce que le tour a modifié
  tourCommandes: [] as string[],
  echange: 0,                        // numéro du dernier échange archivé
  sommaireAJoindre: false,           // après une compaction : le sommaire revient devant le modèle
}
type Memo = { conv: string; decision?: Decision; finTour: number; projetActif: string; t: number; echange?: number }
async function memoriser($: $) {
  if (!E.sid || !E.actif) return
  try {
    const m = ((await $.store.get('sessions')) as Record<string, Memo> | undefined) ?? {}
    m[E.sid] = { conv: E.conv, decision: E.decision, finTour: E.finTour, projetActif: E.projetActif, t: Date.now(), echange: E.echange }
    await $.store.set('sessions', Object.fromEntries(Object.entries(m).sort((a, b) => b[1].t - a[1].t).slice(0, 15)))
  } catch { /* rien */ }
}

const SYSTEME_ROUTEUR = `Tu es le routeur d'un assistant de code (Claude Code). Pour le nouveau message de l'utilisateur, choisis le modèle et l'effort. LA QUALITÉ PASSE AVANT LE COÛT : n'économise que sur ce qui est vraiment trivial ; au moindre doute, monte. Tu ne réponds jamais au message lui-même.

Réponds UNIQUEMENT avec un objet JSON sur une ligne, rien d'autre :
{"model":"sonnet|opus","effort":"low|medium|high|xhigh|max","clear":false,"raison":"…"}

model
- "opus" : toute NOUVELLE fonctionnalité ou écran que l'utilisateur verra (la qualité UI/UX, les cas limites et la finition comptent), design, bug difficile ou inexpliqué, conception/architecture, refactor sur plusieurs fichiers, raisonnement délicat, ou quand la dernière réponse montre un échec ou une insatisfaction. En cas de doute sur une tâche de code : opus.
- "opus" aussi pour : tout ce qui touche au visuel ou à l'esthétique (même une retouche de couleur, de mise en page, de 3D), toute demande longue ou qui empile plusieurs demandes, tout travail dans un gros projet, toute analyse ou explication technique qui demande de réfléchir.
- "sonnet" : seulement bavardage, oui/non, merci, question factuelle simple sans code, commande unique évidente (git, publication).
- Changer de modèle fait relire tout le contexte sans cache (cher quand tokens_contexte est grand) : garde le modèle actuel si l'écart de qualité attendu est faible.

effort
- low : salutations, oui/non, merci, reformulation, question factuelle simple.
- medium : questions et petites retouches.
- high : tout code, toute retouche, débogage, explication technique, décisions qui comptent.
- xhigh : nouvelle fonctionnalité ou écran, travail visuel/design/3D, grosse demande (plusieurs demandes, plusieurs fichiers, gros projet), architecture, échec ou insatisfaction signalés. max : refonte majeure ou échec répété.

clear (vide la conversation, seul le mini-contexte est gardé)
- true seulement si le message ouvre un sujet SANS rapport avec le contexte (autre projet, ou tâche précédente terminée et nouvelle tâche indépendante) ET tokens_contexte > 15000.
- false si le message s'appuie sur ce qui précède (ça, ce, continue, corrige, encore, et si, ok, go, le bug, la page…) ou en cas de doute.

raison : 50 caractères max.`

// travail de fond (après la décision, pendant que le modèle principal répond) : mini-contexte + leçon
const SYSTEME_SUIVI = `Tu tiens le mini-contexte d'une conversation entre un utilisateur et son assistant de code (Claude Code), et tu repères les ratés de l'assistant. On te donne le contexte précédent, la dernière réponse de l'assistant et le nouveau message de l'utilisateur. Tu ne réponds jamais au message lui-même.

Réponds UNIQUEMENT avec un objet JSON sur une ligne : {"contexte":"…","lecon":""}

contexte : résumé à jour, 700 caractères max, style télégraphique : projet et dossier, tâche en cours, décisions prises, fichiers touchés, ce qui reste à faire. Intègre la dernière réponse et le nouveau message.

lecon : "" presque toujours. Remplis-la seulement si le message montre que la dernière réponse a raté (l'utilisateur corrige, répète sa demande, dit non / pas ça / ça marche pas, s'agace, précise ce qu'il voulait vraiment) ou valide explicitement une façon de faire non évidente. Écris alors UNE leçon réutilisable pour l'assistant, 160 caractères max, à l'impératif : ce qui a été mal compris ou mal fait → ce qu'il faut faire à la place. Ex. : « "met tout en place" = tout faire de bout en bout, sans laisser de réglage manuel à l'utilisateur ». Commence par [global] seulement si elle vaut pour TOUS ses projets (façon de comprendre/servir l'utilisateur) ; par [projet] si elle tient à ce projet ou cette appli (fonctionnalité, module, API, piège technique). Pas de leçon pour une simple nouvelle demande ni pour un bug ordinaire en cours de travail.`

// A1 : en fin de tour, l'échange clôt-il une étape ? (alors on compacte pendant que l'utilisateur lit)
const SYSTEME_ETAPE = `On te donne la dernière demande d'un utilisateur à son assistant de code et la fin de la réponse de l'assistant.
Dis si cet échange CLÔT une étape : le travail demandé est fait et rendu compte, ou la question a reçu sa réponse, de sorte que la suite n'aura plus besoin du détail mot pour mot des échanges précédents (le résumé suffira).
fini=false si l'assistant pose une question, propose des options, attend un choix ou un test de l'utilisateur, signale un échec ou un travail partiel, ou si c'est incertain.
Réponds UNIQUEMENT : {"fini":true} ou {"fini":false}`

const SYSTEME_COPILOTE = `Tu prépares le terrain pour un assistant de code. On te donne la carte d'un projet (fichiers, fonctions, sections avec leurs numéros de ligne), le contexte de la conversation et le nouveau message de l'utilisateur.
Choisis les passages de code que l'assistant devra presque sûrement lire ou modifier pour traiter CE message : au plus 3 plages, ${COPILOTE_MAX_LIGNES} lignes en tout, chacune centrée sur les fonctions/sections concernées (prends la plage de la fonction entière, de sa ligne à la suivante).
Si le message n'est pas une tâche sur le code de ce projet, ou si tu n'es pas sûr, réponds {"extraits":[]}.
Réponds UNIQUEMENT en JSON sur une ligne : {"extraits":[{"f":"chemin/relatif","de":123,"a":180}]}`

const SYSTEME_RECETTES = `On te donne, session par session, les commandes shell réussies d'un assistant de code sur le PC d'un utilisateur (Windows, Git Bash et PowerShell).
Repère les PROCÉDURES qui reviennent (même enchaînement dans au moins 2 sessions, ou procédure longue manifestement réutilisable : publier une version, compiler et installer une appli, déployer, vérifier une page…).
Écris au plus 6 recettes, en Markdown, chacune exactement ainsi :
### nom-court
Quand : une ligne.
\`\`\`
commandes exactes, avec chemins réels ; <ENTRE_CHEVRONS> pour ce qui change d'une fois à l'autre
\`\`\`
Pas de recette pour une commande isolée triviale. Rien d'autre que les recettes. Aucune recette valable : réponds VIDE.`

function regles(cartes: string, atelier: string, index: string, lecons: string) {
  return `# Token economy (plugin econome)
Answer quality ALWAYS comes first (depth of thinking, visual polish, reading the code you need); the tips below only cut waste, never quality:
- Code maps: ${cartes}/<project-folder-name>.md lists each project's files, sections, functions and HTML ids with exact line numbers, kept fresh automatically. Before exploring a project, read its map, then Read only the needed range (offset/limit). A whole Read of a big code file returns its first lines plus its outline; ask again for the whole file only if you truly need all of it.
- A message may arrive with "Copilote econome" excerpts: the code econome expects you need, already read for you. Use them instead of re-reading those ranges.
- Locate with Grep; never re-read a file already in context unless it changed.
- Visual work (UI, sites, games, 3D) is judged with eyes: always look at the real result with a screenshot and polish until it is genuinely beautiful; never trade visual quality for tokens. Check plain errors in text first (console, sizes), but do not skip the visual check. To inspect a fine detail, crop that zone with a script and Read the crop.
- Batch mechanical steps into one script/command rather than many small tool calls: each call re-reads the whole context. To wait for something, use Monitor or run_in_background, never sleep loops.
- Change existing files with Edit, not Write (Write re-sends the whole file).
- Keep bulky material out of the conversation with econome's own tools (they are not subagents you need permission for): mcp__econome__lire_et_repondre (question about big files you don't need verbatim), mcp__econome__regarder (question about an image/screenshot when you only need the answer), mcp__econome__rechercher (web research, returns a short sourced answer), mcp__econome__souvenir (what was done/decided/found in past conversations: how something was deployed, a past bug, a setting).
- Conversation archive: every exchange of this conversation is archived verbatim and numbered (#n). After a compaction, when you need an exact old detail (code, command, value, path, decision, what the user said), call mcp__econome__rappel instead of guessing or redoing the work.
- Long command outputs are folded: the middle is saved to a file whose path is given (Read it with offset/limit if needed).
- No other subagents unless the user asks for them.
- Replies: answer directly, no preamble, no recap beyond what the user needs.
- Script workshop: ${atelier} holds reusable scripts, listed in ${atelier}/INDEX.md (copied below), and RECETTES.md (command recipes learned automatically from past sessions). Reuse one instead of rewriting it. When you write a mechanical script likely useful again (build+check, page/game check, scaffold, config recipe, data extraction), make it generic with arguments, save it there, and add one line to INDEX.md: \`- name — what it does — how to call it\`. Run them with full paths; never cd into the workshop.
${index ? `\n<atelier_index>\n${index}\n</atelier_index>` : ''}${lecons ? `\n\n# Lessons learned with this user (econome, from past misses — apply them)\n${lecons}` : ''}`
}

// n°9 : compétences jamais utilisées : retirées de la liste envoyée au modèle (elles restent utilisables par /nom)
const COMPETENCES_CACHEES = /^(ship-local|steward|claude-approvals|keybindings-help|hostinger:|shopify-plugin:|fewer-permission-prompts|statusline)/  // seulement l'inutile : les compétences de création restent visibles
function filtrerCompetences(texte: string) {
  return texte.split(/\n(?=- )/).filter(b => !COMPETENCES_CACHEES.test(b.slice(2))).join('\n')
}
// n°9 : instructions MCP verbeuses → version courte, même consigne
const MCP_COURT: Record<string, string> = {
  context7: 'Use Context7 (resolve-library-id, then query-docs) before writing code or stating facts about a library/SDK/API/CLI whose current API, options or versions you are not sure of, and for upgrades, migrations and library errors. Skip it for general concepts, basic language features, and APIs already used in the user\'s code.',
}
function raccourcirMcp(texte: string) {
  return texte.replace(/(^|\n)## ([^\n]+)\n([\s\S]*?)(?=\n## |$)/g, (tout, debut: string, nom: string) => {
    const court = MCP_COURT[nom.trim()]
    return court ? `${debut}## ${nom}\n${court}\n` : tout
  })
}

// ───────── petits outils sans $ ─────────
function vide(): Compteur { return { tours: 0, entree: 0, cacheEcrit: 0, cacheLu: 0, sortie: 0 } }
function maintenant() { return new Date().toISOString().slice(0, 16).replace('T', ' ') }
function statsVides(): Stats { return { depuis: maintenant(), usd: 0, routeur: vide(), parModele: {}, clears: 0 } }
function slash(p: string) { return p.replace(/\\/g, '/').replace(/\/+$/, '') }
function cle(p: string) { return slash(p).toLowerCase() }
function k(n: number) { return n >= 1000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'k' : String(Math.round(n)) }
function f(nom: string) { return `${E.base}/${nom}` }
function fc(quoi: 'contexte' | 'conclusion') { return `${E.base}/conversations/${E.conv}-${quoi}.md` }
function ajouter(c: Compteur, u: Usage) {
  c.tours++; c.entree += u.input_tokens ?? 0; c.cacheEcrit += u.cache_creation_input_tokens ?? 0
  c.cacheLu += u.cache_read_input_tokens ?? 0; c.sortie += u.output_tokens ?? 0
}
function resume(s: Stats, actif: boolean) {
  const t = [s.routeur, ...Object.values(s.parModele)].reduce((a, c) => ({ e: a.e + c.entree + c.cacheEcrit, l: a.l + c.cacheLu, o: a.o + c.sortie }), { e: 0, l: 0, o: 0 })
  const modeles = Object.entries(s.parModele).map(([m, c]) => `${m.replace('claude-', '')}×${c.tours}`).join(' ') || 'aucun tour'
  return `[${s.depuis}, éco ${actif ? 'on' : 'off'}] $${s.usd.toFixed(3)} · ${modeles} · routeur×${s.routeur.tours} · entrée+cache écrit ${k(t.e)} · cache lu ${k(t.l)} · sortie ${k(t.o)}`
}
function json<T>(texte: string): T { return JSON.parse(texte.slice(texte.indexOf('{'), texte.lastIndexOf('}') + 1)) as T }
// n°7 : messages qui n'ont pas besoin du routeur (on garde la décision en cours).
// « non », « ? », « pas ça » restent au routeur : ils signalent souvent un raté, d'où il tire une leçon.
const TRIVIAL = /^\s*(ok+|oki|okay|oui|ouais|merci|mrc|thx|top|parfait|super|nickel|go+|vas[- ]?y|continue|c ?bon|c'?est bon|d'?acc?ord|dac|ça marche|ca marche|yes)\s*[?!.]*\s*$/i
function trivial(t: string) { return t.length <= 24 && TRIVIAL.test(t) }

// ───────── outils avec $ ─────────
async function lire($: $, p: string) { try { return String(await $.fs.read(p)) } catch { return '' } }
async function stats($: $): Promise<Stats> { return ((await $.store.get(E.mesure)) as Stats | undefined) ?? statsVides() }
const cleThermo = () => (E.test ? 'thermostat-test' : 'thermostat')
// D8 : plusieurs sessions (et les annexes) écrivent le même thermostat : on ajoute nos deltas à la valeur stockée
let Tbase: Thermo = thermoVide()
const cloner = <X,>(x: X): X => JSON.parse(JSON.stringify(x)) as X
function fusion(stocke: unknown, base: unknown, local: unknown): unknown {
  if (typeof local === 'number') return (typeof stocke === 'number' ? stocke : 0) + local - (typeof base === 'number' ? base : 0)
  if (local && typeof local === 'object') {
    const o: Record<string, unknown> = { ...((stocke && typeof stocke === 'object' ? stocke : {}) as Record<string, unknown>) }
    for (const [c, v] of Object.entries(local)) o[c] = fusion((stocke as Record<string, unknown> | undefined)?.[c], (base as Record<string, unknown> | undefined)?.[c], v)
    return o
  }
  return local
}
async function sauverThermo($: $) {
  if (!E.actif) return
  try {
    const stocke = (await $.store.get(cleThermo())) as Thermo | undefined
    T = { ...thermoVide(), ...(fusion(stocke ?? thermoVide(), Tbase, T) as Thermo) }
    if (stocke?.depuis) T.depuis = stocke.depuis
    T.vestiaire.seuil = Math.max(5000, Math.min(30000, T.vestiaire.seuil))
    vieillir()
    Tbase = cloner(T)
    await $.store.set(cleThermo(), T)
  } catch { /* rien */ }
}
async function suivreCout($: $, s: Stats) {
  const c = (await $.session.usage()).cost?.usd ?? 0
  if (c >= E.dernierCout) s.usd += c - E.dernierCout
  E.dernierCout = c
}
async function statut($: $) {
  const u = await $.session.usage()
  const h5 = u.rateLimits.find(r => r.kind === 'five_hour')
  const quota = h5 ? ` · 5h ${h5.percentUsed}%` : ''
  const d = E.decision
  const ctx = u.context.tokens ?? 0
  const plein = Math.min(5, Math.round((ctx / PALIER_SECU) * 5))
  const jauge = ctx ? ` · ${'▰'.repeat(plein)}${'▱'.repeat(5 - plein)} ${k(ctx)}` : ''
  $.ui.status(E.actif ? `éco · ${d ? d.model + '·' + d.effort : 'auto'}${jauge}${quota}` : `éco off${quota}`)
}
// écritures du journal en file : deux noter() simultanés se relisaient puis s'écrasaient (lignes perdues)
let fileJournal: Promise<void> = Promise.resolve()
function noter($: $, ligne: string): Promise<void> {
  const horodatee = `${new Date().toISOString().slice(0, 19)} v${VERSION} ${E.conv.slice(-8)} ${ligne}\n`
  fileJournal = fileJournal.then(async () => {
    const journal = (await lire($, f('journal.log'))).split('\n').slice(-4000).join('\n')
    await $.fs.write(f('journal.log'), journal + horodatee)
  }).catch(() => {})
  return fileJournal
}
async function lancerNode($: $, args: string[], timeoutMs = 120000) {
  const r = await $.process.run([E.node, ...args], { timeoutMs })
  const derniere = r.stdout.trim().split(/\r?\n/).pop() ?? ''
  return JSON.parse(derniere) as Record<string, unknown>
}

// ───────── cartes du code ─────────
async function estProjet($: $, d: string) {
  for (const m of MARQUEURS_PROJET) if (await $.fs.exists(`${d}/${m}`)) return true
  return false
}
async function trouverProjets($: $, cwd: string) {
  if (cwd.toLowerCase() !== E.home.toLowerCase() && (await estProjet($, cwd))) return [cwd]
  const out: string[] = []
  for (const e of await $.fs.list(cwd)) {
    if (e.kind !== 'dir' || e.isLink || e.name.startsWith('.') || /^(AppData|Application Data|Local Settings)$/i.test(e.name)) continue
    try { if (await estProjet($, `${cwd}/${e.name}`)) out.push(`${cwd}/${e.name}`) } catch { /* dossier protégé */ }
    if (out.length >= 20) break
  }
  return out
}
// n°6/10 : la racine de projet d'un fichier : un projet connu, sinon le dossier parent qui porte un marqueur
async function racineDe($: $, fichier: string) {
  const p = cle(fichier)
  const connu = E.projets.filter(r => p.startsWith(cle(r) + '/')).sort((a, b) => b.length - a.length)[0]
  if (connu) return connu
  const parts = slash(fichier).split('/')
  for (let i = parts.length - 1; i >= 2; i--) {
    const d = parts.slice(0, i).join('/')
    if (cle(d) === cle(E.home) || cle(d).startsWith(cle(E.home) + '/.claude') || cle(d).includes('/appdata/')) return ''
    try { if (await estProjet($, d)) return d } catch { return '' }
  }
  return ''
}
async function parcourir($: $, d: string, rel: string, prof: number, acc: { fichiers: { chemin: string; abs: string }[]; mtimeMax: number }) {
  for (const e of await $.fs.list(d)) {
    if (e.kind === 'dir') {
      if (prof < 4 && !e.isLink && !DOSSIERS_IGNORES.has(e.name) && !e.name.startsWith('.')) await parcourir($, `${d}/${e.name}`, rel + e.name + '/', prof + 1, acc)
    } else if (e.kind === 'file' && EXTENSIONS.test(e.name) && !/\.min\./.test(e.name) && e.size < TAILLE_MAX) {
      acc.fichiers.push({ chemin: rel + e.name, abs: `${d}/${e.name}` })
      acc.mtimeMax = Math.max(acc.mtimeMax, e.mtimeMs)
    }
  }
}
const nomProjet = (racine: string) => (racine.split('/').pop() ?? racine).replace(/[^\w.-]+/g, '_')
async function carteAJour($: $, racine: string, forcer = false) {
  const nom = racine.split('/').pop() ?? racine
  const chemin = f(`cartes/${nom}.md`)
  const acc = { fichiers: [] as { chemin: string; abs: string }[], mtimeMax: 0 }
  await parcourir($, racine, '', 0, acc)
  if (!acc.fichiers.length) return null
  if (!forcer && (await $.fs.exists(chemin)) && (await $.fs.stat(chemin)).mtimeMs >= acc.mtimeMax) return { nom, chemin, refaite: false, lignes: 0, tokens: 0 }
  const contenus: Fichier[] = []
  for (const x of acc.fichiers) contenus.push({ chemin: x.chemin, texte: await lire($, x.abs) })
  const carte = construireCarte(nom, contenus, maintenant())
  await $.fs.write(chemin, carte)
  return { nom, chemin, refaite: true, lignes: carte.split('\n').length, tokens: Math.round(carte.length / 3.5) }
}
async function cartesDe($: $, racines: Iterable<string>) {
  for (const p of racines) {
    try { await carteAJour($, p) } catch (err) { $.ui.log(`econome: carte ${p} : ${err}`) }
  }
}
async function demarrer($: $, cwd: string) {
  try {
    E.projets = await trouverProjets($, slash(cwd))
    await cartesDe($, E.projets)
  } catch (err) { $.ui.log(`econome: cartes : ${err}`) }
  await statut($)
}

// ───────── le routeur (A2 : en deux temps) ─────────
// 1) décision attendue : ~20 tokens de sortie (modèle, effort, clear) ; 2) mini-contexte + leçon en fond.
async function appelHaiku($: $, systeme: string, prompt: string, modele: string, maxTokens: number, timeoutMs = 20000) {
  const rep = await $.model.complete({ model: modele, system: [{ text: systeme, cache: true }], prompt, maxTokens, effort: 'low', timeoutMs })
  const s = await stats($)
  if (rep.isAnswered) ajouter(s.routeur, rep.usage)
  await suivreCout($, s)
  await $.store.set(E.mesure, s)
  if (!rep.isAnswered) throw new Error(rep.reason)
  return { j: json<Record<string, unknown>>(rep.text), usage: rep.usage }
}

type Entrees = { contexte: string; conclusion: string; texte: string; tokensCtx: number }
function promptRouteur(x: Entrees, etat: string, maxConclusion: number) {
  const c = x.conclusion
  const moitie = Math.floor(maxConclusion / 2)
  const extrait = c.length > maxConclusion ? c.slice(0, moitie) + '\n[…]\n' + c.slice(-moitie) : c
  return `${etat}

<contexte>
${x.contexte.trim() || '(vide : début de conversation)'}
</contexte>

<derniere_reponse>
${extrait.trim() || '(aucune)'}
</derniere_reponse>

<message>
${x.texte.length > MAX_MESSAGE ? x.texte.slice(0, MAX_MESSAGE) + ' […]' : x.texte}
</message>`
}

async function router($: $, x: Entrees): Promise<{ d?: Decision; info: string; ms: number }> {
  const t0 = Date.now()
  const prompt = promptRouteur(x, `ÉTAT : modèle=${E.decision?.model ?? (await $.session.model())} effort=${E.decision?.effort ?? '?'} tokens_contexte=${x.tokensCtx}`, 1600)
  $.ui.status('éco · le routeur choisit…')
  let r: Awaited<ReturnType<typeof appelHaiku>> | undefined
  try { r = await appelHaiku($, SYSTEME_ROUTEUR, prompt, ROUTEUR, 80); if (typeof r.j.model !== 'string') throw new Error('hors format'); T.routeur.haiku++ }
  catch (err) {
    try { r = await appelHaiku($, SYSTEME_ROUTEUR, prompt, ROUTEUR_SECOURS, 80); T.routeur.secours++ }
    catch (err2) { $.ui.log(`econome: routeur sans réponse exploitable (${err} / ${err2}), décision précédente gardée`) }
  }
  const ms = Date.now() - t0
  if (!r) return { info: '?', ms }
  const j = r.j
  const d: Decision = {
    model: j.model === 'opus' ? 'opus' : 'sonnet',
    effort: EFFORTS.includes(j.effort as Effort) ? (j.effort as Effort) : 'medium',
    clear: j.clear === true,
    compact: false,
    contexte: '',
    raison: String(j.raison ?? '').slice(0, 100),
  }
  const u = r.usage
  return { d, ms, info: `${(u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)}in/${u.output_tokens ?? 0}out ${ms}ms` }
}

// en fond : mini-contexte (carnet du projet, reprise après /clear) + leçon si la dernière réponse a raté
async function suivi($: $, x: Entrees, nouveauSujet: boolean) {
  try {
    const etat = nouveauSujet ? 'Le message ouvre un NOUVEAU sujet (la conversation va être vidée) : le contexte ne garde que ce qui sert à démarrer ce sujet.' : `tokens_contexte=${x.tokensCtx}`
    const r = await appelHaiku($, SYSTEME_SUIVI, promptRouteur(x, etat, 2500), ROUTEUR, 500, 30000)
    const contexte = String(r.j.contexte ?? '').slice(0, 1200)
    let lecon = String(r.j.lecon ?? '').replace(/\s+/g, ' ').trim().slice(0, 220)
    if (contexte) await $.fs.write(fc('contexte'), contexte)
    const nomCarnet = E.projet || (E.projetActif ? nomProjet(E.projetActif) : '')
    if (nomCarnet && contexte) await $.fs.write(f(`carnets/${nomCarnet}.md`), `(${maintenant()}) ${contexte}`)
    if (lecon) {
      const estProjetLecon = /^\[projet\]/i.test(lecon)
      const portee = estProjetLecon && nomCarnet ? nomCarnet : 'global'
      lecon = lecon.replace(/^\[(global|projet)\]\s*/i, '')
      const brouillon = await lire($, f('lecons-brouillon.md'))
      await $.fs.write(f('lecons-brouillon.md'), brouillon + `- [${portee}] (${new Date().toISOString().slice(0, 10)}) ${lecon}\n`)
      await noter($, `LECON ${portee} : ${lecon}`)
      await popup($, { genre: 'lecon', titre: 'Leçon retenue', texte: lecon }, 12000)
    }
  } catch (err) { await noter($, `SUIVI échoué : ${String(err).slice(0, 160)}`) }
}

// A3 : commande qui va surtout attendre : boucle while/until avec sleep, sleep ≥ 15 s, ou boucle for dont N × sleep ≥ 30 s
function attenteLongue(cmd: string) {
  if (!/\b(sleep|Start-Sleep)\b/i.test(cmd)) return false
  if (/\b(while|until)\b/.test(cmd)) return true
  const durees = [...cmd.matchAll(/\b(?:sleep|Start-Sleep(?:\s+-(?:Seconds|s))?)\s+(\d+(?:\.\d+)?)\b(?!\s*m)/gi)].map(m => Number(m[1]))
  const plus = Math.max(0, ...durees)
  if (plus >= 15) return true
  const n = Number(cmd.match(/seq\s+(?:\d+\s+)?(\d+)|\{\d+\.\.(\d+)\}|-lt\s+(\d+)|-le\s+(\d+)/)?.slice(1).find(Boolean) ?? 0)
  return /\bfor\b/.test(cmd) && n * plus >= 30
}

// A2 : messages courts → décision gardée sans appel. Signal d'échec → un cran d'effort en plus.
const ECHEC = /\b(tjr|toujours|encore|marche pas|march(e|é) toujours pas|fonctionne pas|crash|plant|bug|noir|blanc|vide|erreur|rien ne|pas bon|pas (beau|ça|ca)|non\b)|\?\s*$/i
const CREATION = /\b(cr[ée]+r?|fai[st]|refai[st]|ajoute|corrige|r[ée]pare|impl[ée]mente|code|d[ée]veloppe|am[ée]liore|modifie|optimise|refactor|ajout|nouveau|nouvelle)\b/i
function court(t: string) { return t.trim().length <= 40 && !/\n/.test(t.trim()) }

// n°3 + n°4 : règles de cache appliquées à la décision (le routeur propose, le cache dispose)
function reglesCache(d: Decision, tokensCtx: number, pauseMs: number) {
  const notes: string[] = []
  const expire = E.finTour > 0 && pauseMs > CACHE_FROID_MS
  if (expire) { T.compaction.froid++; notes.push(`cache expiré (${Math.round(pauseMs / 60000)} min)`) }
  const avant = E.decision?.model
  if (avant && avant !== d.model) {
    const froid = tokensCtx < BASCULE_LIBRE || expire || d.clear
    if (froid) T.bascules.faites++
    else if (d.model === 'sonnet') { d.model = 'opus'; T.bascules.evitees++; notes.push('reste sur opus (cache chaud)') }
    else if (rang(d.effort) >= rang('high')) T.bascules.faites++ // on monte vers Opus quand ça compte
    else { d.model = 'sonnet'; T.bascules.evitees++; notes.push('reste sur sonnet (écart faible, cache chaud)') }
  }
  if (notes.length) d.raison = (d.raison + ' · ' + notes.join(' · ')).slice(0, 160)
}

async function appliquerDecision($: $, d: Decision, texte: string, tokensCtx: number, info: string) {
  const avant = E.decision?.model
  if (avant && avant !== d.model) await popup($, { genre: 'modele', titre: `${d.model === 'opus' ? 'Opus' : 'Sonnet'} prend le relais`, texte: d.raison })
  E.decision = d
  await noter($, `${d.model}/${d.effort}${d.clear ? ' CLEAR' : ''} ctx=${tokensCtx} routeur=${info} « ${texte.slice(0, 60).replace(/\n/g, ' ')} » → ${d.raison}`)
}

async function clearPuisRenvoyer($: $, texte: string) {
  E.clearAuto = true
  try { await $.command.run({ command: 'clear' }) } catch (err) { $.ui.log(`econome: /clear impossible : ${err}`) }
  E.clearAuto = false
  await $.prompt.submit({ text: texte, asUser: true })
}

// ───────── n°11 : le copilote de contexte ─────────
async function projetDuMessage($: $, texte: string) {
  if (E.projet && E.projets.length === 1) return E.projets[0]
  const ctx = (await lire($, fc('contexte'))).toLowerCase()
  const t = texte.toLowerCase()
  const nomme = E.projets.find(p => { const n = (p.split('/').pop() ?? '').toLowerCase(); return n.length > 2 && (t.includes(n) || t.includes(n.replace(/-/g, ' '))) })
  if (nomme) return nomme
  if (E.projetActif) return E.projetActif
  return E.projets.find(p => { const n = (p.split('/').pop() ?? '').toLowerCase(); return n.length > 2 && ctx.includes(n) }) ?? ''
}

type Copie = { texte: string; proposes: string[]; nom: string; lignes: number; fichiers: string; ms: number }
async function copilote($: $, texte: string, contexteConv: string): Promise<Copie | undefined> {
  const t0 = Date.now()
  const racine = await projetDuMessage($, texte)
  if (!racine) return
  const nom = racine.split('/').pop() ?? racine
  let carte = await lire($, f(`cartes/${nom}.md`))
  if (!carte) { try { await carteAJour($, racine); carte = await lire($, f(`cartes/${nom}.md`)) } catch { return } }
  if (!carte) return
  if (carte.length > COPILOTE_MAX_CARTE) carte = carte.slice(0, COPILOTE_MAX_CARTE) + '\n[…carte tronquée]'
  const contexte = contexteConv.trim()
  const rep = await $.model.complete({
    model: 'haiku', effort: 'low', maxTokens: 400, timeoutMs: 15000,
    system: [{ text: SYSTEME_COPILOTE, cache: true }],
    prompt: [{ text: `<carte>\n${carte}\n</carte>`, cache: true }, { text: `\n<contexte>\n${contexte || '(aucun)'}\n</contexte>\n<message>\n${texte.slice(0, MAX_MESSAGE)}\n</message>` }],
  })
  const s = await stats($)
  if (rep.isAnswered) ajouter(s.routeur, rep.usage)
  await $.store.set(E.mesure, s)
  if (!rep.isAnswered) return
  let ex: { f: string; de: number; a: number }[] = []
  try { ex = (json<{ extraits?: { f: string; de: number; a: number }[] }>(rep.text).extraits ?? []).slice(0, 3) } catch { return }
  const blocs: string[] = []
  const proposes: string[] = []
  let budget = COPILOTE_MAX_LIGNES
  for (const x of ex) {
    if (!x || typeof x.f !== 'string' || budget <= 0) continue
    const abs = `${racine}/${x.f.replace(/^\.?\//, '')}`
    if (!(await $.fs.exists(abs))) continue
    const st = await $.fs.stat(abs)
    if (E.lus.get(cle(abs)) === st.mtimeMs) continue // déjà dans le contexte, inchangé
    const lignes = (await lire($, abs)).split(/\r?\n/)
    const de = Math.max(1, Math.floor(Number(x.de) || 1))
    const a = Math.min(lignes.length, Math.floor(Number(x.a) || de + 80), de + budget - 1)
    if (a < de) continue
    budget -= a - de + 1
    proposes.push(cle(abs))
    blocs.push(`### ${abs} (lignes ${de}-${a} sur ${lignes.length})\n` + lignes.slice(de - 1, a).map((l, i) => `${de + i}\t${l}`).join('\n'))
  }
  if (!blocs.length) return
  return {
    proposes, nom, lignes: COPILOTE_MAX_LIGNES - budget, fichiers: ex.map(x => x.f).join(', '), ms: Date.now() - t0,
    texte: `Copilote econome — extraits de ${nom} probablement utiles pour ce message (lus pour toi, numéros de ligne réels ; vérifie et lis ailleurs si besoin) :\n\n${blocs.join('\n\n')}`,
  }
}
async function utiliserCopilote($: $, c: Copie) {
  E.copilote = c.proposes
  E.copiloteTouche = false
  T.copilote.essais++
  await noter($, `COPILOTE ${c.nom} : ${c.proposes.length} extrait(s), ${c.lignes} lignes, ${c.ms} ms`)
  await popup($, { genre: 'copilote', titre: 'Copilote', texte: `${c.proposes.length} extrait(s) de ${c.nom} joints : ${c.fichiers}`.slice(0, 160) }, 7000)
  return c.texte
}

// ───────── leçons (auto-amélioration) ─────────
function leconsPour(carnet: string, projet: string, avecGlobal = true) {
  return carnet.split(/\r?\n/) // un fichier passé en CRLF faisait échouer toutes les lignes (le . de JS ne prend pas \r)
    .map(l => l.match(/^- \[([^\]]+)\] \(×?\d*,?\s*[\d-]*\)\s*(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m && ((avecGlobal && m[1] === 'global') || (!!projet && (m[1] ?? '').toLowerCase() === projet.toLowerCase())))
    .map(m => `- ${(m[2] ?? '').trim()}${m[1] === 'global' ? '' : ` (projet ${m[1]})`}`)
    .join('\n')
}

async function consolider($: $) {
  if (E.consolidation) return
  const brouillon = await lire($, f('lecons-brouillon.md'))
  if (!brouillon.trim()) return
  E.consolidation = true
  const verrou = f('lecons.verrou')
  const moi = `${E.conv}-${Date.now()}`
  try {
    const pris = (await lire($, verrou)).trim()
    const age = Date.now() - Number(pris.split('-').pop() || 0)
    if (pris && age < 180000) { E.consolidation = false; return }
    await $.fs.write(verrou, moi)
    await $.clock.sleep(300)
    if ((await lire($, verrou)).trim() !== moi) { E.consolidation = false; return }
  } catch { /* verrou illisible : on continue */ }
  try {
    const actuel = await lire($, f('lecons.md'))
    const rep = await $.model.complete({
      model: SONNET, effort: 'medium', maxTokens: 3000, timeoutMs: 90000,
      system: [{ text: SYSTEME_CONSOLIDER, cache: true }],
      prompt: `AUJOURD'HUI : ${new Date().toISOString().slice(0, 10)}\n\n<carnet_actuel>\n${actuel.trim() || '(vide)'}\n</carnet_actuel>\n\n<nouvelles_lecons>\n${brouillon.trim()}\n</nouvelles_lecons>`,
    })
    const s = await stats($)
    if (rep.isAnswered) ajouter(s.routeur, rep.usage)
    await $.store.set(E.mesure, s)
    if (!rep.isAnswered) throw new Error(rep.reason)
    const lignes = rep.text.split('\n').map(l => l.trim()).filter(l => /^- \[[^\]]+\] \(×\d+, \d{4}-\d{2}-\d{2}\) .+/.test(l))
    if (!lignes.length && !/^\s*VIDE\s*$/.test(rep.text)) throw new Error('réponse hors format')
    await $.fs.write(f('lecons.md'), lignes.join('\n') + (lignes.length ? '\n' : ''))
    const apres = await lire($, f('lecons-brouillon.md'))
    await $.fs.write(f('lecons-brouillon.md'), apres.startsWith(brouillon) ? apres.slice(brouillon.length) : apres)
    await noter($, `LEÇONS consolidées : ${brouillon.trim().split('\n').length} nouvelle(s) → carnet de ${lignes.length}`)
    await popup($, { genre: 'lecons', titre: 'Leçons consolidées', texte: `${brouillon.trim().split('\n').length} nouvelle(s) intégrée(s) · ${lignes.length} leçon(s) actives à la prochaine session` })
  } catch (err) {
    $.ui.log(`econome: consolidation des leçons reportée (${err})`)
  } finally {
    E.consolidation = false
    try { if ((await lire($, verrou)).trim() === moi) await $.fs.write(verrou, '') } catch { /* rien */ }
  }
}

// ───────── n°15 : atelier automatique (recettes) ─────────
async function recettes($: $) {
  const derniere = ((await $.store.get('recettesDate')) as number | undefined) ?? 0
  if (Date.now() - derniere < RECETTES_TOUS_LES) return
  await $.store.set('recettesDate', Date.now())
  try {
    const r = await lancerNode($, [`${E.scripts}/recettes.mjs`, `${E.home}/.claude/projects`, '10'], 120000)
    const digest = String(r.digest ?? '')
    if (!r.ok || digest.length < 500) return
    const actuelles = await lire($, f('outils/RECETTES.md'))
    const rep = await $.model.complete({
      model: SONNET, effort: 'medium', maxTokens: 4000, timeoutMs: 120000,
      system: [{ text: SYSTEME_RECETTES, cache: true }],
      prompt: `<recettes_actuelles>\n${actuelles.trim() || '(aucune)'}\n</recettes_actuelles>\nGarde les recettes actuelles encore valables (au plus 10 en tout), corrige-les si les commandes ont changé.\n\n<commandes>\n${digest}\n</commandes>`,
    })
    const s = await stats($)
    if (rep.isAnswered) ajouter(s.routeur, rep.usage)
    await $.store.set(E.mesure, s)
    if (!rep.isAnswered || /^\s*VIDE\s*$/.test(rep.text) || !rep.text.includes('### ')) return
    const texte = rep.text.slice(rep.text.indexOf('### '))
    await $.fs.write(f('outils/RECETTES.md'), `# Recettes apprises automatiquement (econome, ${maintenant()})\n\n${texte.trim()}\n`)
    await noter($, `RECETTES : ${(texte.match(/^### /gm) ?? []).length} recette(s) écrites depuis ${r.sessions} sessions`)
  } catch (err) { $.ui.log(`econome: recettes : ${err}`) }
}
function indexRecettes(md: string) {
  const out: string[] = []
  const re = /^### (.+)\n(?:Quand ?: ?(.+))?/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(md))) out.push(`- recette ${(m[1] ?? '').trim()} — ${(m[2] ?? '').trim()} — voir RECETTES.md`)
  return out.join('\n')
}

// ───────── compaction ─────────
async function cheminTranscript($: $) {
  try {
    const id = await $.session.id()
    const racine = `${E.home}/.claude/projects`
    for (const d of await $.fs.list(racine)) {
      if (d.kind === 'dir' && (await $.fs.exists(`${racine}/${d.name}/${id}.jsonl`))) return `${racine}/${d.name}/${id}.jsonl`
    }
  } catch { /* chemin inconnu */ }
  return ''
}

async function compterCompaction($: $, trigger: string, avant?: number, apres?: number) {
  const s = await stats($)
  s.compactions = (s.compactions ?? 0) + 1
  await $.store.set(E.mesure, s)
  T.compaction.ok++
  if (avant && apres) T.compaction.gagne += avant - apres
  await noter($, `COMPACT ${trigger} ${avant ? k(avant) : '?'}→${apres ? k(apres) : '?'}`)
  await popup($, {
    genre: 'compact', titre: 'Contexte résumé en pyramide',
    texte: avant && apres ? `${k(avant)} → ${k(apres)} tokens · −${Math.round(100 * (1 - apres / avant))} % à relire à chaque appel` : 'les vieux échanges condensés, le récent gardé précis',
    avant, apres,
  }, 12000)
}

// n°1 + n°2 : en VS Code (session SDK), $.session.compact est refusé. /compact passe par la file des commandes,
// exécutée dès que la session est au repos : pas de boucle de réessai, jamais plus de COMPACT_ATTENTE d'attente.
const COMPACT_ATTENTE = 180000
async function compacter($: $, tokens: number, origine: string) {
  if (E.compactEnCours) return false
  E.compactEnCours = true
  try {
    $.ui.status(`éco · contexte ${k(tokens)} → compaction en pyramide…`)
    const instructions = pyramide(await cheminTranscript($))
    E.compteParHook = false
    const fini = await Promise.race([
      $.command.run({ command: 'compact', args: instructions }).then(() => true),
      $.clock.sleep(COMPACT_ATTENTE).then(() => false),
    ])
    if (!fini) { T.compaction.echecs++; await noter($, `COMPACTION trop longue (${origine}) : message renvoyé sans attendre`); return false }
    E.palierEnAttente = false
    E.compactVoulue = false
    if (!E.compteParHook) await noter($, `COMPACT ${origine} (via /compact)`)
    E.sommaireAJoindre = true
    return true
  } catch (err) {
    T.compaction.echecs++
    E.palierEnAttente = true
    await noter($, `COMPACTION ÉCHOUÉE (${origine}) : ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
    return false
  } finally {
    E.compactEnCours = false
    await statut($)
  }
}

async function finDeTour($: $, principal: boolean, reponse: string, usage: Usage | undefined, modele: string | undefined) {
  const s = await stats($)
  if (usage && modele) ajouter(s.parModele[modele] ??= vide(), usage)
  if (principal) {
    E.finTour = Date.now()
    await suivreCout($, s)
    if (E.actif && E.base && reponse) await $.fs.write(fc('conclusion'), reponse)
    if (E.cartesSales.size) { const r = [...E.cartesSales]; E.cartesSales.clear(); await cartesDe($, r) }
    // n°11 : le copilote a-t-il visé juste ?
    if (E.copilote.length) { if (E.copiloteTouche) T.copilote.touches++; E.copilote = [] }
    E.coachTour = { petits: 0, images: 0, navig: 0, dit: new Set() }
    await sauverThermo($)
    await statut($)
  }
  await $.store.set(E.mesure, s)
  if (principal && E.actif) {
    const dem = E.dernierMessage
    $.clock.after(0, () => { void archiver($, dem, reponse).catch(err => noter($, `ARCHIVE échouée : ${err}`)) })
    await memoriser($)
    // A1 : la compaction se fait APRÈS la réponse, pendant que l'utilisateur lit (plus jamais avant de répondre)
    const tokens = (await $.session.usage()).context.tokens ?? 0
    const tour = E.tourId
    const demande = dem
    E.dernierMessage = ''
    if (E.testCompact) { E.testCompact = false; $.clock.after(400, () => { void compacter($, tokens, 'test') }) }
    else if (tokens > COMPACT_ETAPE) $.clock.after(400, () => { void compacter($, tokens, tokens > PALIER_SECU ? 'palier' : 'fin-de-tour') })
    else if (tokens > COMPACT_MIN && reponse && demande) {
      $.clock.after(0, async () => {
        if (await etapeFinie($, demande, reponse) && E.tourId === tour && !E.tourEnCours) await compacter($, tokens, 'etape')
      })
    }
    // n°4 : absence longue → compaction juste avant que le cache n'expire (relue au tarif cache, pas plein tarif)
    if (tokens > FROID_COMPACT) {
      $.clock.after(FROID_AVANT_MS, async () => {
        if (E.tourId !== tour || E.tourEnCours || E.compactEnCours) return
        const t = (await $.session.usage()).context.tokens ?? 0
        if (t > FROID_COMPACT) await compacter($, t, 'absence')
      })
    }
  }
}

async function etapeFinie($: $, demande: string, reponse: string) {
  try {
    const r = await appelHaiku($, SYSTEME_ETAPE, `<demande>\n${demande.slice(0, 1500)}\n</demande>\n<fin_de_reponse>\n${reponse.slice(-2500)}\n</fin_de_reponse>`, ROUTEUR, 20, 15000)
    return r.j.fini === true
  } catch { return false }
}

// ───────── mémoire de conversation : archive mot pour mot + sommaire, rien n'est perdu à la compaction ─────────
const SYSTEME_TITRE = `On te donne un échange entre un utilisateur et son assistant de code. Écris UNE ligne de sommaire, 110 caractères max, style télégraphique : ce qui a été demandé et fait/décidé (noms de fichiers, valeurs clés). Rien d'autre.`
const fm = (quoi: 'archive' | 'sommaire') => `${E.base}/memoire/${E.conv}-${quoi}.md`
async function archiver($: $, demande: string, reponse: string) {
  if (!demande && !reponse) return
  const n = ++E.echange
  const heure = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const fichiers = [...E.tourFichiers]
  const commandes = E.tourCommandes.slice(0, 12)
  E.tourFichiers = new Set(); E.tourCommandes = []
  const bloc = `\n## #${n} · ${new Date().toISOString().slice(0, 10)} ${heure}\n### Utilisateur\n${demande.trim() || '(suite automatique)'}\n`
    + (fichiers.length ? `### Fichiers modifiés\n${fichiers.map(x => `- ${x}`).join('\n')}\n` : '')
    + (commandes.length ? `### Commandes\n${commandes.map(x => `- \`${x}\``).join('\n')}\n` : '')
    + `### Réponse\n${reponse.trim() || '(pas de réponse texte)'}\n`
  await $.fs.write(fm('archive'), (await lire($, fm('archive'))) + bloc)
  let titre = demande.replace(/\s+/g, ' ').trim().slice(0, 90)
  try {
    const r = await $.model.complete({ model: 'haiku', effort: 'low', maxTokens: 120, timeoutMs: 20000, system: SYSTEME_TITRE,
      prompt: `<demande>\n${demande.slice(0, 2000)}\n</demande>\n<fichiers>${fichiers.join(', ')}</fichiers>\n<reponse>\n${reponse.slice(0, 1500)}${reponse.length > 3000 ? '\n[…]\n' + reponse.slice(-1500) : reponse.slice(1500, 3000)}\n</reponse>` })
    if (r.isAnswered && r.text.trim()) titre = (r.text.trim().split('\n')[0] ?? titre).slice(0, 140)
  } catch { /* titre brut */ }
  const nomsF = fichiers.map(x => x.split('/').pop()).slice(0, 4).join(', ')
  await $.fs.write(fm('sommaire'), (await lire($, fm('sommaire'))) + `#${n} (${heure}) ${titre}${nomsF ? ` [${nomsF}]` : ''}\n`)
}
async function sommaireCourt($: $) {
  const l = (await lire($, fm('sommaire'))).trim().split('\n').filter(Boolean)
  if (!l.length) return ''
  return (l.length > 80 ? [`(… ${l.length - 80} échanges plus anciens : mcp__econome__rappel)`, ...l.slice(-80)] : l).join('\n')
}
async function rappel($: $, e: Record<string, unknown>) {
  const archive = await lire($, fm('archive'))
  if (!archive.trim()) return texteOutil('Archive vide pour cette conversation (rien n\'a encore été archivé).')
  const nums = (Array.isArray(e.numeros) ? e.numeros : []).map(Number).filter(x => x > 0)
  const blocs = archive.split(/\n(?=## #\d+ · )/)
  if (nums.length) {
    const t = blocs.filter(b => nums.includes(Number(/^## #(\d+)/.exec(b.trim())?.[1]))).join('\n').slice(0, 40000)
    return texteOutil(t || `Aucun échange ${nums.join(', ')} dans l'archive (dernier : #${E.echange}).`)
  }
  const question = String(e.question ?? '')
  if (!question) return { deny: 'Donne question (ce que tu cherches) ou numeros (échanges #n à relire).' }
  const corpus = archive.length > 450000 ? '[…début de l\'archive coupé]\n' + archive.slice(-450000) : archive
  const rep = await $.model.complete({
    model: 'haiku', effort: 'low', maxTokens: 3000, timeoutMs: 60000,
    system: 'On te donne l\'archive mot pour mot d\'une conversation entre un utilisateur et son assistant de code, découpée en échanges #n. L\'assistant a perdu ces détails après un résumé. Renvoie les passages qui répondent à sa question, RECOPIÉS EXACTEMENT (code, commandes, valeurs, chemins, phrases de l\'utilisateur), chacun précédé de son numéro #n. Pas de reformulation. Si rien ne correspond, dis-le en une ligne.',
    prompt: `${corpus}\n\nQUESTION : ${question}`,
  })
  if (!rep.isAnswered) return { deny: `rappel impossible (${rep.reason})` }
  T.memoire = (T.memoire ?? 0) + 1
  void noter($, `RAPPEL « ${question.slice(0, 60)} »`)
  return texteOutil(rep.text)
}

// ───────── n°12 / n°17 : outils econome (loupe, souvenirs) ─────────
const texteOutil = (t: string) => ({ result: [{ type: 'text' as const, text: t }] })
// travail long hors du hook : un claude -p annexe, lancé par $.process.run (un appel $ en cours ne compte pas
// dans le temps imparti au hook, contrairement à une attente de sous-agent). ECONOME_OFF=1 : pas de routeur là-bas.
// D4 : annexe légère, comme le moteur de Hey Claude : aucun plugin, aucun serveur MCP, pas de transcript
let reglagesAnnexe = ''
async function claudeAnnexe($: $, prompt: string, outils: string, ms = 300000) {
  const exe = await trouverClaude($)
  if (!reglagesAnnexe) {
    const plugins: Record<string, boolean> = {}
    try { for (const c of Object.keys((JSON.parse(await lire($, `${E.home}/.claude/settings.json`)) as { enabledPlugins?: Record<string, boolean> }).enabledPlugins ?? {})) plugins[c] = false } catch { /* réglages illisibles */ }
    plugins['econome@mes-plugins'] = false
    reglagesAnnexe = JSON.stringify({ enabledPlugins: plugins })
  }
  const t0 = Date.now()
  const r = await $.process.run([exe, '-p', prompt, '--model', 'sonnet', '--allowedTools', outils, '--settings', reglagesAnnexe,
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--disable-slash-commands'], { timeoutMs: ms, env: { ECONOME_OFF: '1' }, cwd: E.base })
  void noter($, `ANNEXE ${outils} ${Date.now() - t0} ms code ${r.exitCode}`)
  const t = r.stdout.split(/\r?\n/).filter(l => !/^Warning: this sign-in/.test(l)).join('\n').trim()
  if (r.exitCode !== 0 && !t) throw new Error(`claude annexe : code ${r.exitCode} ${r.stderr.slice(0, 300)}`)
  return t || '(réponse vide)'
}
let claudeExe = ''
async function trouverClaude($: $) {
  if (claudeExe) return claudeExe
  // le claude de l'extension VS Code (le plus récent) ; celui du PATH est une vieille version
  const ext = `${E.home}/.vscode/extensions`
  try {
    const dossiers = (await $.fs.list(ext)).filter(d => d.kind === 'dir' && /^anthropic\.claude-code-/.test(d.name)).sort((x, y) => y.mtimeMs - x.mtimeMs)
    for (const d of dossiers) {
      const p = `${ext}/${d.name}/resources/native-binary/claude.exe`
      if (await $.fs.exists(p)) return (claudeExe = p)
    }
  } catch { /* pas d'extension */ }
  return (claudeExe = 'claude')
}
async function lireEtRepondre($: $, e: Record<string, unknown>) {
  const liste = (Array.isArray(e.fichiers) ? e.fichiers : [e.fichier ?? e.fichiers]).filter((x): x is string => typeof x === 'string')
  const question = String(e.question ?? '')
  if (!liste.length || !question) return { deny: 'Donne fichiers (liste de chemins absolus) et question.' }
  let corpus = ''
  for (const p of liste.slice(0, 12)) {
    const t = await lire($, p)
    if (!t) { corpus += `\n### ${p}\n(introuvable)\n`; continue }
    corpus += `\n### ${p}\n` + t.split(/\r?\n/).map((l, i) => `${i + 1}\t${l}`).join('\n') + '\n'
    if (corpus.length > 500000) { corpus = corpus.slice(0, 500000) + '\n[…tronqué]'; break }
  }
  const rep = await $.model.complete({
    model: SONNET, effort: 'medium', maxTokens: 3000, timeoutMs: 180000,
    system: 'Tu réponds pour un assistant de code qui N\'A PAS ces fichiers dans son contexte. Réponds précisément à la question : chemins et numéros de ligne exacts, noms exacts, extraits de code courts seulement quand ils sont indispensables. Si la réponse n\'est pas dans les fichiers, dis-le.',
    prompt: `${corpus}\n\nQUESTION : ${question}`,
  })
  const s = await stats($)
  if (rep.isAnswered) ajouter(s.routeur, rep.usage)
  await $.store.set(E.mesure, s)
  if (!rep.isAnswered) return { deny: `lecture déportée impossible (${rep.reason})` }
  T.loupe.appels++
  T.loupe.gagne += Math.max(0, corpus.length - rep.text.length) / 3.5
  return texteOutil(rep.text)
}
async function regarder($: $, e: Record<string, unknown>) {
  const images = (Array.isArray(e.images) ? e.images : [e.image ?? e.images]).filter((x): x is string => typeof x === 'string')
  const question = String(e.question ?? '')
  if (!images.length || !question) return { deny: 'Donne images (chemins absolus) et question.' }
  T.loupe.appels++
  T.loupe.gagne += images.length * 800
  const t = await claudeAnnexe($, `Lis ces images avec l'outil Read : ${images.join(', ')}\nPuis réponds à cette question, précisément et en 200 mots au plus (positions, textes lus, défauts visibles, couleurs) : ${question}\nN'effectue aucune autre action.`, 'Read', 180000)
  return texteOutil(t)
}
async function rechercher($: $, e: Record<string, unknown>) {
  const question = String(e.question ?? '')
  if (!question) return { deny: 'Donne la question.' }
  T.loupe.appels++
  const t = await claudeAnnexe($, `Recherche sur le web (WebSearch, et WebFetch sur les pages qui comptent ; forums, GitHub, Reddit compris si utile) puis réponds à : ${question}\nRéponse : 250 mots au plus, faits vérifiés, dates, et les URLs sources. Si c'est incertain, dis-le. Aucune autre action.`, 'WebSearch,WebFetch')
  return texteOutil(t)
}
async function souvenir($: $, e: Record<string, unknown>) {
  const question = String(e.question ?? '')
  if (!question) return { deny: 'Donne la question.' }
  T.souvenirs.appels++
  try { await lancerNode($, [`${E.scripts}/souvenirs.mjs`, 'index', `${E.home}/.claude/projects`, f('souvenirs')], 120000) } catch { /* index d'hier */ }
  const r = await lancerNode($, [`${E.scripts}/souvenirs.mjs`, 'chercher', f('souvenirs'), f('carnets'), question], 60000)
  const ex = (r.extraits as { source: string; texte: string }[] | undefined) ?? []
  if (!ex.length) return texteOutil('Aucun souvenir trouvé pour cette question (mots-clés absents de l\'historique).')
  const rep = await $.model.complete({
    model: 'haiku', effort: 'low', maxTokens: 900, timeoutMs: 30000,
    system: 'On te donne des extraits d\'anciennes conversations entre un utilisateur (U) et son assistant de code (A). Réponds à la question à partir d\'eux seulement : faits, chemins, commandes, décisions, avec la date. Si les extraits ne répondent pas, dis-le en une phrase.',
    prompt: ex.map(x => `--- ${x.source}\n${x.texte}`).join('\n\n') + `\n\nQUESTION : ${question}`,
  })
  if (!rep.isAnswered) return texteOutil(ex.slice(0, 3).map(x => `--- ${x.source}\n${x.texte}`).join('\n\n'))
  T.souvenirs.trouves++
  return texteOutil(rep.text)
}

async function commandeEco($: $, args: string) {
  const [cmd, ...reste] = args.trim().split(/\s+/)
  if (cmd === 'on' || cmd === 'off') {
    E.actif = cmd === 'on'
    await $.store.set('actif', E.actif)
    await statut($)
    return `econome ${E.actif ? 'activé' : 'désactivé'} (les règles d'économie suivent au prochain /clear).`
  }
  if (cmd === 'reset') {
    const ancienne = await stats($)
    await suivreCout($, ancienne)
    const archive = ((await $.store.get('archive')) as string[] | undefined) ?? []
    archive.push(resume(ancienne, E.actif))
    await $.store.set('archive', archive.slice(-6))
    await $.store.set(E.mesure, statsVides())
    T = thermoVide(); await sauverThermo($)
    return `econome : mesure archivée, compteurs et thermostat à zéro.\n${archive[archive.length - 1]}`
  }
  if (cmd === 'carte') {
    const cwd = slash(await $.session.cwd())
    if (!reste.length && !E.projets.length) E.projets = await trouverProjets($, cwd)
    const cibles = reste.length ? [slash(reste.join(' '))].map(p => (/^[a-z]:|^\//i.test(p) ? p : cwd + '/' + p)) : E.projets
    const lignes: string[] = []
    for (const p of cibles) {
      try {
        const c = await carteAJour($, p, true)
        if (c) { lignes.push(`${c.nom} : ${c.lignes} lignes, ~${k(c.tokens)} tokens → ${c.chemin}`); if (!E.projets.includes(p)) E.projets.push(p) }
        else lignes.push(`${p} : aucun fichier de code`)
      } catch (err) { lignes.push(`${p} : erreur ${err}`) }
    }
    return lignes.join('\n') || 'Aucun projet trouvé.'
  }
  const s = await stats($)
  await suivreCout($, s)
  await $.store.set(E.mesure, s)
  const u = await $.session.usage()
  const quotas = u.rateLimits.map(r => `${r.kind === 'five_hour' ? '5 h' : r.kind === 'seven_day' ? '7 j' : r.kind} ${r.percentUsed}%`).join(' · ')
  const ligne = (n: string, c: Compteur) => `  ${n.padEnd(22)} ${String(c.tours).padStart(3)} tours · entrée ${k(c.entree)} · cache écrit ${k(c.cacheEcrit)} · cache lu ${k(c.cacheLu)} · sortie ${k(c.sortie)}`
  const d = E.decision
  const pc = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)} %` : '—')
  return [
    `econome : ${E.actif ? 'ACTIF' : 'désactivé'} · décision : ${d ? `${d.model}/${d.effort} (${d.raison})` : 'aucune'}`,
    `Quota : ${quotas || 'inconnu'} · contexte actuel ${k(u.context.tokens ?? 0)} tokens`,
    `Depuis ${s.depuis} : coût estimé $${s.usd.toFixed(3)} · ${s.clears} /clear auto · ${s.compactions ?? 0} compactions en pyramide`,
    `Projet : ${E.projet || (E.projetActif ? nomProjet(E.projetActif) + ' (déduit)' : '(dossier perso)')} · atelier : ${E.outils ? E.outils.split('\n').filter(l => l.startsWith('- ')).length + ' scripts/recettes' : 'vide'} · leçons appliquées : ${E.lecons ? E.lecons.split('\n').length : 0}`,
    ligne(`routeur (${ROUTEUR})`, s.routeur),
    ...Object.entries(s.parModele).map(([m, c]) => ligne(m, c)),
    `Thermostat depuis ${T.depuis} :`,
    `  compaction      ${k(T.compaction.ok)} ok · ${k(T.compaction.echecs)} échecs · −${k(T.compaction.gagne)} tokens · ${k(T.compaction.froid)} au retour de pause`,
    `  bascules        ${k(T.bascules.evitees)} évitées · ${k(T.bascules.faites)} faites à cache froid`,
    `  routeur         ${k(T.routeur.rapide)} sans appel · ${k(T.routeur.haiku)} haiku · ${k(T.routeur.secours)} secours sonnet`,
    `  copilote        ${copiloteAllume() ? 'allumé' : 'en veille'} · ${k(T.copilote.essais)} essais · visé juste ${pc(T.copilote.touches, T.copilote.essais)}`,
    `  lecture poussée ${lectureAllumee() ? 'allumée' : 'en veille'} · ${k(T.lecture.limitees)} lectures limitées · redemandées ${pc(T.lecture.redemandees, T.lecture.limitees)}`,
    `  sorties         −${k(T.nettoyage.gagne / 3.5)} tokens de bruit · vestiaire ${k(T.vestiaire.plies)} plis (seuil ${k(T.vestiaire.seuil)} car.) · rouverts ${pc(T.vestiaire.rouverts, T.vestiaire.plies)} · −${k(T.vestiaire.gagne / 3.5)} tokens`,
    `  effort/étape    ${k(T.effort.montees)} montées après erreur · ${k(T.effort.baisses)} baisses après étape triviale`,
    `  loupe           ${k(T.loupe.appels)} appels · ~${k(T.loupe.gagne)} tokens gardés hors contexte · souvenirs ${k(T.souvenirs.appels)} (${k(T.souvenirs.trouves)} trouvés) · coach ${k(T.coach.notes)} remarques`,
    `Cartes : ${E.projets.map(p => p.split('/').pop()).join(', ') || 'aucune'} (${E.base}/cartes)`,
    ...(((await $.store.get('archive')) as string[] | undefined) ?? []).map(a => `Mesure archivée : ${a}`),
  ].join('\n')
}

// n°16 : le coach — une remarque, une fois par tour et par sujet
function coach(cle_: string, texte: string): string[] {
  if (E.coachTour.dit.has(cle_)) return []
  E.coachTour.dit.add(cle_)
  T.coach.notes++
  return [`econome (coach) : ${texte}`]
}

// l'atelier de scripts (attendre, relancer, parcours…) voyage avec le plugin : copié s'il manque (autre PC)
async function installerAtelier($: $) {
  const source = `${slash($.plugin.root)}/atelier`
  const cible = `${E.base}/outils`
  if (!(await $.fs.exists(source))) return
  let nouveaux = 0
  for (const x of await $.fs.list(source)) {
    if (x.kind !== 'file') continue
    const de = `${source}/${x.name}`, vers = `${cible}/${x.name}`
    const texte = (await lire($, de)).replace(/\{\{HOME\}\}/g, E.home)
    if (x.name === 'INDEX.md') {
      // index existant : on n'ajoute que les lignes des scripts qu'il ne cite pas
      const actuel = await lire($, vers)
      const manquent = texte.split('\n').filter(l => { const m = /^- ([\w.-]+)/.exec(l); return m && !actuel.includes(`- ${m[1]} `) })
      if (manquent.length) { await $.fs.write(vers, (actuel.trimEnd() ? actuel.trimEnd() + '\n' : '') + manquent.join('\n') + '\n'); nouveaux += manquent.length }
    } else if (!(await $.fs.exists(vers))) { await $.fs.write(vers, texte); nouveaux++ }
  }
  if (!nouveaux) return
  await noter($, `ATELIER : ${nouveaux} élément(s) installé(s)`)
  if (!(await $.fs.exists(`${cible}/node_modules/playwright-core`))) {
    try { await $.process.run(['cmd', '/c', 'npm', 'install', '--no-audit', '--no-fund', '--silent'], { cwd: cible, timeoutMs: 300000 }) } catch { /* npm absent */ }
  }
}

// préparation de session : prompt.compose l'attend (le moteur compose les instructions pendant session.start)
async function preparer($: $, cwdDepart: string) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? cwdDepart
  E.home = slash(home)
  E.base = E.home + '/.claude/econome'
  E.scripts = slash($.plugin.root) + '/scripts'
  E.actif = ((await $.store.get('actif')) as boolean | undefined) ?? false
  E.off = (await $.env.get('ECONOME_OFF')) === '1'
  if (E.off) { E.actif = false; return } // claude annexe lancé par la loupe : rien à préparer
  E.palierEnAttente = false
  E.reprise = false
  E.finTour = 0
  E.testCompact = (await $.env.get('ECONOME_TEST_COMPACT')) === '1'
  // ECONOME_TEST=1 : délais raccourcis pour tester de bout en bout (pause « 1 h » = 20 s…), thermostat à part, remis à zéro
  E.test = (await $.env.get('ECONOME_TEST')) === '1'
  if (E.test) { CACHE_FROID_MS = 20000; FROID_AVANT_MS = 15000; FROID_COMPACT = 5000; BASCULE_LIBRE = 2000; COMPACT_MIN = 5000; COMPACT_ETAPE = 40000 }
  E.lus.clear(); E.demandesEntieres.clear(); E.projetsVus.clear(); E.projetActif = ''; E.filtresNotes.clear()
  T = E.test ? thermoVide() : { ...thermoVide(), ...(((await $.store.get('thermostat')) as Thermo | undefined) ?? {}) }
  Tbase = cloner(T)
  const cwd = slash(cwdDepart)
  E.projet = cwd.toLowerCase() === E.home.toLowerCase() ? '' : nomProjet(cwd)
  E.carnet = E.projet ? (await lire($, f(`carnets/${E.projet}.md`))).trim() : ''
  const index = (await lire($, f('outils/INDEX.md'))).trim()
  const rec = indexRecettes(await lire($, f('outils/RECETTES.md')))
  const tout = [index, rec].filter(Boolean).join('\n')
  E.outils = tout.length > MAX_INDEX ? tout.slice(0, MAX_INDEX) + '\n[…index tronqué : lire INDEX.md]' : tout
  E.decision = undefined
  E.sid = ''
  try { E.sid = await $.session.id() } catch { /* pas d'id */ }
  // D9 : après /reload-plugins (même session), on reprend la conversation où elle en était
  const memo = E.sid ? (((await $.store.get('sessions')) as Record<string, Memo> | undefined) ?? {})[E.sid] : undefined
  if (memo) {
    E.conv = memo.conv; E.decision = memo.decision; E.finTour = memo.finTour; E.projetActif = memo.projetActif; E.echange = memo.echange ?? 0
    E.carnet = '' // déjà donné à cette conversation
  } else {
    E.echange = 0
    E.conv = new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 8)
    if (E.carnet) await $.fs.write(fc('contexte'), E.carnet)
  }
  E.leconsBrutes = await lire($, f('lecons.md'))
  E.lecons = leconsPour(E.leconsBrutes, E.projet)
  if (E.projet) E.projetsVus.add(E.projet.toLowerCase())
  E.mesure = 'stats:' + E.conv
  E.dernierCout = (await $.session.usage()).cost?.usd ?? 0
}

// ───────── les hooks ─────────
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    E.pret = preparer($, e.cwd)
    const r = await next(e)
    await E.pret
    if (E.off) return r // D4 : annexe → ni outils, ni cartes, ni thermostat
    await $.command.register({ name: 'eco', description: 'econome : stats | on | off | reset | carte [dossier]' })
    // n°12 / n°17 : les outils d'econome
    await $.tool.register({
      name: 'lire_et_repondre', isDeferred: false,
      description: 'Pose une question sur un ou plusieurs gros fichiers SANS les charger dans ta conversation : un modèle annexe les lit en entier et ne te renvoie que la réponse (chemins, numéros de ligne). Pour comprendre, localiser, résumer. Pour modifier, lis ensuite la plage exacte avec Read.',
      inputSchema: { type: 'object', properties: { fichiers: { type: 'array', items: { type: 'string' }, description: 'chemins absolus' }, question: { type: 'string' } }, required: ['fichiers', 'question'] },
    })
    await $.tool.register({
      name: 'regarder', isDeferred: false,
      description: 'Pose une question sur une ou plusieurs images (captures, rendus) SANS les charger dans ta conversation : un modèle annexe les regarde et répond en texte. Lis l\'image toi-même seulement pour juger finement l\'esthétique.',
      inputSchema: { type: 'object', properties: { images: { type: 'array', items: { type: 'string' }, description: 'chemins absolus' }, question: { type: 'string' } }, required: ['images', 'question'] },
    })
    await $.tool.register({
      name: 'rechercher', isDeferred: false,
      description: 'Recherche web faite à côté (plusieurs recherches et pages lues) ; ne renvoie qu\'une réponse courte et sourcée. À préférer à WebSearch/WebFetch dès qu\'il faut plus d\'une recherche.',
      inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
    })
    await $.tool.register({
      name: 'rappel', isDeferred: false,
      description: 'Retrouve un détail EXACT de CETTE conversation perdu dans un résumé (code, commande, valeur, chemin, décision, ce que l\'utilisateur a dit) : chaque échange est archivé mot pour mot et numéroté #n (voir le sommaire). Donne question, ou numeros pour relire des échanges entiers.',
      inputSchema: { type: 'object', properties: { question: { type: 'string' }, numeros: { type: 'array', items: { type: 'number' }, description: 'numéros d\'échanges #n à relire en entier' } } },
    })
    await $.tool.register({
      name: 'souvenir', isDeferred: false,
      description: 'Cherche dans les anciennes conversations avec cet utilisateur et les carnets de projet : comment une chose a été faite, déployée, réglée, quel bug a été corrigé, ce qui a été décidé. Avant de redécouvrir quelque chose de déjà fait.',
      inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'question avec les mots-clés précis (nom du projet, de l\'outil, du fichier)' } }, required: ['question'] },
    })
    // node pour les scripts de fond
    try { const w = await $.process.run(['where', 'node'], { timeoutMs: 5000 }); const p = w.stdout.split(/\r?\n/)[0]?.trim(); if (p) E.node = p } catch { /* node du PATH */ }
    $.clock.after(100, () => { void demarrer($, e.cwd) })
    $.clock.after(1500, () => { void installerAtelier($).catch(err => $.ui.log(`econome: atelier : ${err}`)) })
    if (E.actif) {
      $.clock.after(3000, () => { void consolider($) })
      $.clock.after(20000, () => { void lancerNode($, [`${E.scripts}/souvenirs.mjs`, 'index', `${E.home}/.claude/projects`, f('souvenirs')], 180000).catch(() => {}) })
      $.clock.after(60000, () => { void recettes($) })
    }
    return r
  })

  on('prompt.compose', async ($, e, next) => {
    if (E.pret) await E.pret
    const r = await next(e)
    if (!E.actif || !E.base) return r
    return { ...r, sections: [...r.sections, { id: 'econome:regles', text: regles(`${E.base}/cartes`, `${E.base}/outils`, E.outils, E.lecons), scope: 'session' as const }] }
  })

  on('prompt.submit', async ($, e, next) => {
    const o = e.origin
    if (o.kind === 'plugin' && o.name === $.plugin.name) {
      const ctx = (await lire($, fc('contexte'))).trim()
      return next(ctx ? { ...e, context: [...(e.context ?? []), `Contexte repris après un /clear automatique (plugin econome) :\n${ctx}`] } : e)
    }
    if (!E.actif || e.command || e.isMeta || o.kind === 'plugin' || o.kind === 'task-notification' || !E.base) return next(e)

    E.tourId++
    E.dernierMessage = e.text
    const tokensCtx = (await $.session.usage()).context.tokens ?? 0
    const pauseMs = E.finTour ? Date.now() - E.finTour : 0
    const x: Entrees = { contexte: await lire($, fc('contexte')), conclusion: await lire($, fc('conclusion')), texte: e.text, tokensCtx }
    const leger = !!E.decision && (trivial(e.text) || (court(e.text) && !CREATION.test(e.text)))
    const echec = !trivial(e.text) && ECHEC.test(e.text)
    // A2 : copilote lancé EN MÊME TEMPS que le routeur ; ses extraits ne servent que si la décision est opus/high
    const pCop: Promise<Copie | undefined> = !trivial(e.text) && e.text.trim().length > 12 && (!leger || echec) && copiloteAllume()
      ? copilote($, e.text, x.contexte).catch(err => { $.ui.log(`econome: copilote : ${err}`); return undefined })
      : Promise.resolve(undefined)

    let d: Decision | undefined
    if (leger && E.decision) {
      // A2 : message court → décision gardée, aucun appel ; signal d'échec → un cran d'effort en plus
      d = { ...E.decision, clear: false, compact: false, raison: 'message court : décision gardée' }
      if (echec) { d.effort = EFFORTS[Math.min(rang('xhigh'), Math.max(rang(d.effort) + 1, rang('high')))] ?? 'high'; d.raison = 'message court avec signal d\'échec : effort +1' }
      else if (!trivial(e.text) && rang(d.effort) < rang('medium')) d.effort = 'medium'
      T.routeur.rapide++
      reglesCache(d, tokensCtx, pauseMs)
      E.decision = d
      await noter($, `RAPIDE ${d.model}/${d.effort} ctx=${tokensCtx} « ${e.text.slice(0, 40).replace(/\n/g, ' ')} » → ${d.raison}`)
    } else {
      const r = await router($, x)
      if (r.d) { d = r.d; reglesCache(d, tokensCtx, pauseMs); await appliquerDecision($, d, e.text, tokensCtx, r.info) }
    }
    const clear = !!d?.clear && tokensCtx >= SEUIL_CLEAR
    await $.fs.write(fc('conclusion'), '')
    // mini-contexte + leçon : en fond, pendant que le modèle répond (le /clear, lui, l'attend)
    if (!clear) $.clock.after(0, () => { void suivi($, x, false) })
    await statut($)

    if (clear && d) {
      const s = await stats($); s.clears++; await $.store.set(E.mesure, s)
      const texte = e.text
      await popup($, { genre: 'clear', titre: 'Nouveau sujet', texte: `conversation vidée, ton message est renvoyé · ${d.raison}` })
      $.clock.after(0, async () => { await suivi($, x, true); await clearPuisRenvoyer($, texte) })
      return { drop: `econome : nouveau sujet, /clear puis renvoi du message (${d.raison})` }
    }

    const ajouts: string[] = []
    if (E.sommaireAJoindre) {
      E.sommaireAJoindre = false
      const som = await sommaireCourt($)
      if (som) ajouts.push(`Sommaire de cette conversation (plugin econome) — chaque échange #n est archivé mot pour mot ; pour un détail exact, mcp__econome__rappel (question ou numeros) :\n${som}`)
    }
    if (E.carnet) {
      const carnet = E.carnet
      E.carnet = ''
      await popup($, { genre: 'carnet', titre: `Reprise de ${E.projet}`, texte: carnet.replace(/^\([^)]*\)\s*/, '').slice(0, 160) })
      ajouts.push(`Carnet du projet ${E.projet} (plugin econome, état laissé à la dernière session — à ignorer si le message parle d'autre chose) :\n${carnet}`)
    }
    // n°11 : copilote, seulement pour du vrai travail de code (sinon on ne l'attend même pas)
    if (d && d.model === 'opus' && rang(d.effort) >= rang('high')) {
      $.ui.status('éco · le copilote joint le code utile…')
      const c = await pCop
      if (c) ajouts.push(await utiliserCopilote($, c))
      await statut($)
    }
    await memoriser($)
    return ajouts.length ? next({ ...e, context: [...(e.context ?? []), ...ajouts] }) : next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (!E.actif || e.agentId !== undefined || !E.base) return next(e)
    if (e.trigger === 'precompute') return next(e)
    const deja = (e.instructions ?? '').includes('RÉSUMÉ EN PYRAMIDE')
    const consignes = deja ? '' : pyramide(await cheminTranscript($))
    const r = await next(deja ? e : { ...e, instructions: e.instructions ? `${e.instructions}\n\n${consignes}` : consignes })
    if (r.skip === undefined) {
      E.compteParHook = true
      E.sommaireAJoindre = true
      // ce qui était lu avant n'est plus dans le contexte
      E.lus.clear(); E.demandesEntieres.clear()
      await compterCompaction($, e.trigger, r.tokensBefore, r.tokensAfter)
    }
    return r
  })

  // modèle + effort choisis ; n°14 : effort ajusté à chaque étape selon ce que les outils ont rendu
  on('turn.step', async function* ($, e, next) {
    const d = E.decision
    if (!E.actif || !d || e.agentId !== undefined) return yield* next(e)
    let effort = d.effort
    const et = E.etape
    if (e.index > 0 && et.n > 0) {
      // D7 : on ne baisse plus l'effort après des lectures (c'est juste avant d'écrire le code qu'il compte le plus)
      if (et.erreur && rang(effort) < rang('high')) { effort = 'high'; T.effort.montees++ }
    }
    E.etape = { n: 0, erreur: false, trivial: true }
    return yield* next({ ...e, model: d.model, effort })
  })

  // Read : images allégées, lecture poussée (n°5), vestiaire rouvert (n°18), suivi des fichiers lus
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    if (e.tool !== 'Read' || !E.actif || !E.base || typeof e.file_path !== 'string') return next(e)
    const chemin = e.file_path
    if (cle(chemin).includes('/econome/vestiaire/')) T.vestiaire.rouverts++
    if (IMAGE_LUE.test(chemin)) {
      const v = await reduireImage($, chemin)
      if (!v) return next(e)
      const r = await next({ ...e, file_path: v.out })
      if (r.deny !== undefined || r.isError) return next(e)
      void noter($, `IMAGE ${v.w}×${v.h} → ${v.nw}×${v.nh} (~${k(Math.round(Math.min(v.w * v.h, 1150000) / 750))} → ~${k(Math.round(v.nw * v.nh / 750))} tokens)`).catch(() => {})
      const ech = (v.nw / v.w).toFixed(3)
      return { ...r, context: [...(r.context ?? []), `econome : image ${chemin} réduite de ${v.w}×${v.h} à ${v.nw}×${v.nh} pour alléger le contexte (coordonnées d'origine = coordonnées vues ÷ ${ech}). Pour un détail fin, recadre la zone avec un script et lis le recadrage.`] }
    }
    const kc = cle(chemin)
    let mtime = 0
    try { mtime = (await $.fs.stat(chemin)).mtimeMs } catch { return next(e) }
    // n°5 : Read entier d'un gros fichier de code → début + plan ; la 2e demande passe entière
    if (EXTENSIONS.test(chemin) && e.offset === undefined && e.limit === undefined) {
      if (E.demandesEntieres.has(kc)) { E.demandesEntieres.delete(kc); T.lecture.redemandees++ }
      else if (lectureAllumee()) {
        const texte = await lire($, chemin)
        const n = texte.split(/\r?\n/).length
        if (n > LECTURE_GROSSE) {
          const r = await next({ ...e, limit: LECTURE_DEBUT })
          if (r.deny !== undefined || r.isError) return r
          E.demandesEntieres.add(kc)
          T.lecture.limitees++
          return { ...r, context: [...(r.context ?? []), `econome : ${chemin} fait ${n} lignes ; seules les ${LECTURE_DEBUT} premières sont lues. Plan du fichier (ligne élément) pour viser la bonne plage avec offset/limit — redemande le fichier sans offset/limit seulement s'il te le faut en entier :\n${planFichier(chemin, texte)}`] }
        }
      }
    }
    const r = await next(e)
    if (r.deny === undefined && !r.isError && e.offset === undefined && e.limit === undefined) E.lus.set(kc, mtime)
    return r
  })

  // tous les outils : projets touchés, sorties nettoyées/pliées, effort par étape, coach, copilote
  on('tool.call', async ($, e, next) => {
    if (!E.actif || !E.base || e.agentId !== undefined) return next(e)
    const outil = e.tool
    const args = e as unknown as Record<string, unknown>
    const fichier = typeof args.file_path === 'string' ? args.file_path : typeof args.notebook_path === 'string' ? args.notebook_path : ''
    // coach : Write qui réécrit un gros fichier existant
    let ancienLignes = 0
    if (outil === 'Write' && fichier) { try { if (await $.fs.exists(fichier)) ancienLignes = (await lire($, fichier)).split('\n').length } catch { /* rien */ } }

    // A3 : attente longue au premier plan (boucle + sleep) → lancée en arrière-plan ; le modèle est prévenu à la fin
    const enFond = (outil === 'Bash' || outil === 'PowerShell') && args.run_in_background !== true && attenteLongue(String(args.command ?? ''))
    const r = await next(enFond ? ({ ...e, run_in_background: true } as typeof e) : e)
    const notes: string[] = []
    if (enFond && r.deny === undefined && !r.isError) {
      T.attentes = (T.attentes ?? 0) + 1
      void noter($, `ATTENTE en fond : ${String(args.command ?? '').slice(0, 80).replace(/\n/g, ' ')}`)
      notes.push('econome : cette commande attend longtemps (boucle ou sleep), elle a donc été lancée EN ARRIÈRE-PLAN. Tu seras prévenu quand elle se termine, avec sa sortie. En attendant, avance sur autre chose d\'utile ou termine ton tour ; ne relance pas d\'attente au premier plan.')
    }
    // n°14 : ce que l'étape suivante doit savoir
    E.etape.n++
    if (r.isError) E.etape.erreur = true
    if (!(r.isReadOnly || outil === 'Read' || outil === 'Grep' || outil === 'Glob') || r.isError) E.etape.trivial = false

    if (fichier && E.copilote.includes(cle(fichier))) E.copiloteTouche = true
    if ((outil === 'Edit' || outil === 'Write' || outil === 'NotebookEdit') && fichier && !r.isError && r.deny === undefined) E.tourFichiers.add(slash(fichier))
    if ((outil === 'Bash' || outil === 'PowerShell') && r.deny === undefined && E.tourCommandes.length < 12) E.tourCommandes.push(String(args.command ?? '').replace(/\s+/g, ' ').slice(0, 160))

    if ((outil === 'Edit' || outil === 'Write' || outil === 'NotebookEdit') && fichier && !r.isError && r.deny === undefined) {
      try { E.lus.delete(cle(fichier)) } catch { /* rien */ }
      const racine = await racineDe($, fichier)
      if (racine) {
        E.cartesSales.add(racine)
        if (!E.projets.some(p => cle(p) === cle(racine))) E.projets.push(racine)
        E.projetActif = racine
        // n°6 : premier contact avec un projet depuis le dossier perso → ses leçons et son carnet
        const nom = nomProjet(racine)
        if (!E.projetsVus.has(nom.toLowerCase())) {
          E.projetsVus.add(nom.toLowerCase())
          const lp = leconsPour(E.leconsBrutes, nom, false)
          const carnet = (await lire($, f(`carnets/${nom}.md`))).trim()
          if (lp || carnet) notes.push(`econome : tu travailles dans le projet ${nom}.${lp ? `\nLeçons propres à ce projet :\n${lp}` : ''}${carnet ? `\nCarnet (état laissé à la dernière session) : ${carnet}` : ''}`)
        }
      }
      if (outil === 'Write' && ancienLignes > 300) notes.push(...coach('write', `${fichier} (${ancienLignes} lignes) réécrit en entier avec Write : pour un fichier existant, Edit coûte bien moins (la sortie est 5× plus chère que l'entrée).`))
    }

    if ((outil === 'Bash' || outil === 'PowerShell') && !r.isError && r.deny === undefined && r.result && typeof r.result === 'object') {
      const cmd = String(args.command ?? '')
      if (!enFond && /(^|[;&|\n(]\s*|\bdo\s+|\bthen\s+)(sleep|Start-Sleep)\s+(-\w+\s+)?\d/i.test(cmd)) notes.push(...coach('sleep', 'attente passive détectée : pour attendre un processus ou un fichier, lance plutôt en run_in_background `node ' + E.base + '/outils/attendre.mjs --url U | --port N | --fichier log --texte T | --stable F | --processus nom` (tu seras prévenu quand c’est prêt), pas sleep.'))
      if (/taskkill|Stop-Process|kill\b/i.test(cmd) && /npx|npm|electron|Start-Process|python|node\b/i.test(cmd.replace(/^.*?(taskkill|Stop-Process|kill)/i, ''))) notes.push(...coach('relancer', 'arrêt + relance à la main : `node ' + E.base + '/outils/relancer.mjs --tuer motif|--port N --lancer "cmd" --dossier D --pret-url|--pret-port|--pret-texte` fait tout en un appel et montre la fin du journal.'))
      if (/\.jsonl/.test(cmd) && /python|node\s+-e|node\s+-|<<\s*'?EOF/i.test(cmd)) notes.push(...coach('transcripts', 'analyse des conversations : `node ' + E.base + '/outils/transcripts.mjs sessions|messages|commandes|outils|cherche|stats [motif] --depuis 7j --projet x` évite d’écrire un script à chaque fois.'))
      const res = r.result as { stdout?: unknown; isImage?: boolean }
      if (typeof res.stdout === 'string' && !res.isImage) {
        const net = nettoyer(res.stdout)
        let sortie = net.texte
        T.nettoyage.gagne += Math.max(0, net.avant - sortie.length)
        if (sortie.length > T.vestiaire.seuil) {
          E.vestiaireN = (E.vestiaireN + 1) % VESTIAIRE_PLACES
          const chemin = f(`vestiaire/${E.conv}-${E.vestiaireN}.log`)
          await $.fs.write(chemin, sortie)
          const plie = plier(sortie, chemin)
          if (plie.length < sortie.length) { T.vestiaire.plies++; T.vestiaire.gagne += sortie.length - plie.length; sortie = plie }
        }
        if (sortie !== res.stdout) return { result: { ...(r.result as object), stdout: sortie } as typeof r.result, context: [...(r.context ?? []), ...notes] }
      }
    }
    // coach : images lues une à une, navigateur piloté pas à pas
    if (outil === 'Read' && /\.(png|jpe?g|webp|gif)$/i.test(String(args.file_path ?? '')) && ++E.coachTour.images === 3) notes.push(...coach('images', '3 images lues dans ce tour (~1 300 tokens chacune, relues à chaque appel) : pour une question sur une image, mcp__econome__regarder ; pour un détail, outils/zoom.py ; pour un parcours d’interface, outils/parcours.mjs rend UNE planche légendée.'))
    if (/^mcp__playwright__/.test(outil) && ++E.coachTour.navig === 6) notes.push(...coach('navig', '6 appels playwright dans ce tour : `node ' + E.base + '/outils/parcours.mjs <url> --etapes "capture:a; clic:#b; taper:#c=x; …"` joue tout le scénario (bureau + mobile) en un appel et rend une planche + les erreurs.'))
    // coach : petits appels en série
    const taille = typeof r.text === 'string' ? r.text.length : 0
    if (taille < 400 && outil !== 'Edit' && outil !== 'Write' && !outil.startsWith('mcp__pilote')) {
      if (++E.coachTour.petits === 5) notes.push(...coach('serie', '5 petits appels d\'outil d\'affilée dans ce tour : chaque appel relit tout le contexte ; regroupe les étapes mécaniques suivantes en une seule commande ou un script.'))
    } else E.coachTour.petits = 0

    if (!notes.length || r.deny !== undefined) return r
    return { ...r, context: [...(r.context ?? []), ...notes] }
  })

  on('tool.call', { tool: 'mcp__econome__lire_et_repondre' }, async ($, e) => { try { return await lireEtRepondre($, e as unknown as Record<string, unknown>) } catch (err) { return { deny: `econome : ${err}` } } })
  on('tool.call', { tool: 'mcp__econome__regarder' }, async ($, e) => { try { return await regarder($, e as unknown as Record<string, unknown>) } catch (err) { return { deny: `econome : ${err}` } } })
  on('tool.call', { tool: 'mcp__econome__rechercher' }, async ($, e) => { try { return await rechercher($, e as unknown as Record<string, unknown>) } catch (err) { return { deny: `econome : ${err}` } } })
  on('tool.call', { tool: 'mcp__econome__rappel' }, async ($, e) => { try { return await rappel($, e as unknown as Record<string, unknown>) } catch (err) { return { deny: `econome : ${err}` } } })
  on('tool.call', { tool: 'mcp__econome__souvenir' }, async ($, e) => { try { return await souvenir($, e as unknown as Record<string, unknown>) } catch (err) { return { deny: `econome : ${err}` } } })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) E.tourEnCours = true
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) E.tourEnCours = false
    const r = await next(e)
    try { await finDeTour($, e.agentId === undefined, e.reason === 'answer' ? e.answer : '', e.usage, e.usage?.model) }
    catch (err) { $.ui.log(`econome: ${err}`) }
    return r
  })

  on('command.run', { command: 'eco' }, async ($, e) => ({ text: await commandeEco($, e.args), isTextDisplayOnly: true as const }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const p = await read($, POPUP)
    if (!p) return next(e)
    const { Box, Text, Progress } = $.ui.resolve(e)
    const { icone, couleur } = LOOK[p.genre]
    const barre = p.avant && p.apres
      ? h(Progress, { label: 'contexte', value: p.apres, max: p.avant, valueText: `${k(p.avant)} → ${k(p.apres)}`, color: couleur })
      : null
    return h(Box, { borderStyle: 'round', borderColor: couleur, paddingX: 1, flexDirection: 'column' },
      h(Box, { flexDirection: 'row', gap: 1 },
        h(Text, { color: couleur, bold: true }, `${icone} ${p.titre}`),
        h(Text, { dimColor: true, wrap: 'truncate-end' }, p.texte),
      ),
      barre,
    ) as RenderElement
  })

  // n°9 : texte fixe allégé
  on('prompt.attachment', { type: 'skill_listing' }, async ($, e, next) => {
    if (E.pret) await E.pret // les pièces jointes peuvent passer avant la fin de session.start
    const r = await next(e)
    if (!E.actif || typeof r.text !== 'string') return r
    const t = filtrerCompetences(r.text)
    if (!E.filtresNotes.has('skills')) { E.filtresNotes.add('skills'); await noter($, `FILTRE compétences ${r.text.length}→${t.length} car.`) }
    return { ...r, text: t }
  })
  on('prompt.attachment', { type: 'mcp_instructions_delta' }, async ($, e, next) => {
    if (E.pret) await E.pret // les pièces jointes peuvent passer avant la fin de session.start
    const r = await next(e)
    if (!E.actif || typeof r.text !== 'string') return r
    const t = raccourcirMcp(r.text)
    if (!E.filtresNotes.has('mcp')) { E.filtresNotes.add('mcp'); await noter($, `FILTRE instructions MCP ${r.text.length}→${t.length} car.`) }
    return { ...r, text: t }
  })

  on('command.run', { command: 'clear' }, async ($, e, next) => {
    const r = await next(e)
    if (!E.clearAuto && E.base) await oublier($)
    return r
  })
}

// ───────── images allégées ─────────
type Vue = { w: number; h: number; nw: number; nh: number; out: string }
let reducteur = ''
async function outilReduire($: $) {
  if (reducteur && (await $.fs.exists(reducteur))) return reducteur
  const cs = `${$.plugin.root}/hooks/reduire.cs`
  const st = await $.fs.stat(cs)
  const exe = `${E.base}/outils-internes/reduire-${st.size}-${Math.round(st.mtimeMs)}.exe`
  if (!(await $.fs.exists(exe))) {
    await $.fs.write(`${E.base}/outils-internes/.garder`, '')
    const NET = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319'
    const r = await $.process.run([`${NET}/csc.exe`, '-nologo', '-optimize', '-platform:x64', `-out:${exe.replace(/\//g, '\\')}`, '-r:System.Drawing.dll', cs.replace(/\//g, '\\')], { timeoutMs: 120000 })
    if (r.exitCode !== 0) throw new Error(`compilation de reduire.exe : ${(r.stdout + r.stderr).trim().slice(0, 400)}`)
  }
  return (reducteur = exe)
}
async function reduireImage($: $, chemin: string): Promise<Vue | undefined> {
  try {
    const exe = await outilReduire($)
    const r = await $.process.run([exe, chemin.replace(/\//g, '\\'), f('vues').replace(/\//g, '\\'), String(PIXELS_MAX), String(BORD_MAX)], { timeoutMs: 20000 })
    const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? '') as Partial<Vue> & { ok?: boolean }
    return j.ok && j.out ? (j as Vue) : undefined
  } catch (err) {
    $.ui.log(`econome: image non réduite (${err})`, { to: 'debug' })
    return undefined
  }
}

async function oublier($: $) {
  E.decision = undefined
  E.lus.clear(); E.demandesEntieres.clear()
  await $.fs.write(fc('contexte'), '')
  await $.fs.write(fc('conclusion'), '')
  await statut($)
}
