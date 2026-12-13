import { atom, read, update } from 'claude-code'
import type { Register, EngineInterface, RenderElement } from 'claude-code'
import { construireCarte, EXTENSIONS, DOSSIERS_IGNORES, TAILLE_MAX, type Fichier } from './carte.ts'
import type { Popup, GenrePopup } from '../types'

// ───────── popups : une petite carte au-dessus de la zone de saisie, qui s'efface seule ─────────
const POPUP = atom({ plugin: 'econome', key: 'popup' } as const, null)
const LOOK: Record<GenrePopup, { icone: string; couleur: string }> = {
  lecon: { icone: '🧠', couleur: 'claude' },
  compact: { icone: '🗜️', couleur: 'success' },
  clear: { icone: '🧹', couleur: 'suggestion' },
  modele: { icone: '⚡', couleur: 'merged' },
  carnet: { icone: '📒', couleur: 'warning' },
  lecons: { icone: '🎓', couleur: 'claude' },
}
let popupId = 0
async function popup($: EngineInterface, p: Omit<Popup, 'id'>, ms = 9000) {
  const id = ++popupId
  await update($, POPUP, () => ({ ...p, id }))
  $.clock.after(ms, () => { void update($, POPUP, cur => (cur?.id === id ? null : cur)) })
}

// ───────── réglages ─────────
const ROUTEUR = 'sonnet'        // le bot qui décide à chaque message (Sonnet 5.5)
const MAX_MESSAGE = 3000        // caractères du message lus par le routeur
const SEUIL_CLEAR = 8000        // tokens de contexte en dessous desquels un /clear ne rapporte rien
const MARQUEURS_PROJET = ['.git', 'package.json', 'index.html', 'pyproject.toml']
const COMPACT_MIN = 100000      // en dessous, une compaction ne rapporte rien : le routeur ne la propose pas
const PALIER_SECU = 250000      // filet : au-delà, compaction en fin de tour même sans pause naturelle
const MAX_INDEX = 4000          // caractères de l'index de l'atelier injectés dans les règles
const LECONS_GLOBAL = 24       // leçons générales gardées au plus (sur la façon de comprendre et servir l'utilisateur)
const LECONS_PROJET = 8         // leçons par projet au plus (pièges techniques, préférences propres au projet)
const OUBLI_JOURS = 45          // une leçon vue une seule fois et jamais reconfirmée disparaît après ce délai
// images lues avec Read : 31 % de tout le contexte relu (mesuré sur 97 sessions, 1 319 tokens/image en moyenne).
// Ramenées à ~0,6 Mpx (1033×581 pour du 16:9, ~800 tokens) : −46 % sur ce poste, lisibilité gardée.
const IMAGE_LUE = /\.(png|jpe?g|bmp)$/i
const PIXELS_MAX = 600000
const BORD_MAX = 1568           // au-delà, l'API réduit de toute façon

const SYSTEME_CONSOLIDER = `Tu tiens le carnet de leçons d'un assistant de code, appris de ses ratés avec UN utilisateur. On te donne le carnet actuel et de nouvelles leçons brutes. Rends le carnet mis à jour.

Format : une leçon par ligne, exactement :
- [portée] (×n, AAAA-MM-JJ) texte
portée = global (façon de comprendre et de servir l'utilisateur) ou le nom du projet (piège technique, préférence propre au projet). n = nombre de fois où la leçon a été constatée. date = dernière fois constatée.

Règles :
- Fusionne les leçons qui disent la même chose (additionne n, garde la date la plus récente) et généralise en une règle claire et actionnable.
- Une leçon récente qui contredit une ancienne la remplace (l'utilisateur a changé d'avis).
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
- Termine par cette ligne exacte : « Détail perdu ? Transcript brut : ${transcript || '~/.claude/projects/<dossier>/<session>.jsonl'} (chercher dedans avec Grep, ne pas le lire en entier). »`
}

type $ = EngineInterface
type Modele = 'sonnet' | 'opus'
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type Decision = { model: Modele; effort: Effort; clear: boolean; compact: boolean; contexte: string; raison: string }
type Compteur = { tours: number; entree: number; cacheEcrit: number; cacheLu: number; sortie: number }
type Stats = { depuis: string; usd: number; routeur: Compteur; parModele: Record<string, Compteur>; clears: number; compactions?: number }
type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

// état du module : repart de zéro à chaque rechargement, relu depuis $.store au session.start
const E = {
  actif: false,
  decision: undefined as Decision | undefined,
  base: '',
  home: '',
  projets: [] as string[],
  cartesSales: false,
  dernierCout: 0,
  mesure: 'stats', // une clé de compteurs par conversation (tirée au démarrage)
  conv: 'defaut',  // identifiant de la conversation : ses propres fichiers résumé + conclusion
  clearAuto: false, // vrai pendant un /clear lancé par le bot (le résumé doit alors survivre)
  compactEnCours: false,
  reprise: false,     // vrai pendant le renvoi d'un message après une compaction (pas de mini-contexte à joindre)
  projet: '',         // nom du dossier projet de la session ('' = dossier perso, pas de carnet)
  carnet: '',         // carnet du projet trouvé au démarrage, joint au premier message
  outils: '',         // index de l'atelier lu au démarrage (figé pour la session : le cache du prompt reste stable)
  lecons: '',         // leçons retenues pour cette session (globales + projet), figées elles aussi
  consolidation: false,
  compteParHook: false,
  palierEnAttente: false, // la compaction de fin de tour n'a pas pu se faire : à faire au prochain message
  compactVoulue: false,   // pause naturelle repérée pendant un tour : compaction à la fin de ce tour
  tourEnCours: false,     // un tour de la conversation principale tourne
}

const SYSTEME_ROUTEUR = `Tu es le routeur d'un assistant de code (Claude Code). Pour chaque nouveau message de l'utilisateur, tu choisis le modèle et l'effort qui donnent une réponse de qualité au coût le plus bas, et tu tiens à jour un mini-contexte. Tu ne réponds jamais au message lui-même.

Réponds UNIQUEMENT avec un objet JSON sur une ligne :
{"model":"sonnet|opus","effort":"low|medium|high|xhigh|max","clear":false,"compact":false,"contexte":"…","raison":"…","lecon":""}

model
- "opus" : toute NOUVELLE fonctionnalité ou écran que l'utilisateur verra (la qualité UI/UX, les cas limites et la finition comptent), design, bug difficile ou inexpliqué, conception/architecture, refactor sur plusieurs fichiers, raisonnement délicat, ou quand la dernière réponse montre un échec ou une insatisfaction. En cas de doute sur une tâche de code : opus.
- "sonnet" : questions, explications, petites retouches précises et mécaniques (changer un texte, une couleur, une valeur), commandes (git, publication, captures d'écran), lecture et résumé de fichiers, rédaction.
- Changer de modèle fait relire tout le contexte sans cache (cher quand tokens_contexte est grand) : garde le modèle actuel si l'écart de qualité attendu est faible.

effort
- low : salutations, oui/non, merci, reformulation, question factuelle simple.
- medium : questions et petites retouches.
- high : nouvelle fonctionnalité, code non trivial, débogage, décisions qui comptent.
- xhigh : problème vraiment difficile. max : exceptionnel.

clear (vide la conversation, seul ton mini-contexte est gardé)
- true seulement si le message ouvre un sujet SANS rapport avec le contexte (autre projet, ou tâche précédente terminée et nouvelle tâche indépendante) ET tokens_contexte > 15000.
- false si le message s'appuie sur ce qui précède (ça, ce, continue, corrige, encore, et si, ok, go, le bug, la page…) ou en cas de doute.

compact (résumé en pyramide de la conversation avant de répondre : les vieux échanges condensés, le récent gardé précis)
- true si tokens_contexte > ${COMPACT_MIN} ET que le message reste sur le même sujet mais ouvre une NOUVELLE étape : l'étape précédente est terminée ou validée (« ok ça marche, maintenant… », « passons à… », nouvelle fonctionnalité), donc le détail mot pour mot de ce qui précède n'est plus utile.
- plus tokens_contexte est grand, plus tu peux l'accepter facilement (au-delà de 200000 : dès que le message ne dépend pas d'un détail précis des tout derniers échanges).
- false si le message corrige, poursuit ou commente le travail en cours (ça marche pas, encore, change ça, le bug…), si clear=true, ou en cas de doute.

contexte : résumé à jour, 700 caractères max, style télégraphique : projet et dossier, tâche en cours, décisions prises, fichiers touchés, ce qui reste à faire. Intègre la dernière réponse et le nouveau message. Si clear=true : le contexte utile pour démarrer le nouveau sujet.
raison : 60 caractères max.

lecon : "" presque toujours. Remplis-la seulement si le message montre que la dernière réponse a raté (l'utilisateur corrige, répète sa demande, dit non / pas ça / ça marche pas, s'agace, précise ce qu'il voulait vraiment) ou valide explicitement une façon de faire non évidente. Écris alors UNE leçon réutilisable pour l'assistant, 160 caractères max, à l'impératif : ce qui a été mal compris ou mal fait → ce qu'il faut faire à la place. Ex. : « "met tout en place" = tout faire de bout en bout, sans laisser de réglage manuel à l'utilisateur ». Commence par [global] si elle concerne la façon de comprendre/servir l'utilisateur, par [projet] si c'est un piège propre au projet. Pas de leçon pour une simple nouvelle demande ni pour un bug ordinaire en cours de travail.`

function regles(cartes: string, atelier: string, index: string, lecons: string) {
  return `# Token economy (plugin econome)
Answer quality comes first, but every token in context is re-read on each later turn, so:
- Code maps: ${cartes}/<project-folder-name>.md lists each project's files, sections, functions and HTML ids with exact line numbers, kept fresh automatically. Before exploring a project, read its map, then Read only the needed range (offset/limit). Read a whole file only if it is small (<300 lines) or you truly need all of it.
- Locate with Grep; never re-read a file already in context unless it changed.
- Every image stays in context until the next compaction: check results in text first (console errors, sizes, DOM/state dumps via a script), and take or read a screenshot only to judge what truly needs eyes. Large images you Read are auto-downscaled to ~1030×580 (a note gives the scale); to inspect a fine detail, crop that zone with a script and Read the crop.
- Batch mechanical steps into one script/command rather than many small tool calls: each call re-reads the whole context.
- No subagents unless the user asks for them.
- Replies: answer directly, no preamble, no recap beyond what the user needs.
- Script workshop: ${atelier} holds reusable scripts, listed in ${atelier}/INDEX.md (copied below). Reuse one instead of rewriting it. When you write a mechanical script likely useful again (build+check, page/game check, scaffold, config recipe, data extraction), make it generic with arguments, save it there, and add one line to INDEX.md: \`- name — what it does — how to call it\`. Run them with full paths; never cd into the workshop.
${index ? `\n<atelier_index>\n${index}\n</atelier_index>` : ''}${lecons ? `\n\n# Lessons learned with this user (econome, from past misses — apply them)\n${lecons}` : ''}`
}


// compétences jamais utilisées : retirées de la liste envoyée au modèle à chaque requête (~4 400 tokens).
// Elles restent utilisables si l'utilisateur tape leur nom (/pdf, /docx…).
const COMPETENCES_CACHEES = /^(anthropic-skills:|claude-api|code-review|ship-local|steward|claude-approvals|keybindings-help)/

function filtrerCompetences(texte: string) {
  return texte.split(/\n(?=- )/).filter(b => !COMPETENCES_CACHEES.test(b.slice(2))).join('\n')
}

// ───────── petits outils sans $ ─────────
function vide(): Compteur { return { tours: 0, entree: 0, cacheEcrit: 0, cacheLu: 0, sortie: 0 } }
function maintenant() { return new Date().toISOString().slice(0, 16).replace('T', ' ') }
function statsVides(): Stats { return { depuis: maintenant(), usd: 0, routeur: vide(), parModele: {}, clears: 0 } }
function slash(p: string) { return p.replace(/\\/g, '/').replace(/\/+$/, '') }
function k(n: number) { return n >= 1000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'k' : String(n) }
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

// ───────── outils avec $ (déclarés au niveau du fichier, comme l'exige le moteur) ─────────
async function lire($: $, p: string) { try { return String(await $.fs.read(p)) } catch { return '' } }
async function stats($: $): Promise<Stats> { return ((await $.store.get(E.mesure)) as Stats | undefined) ?? statsVides() }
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
  // jauge : remplissage du contexte jusqu'au filet de compaction
  const ctx = u.context.tokens ?? 0
  const plein = Math.min(5, Math.round((ctx / PALIER_SECU) * 5))
  const jauge = ctx ? ` · ${'▰'.repeat(plein)}${'▱'.repeat(5 - plein)} ${k(ctx)}` : ''
  $.ui.status(E.actif ? `éco · ${d ? d.model + '·' + d.effort : 'auto'}${jauge}${quota}` : `éco off${quota}`)
}

// ───────── cartes du code ─────────
async function estProjet($: $, d: string) {
  for (const m of MARQUEURS_PROJET) if (await $.fs.exists(`${d}/${m}`)) return true
  return false
}
async function trouverProjets($: $, cwd: string) {
  // le dossier perso n'est jamais un projet (un package.json égaré suffirait à le faire croire)
  if (cwd.toLowerCase() !== E.home.toLowerCase() && (await estProjet($, cwd))) return [cwd]
  const out: string[] = []
  for (const e of await $.fs.list(cwd)) {
    if (e.kind !== 'dir' || e.isLink || e.name.startsWith('.') || /^(AppData|Application Data|Local Settings)$/i.test(e.name)) continue
    try { if (await estProjet($, `${cwd}/${e.name}`)) out.push(`${cwd}/${e.name}`) } catch { /* dossier protégé */ }
    if (out.length >= 20) break
  }
  return out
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
async function toutesLesCartes($: $) {
  for (const p of E.projets) {
    try { await carteAJour($, p) } catch (err) { $.ui.log(`econome: carte ${p} : ${err}`) }
  }
}
async function demarrer($: $, cwd: string) {
  try {
    E.projets = await trouverProjets($, slash(cwd))
    await toutesLesCartes($)
  } catch (err) { $.ui.log(`econome: cartes : ${err}`) }
  await statut($)
}

// ───────── le routeur ─────────
async function router($: $, texte: string): Promise<{ d?: Decision; tokensCtx: number }> {
  const usage = await $.session.usage()
  const tokensCtx = usage.context.tokens ?? 0
  const conclusion = await lire($, fc('conclusion'))
  const contexte = await lire($, fc('contexte'))
  const extrait = conclusion.length > 2500 ? conclusion.slice(0, 1200) + '\n[…]\n' + conclusion.slice(-1300) : conclusion
  const prompt = `ÉTAT : modèle=${E.decision?.model ?? (await $.session.model())} effort=${E.decision?.effort ?? '?'} tokens_contexte=${tokensCtx}

<contexte>
${contexte.trim() || '(vide : début de conversation)'}
</contexte>

<derniere_reponse>
${extrait.trim() || '(aucune)'}
</derniere_reponse>

<message>
${texte.length > MAX_MESSAGE ? texte.slice(0, MAX_MESSAGE) + ' […]' : texte}
</message>`

  $.ui.status('éco · le routeur réfléchit…')
  const rep = await $.model.complete({ model: ROUTEUR, system: [{ text: SYSTEME_ROUTEUR, cache: true }], prompt, maxTokens: 800, effort: 'low', timeoutMs: 25000 })
  const s = await stats($)
  if (rep.isAnswered) ajouter(s.routeur, rep.usage)
  await suivreCout($, s)

  let d: Decision | undefined
  let lecon = ''
  try {
    if (!rep.isAnswered) throw new Error(rep.reason)
    const j = JSON.parse(rep.text.slice(rep.text.indexOf('{'), rep.text.lastIndexOf('}') + 1))
    lecon = String(j.lecon ?? '').replace(/\s+/g, ' ').trim().slice(0, 220)
    d = {
      model: j.model === 'opus' ? 'opus' : 'sonnet',
      effort: EFFORTS.includes(j.effort) ? j.effort : 'medium',
      clear: j.clear === true,
      compact: j.compact === true && j.clear !== true && tokensCtx > COMPACT_MIN,
      contexte: String(j.contexte ?? '').slice(0, 1200),
      raison: String(j.raison ?? '').slice(0, 100),
    }
  } catch (err) {
    $.ui.log(`econome: routeur sans réponse exploitable (${err}), décision précédente gardée`)
  }

  // descendre d'Opus à Sonnet en cours de route fait réécrire tout le contexte dans le cache de Sonnet :
  // au-delà de 30 k tokens ça coûte autant que ce que ça économise (mesuré au test C), on garde Opus
  if (d && E.decision?.model === 'opus' && d.model === 'sonnet' && tokensCtx > 30000) {
    d.model = 'opus'
    d.raison = (d.raison + ' · reste sur opus (contexte déjà gros)').slice(0, 120)
  }

  if (d) {
    const avant = E.decision?.model
    if (avant && avant !== d.model) await popup($, { genre: 'modele', titre: `${d.model === 'opus' ? 'Opus' : 'Sonnet'} prend le relais`, texte: d.raison })
    E.decision = d
    await $.fs.write(fc('contexte'), d.contexte)
    await $.fs.write(fc('conclusion'), '') // lue : on la vide
    // leçon tirée d'un raté : mise au brouillon, consolidée au prochain démarrage
    if (lecon) {
      const portee = /^\[projet\]/i.test(lecon) && E.projet ? E.projet : 'global'
      lecon = lecon.replace(/^\[(global|projet)\]\s*/i, '')
      const brouillon = await lire($, f('lecons-brouillon.md'))
      await $.fs.write(f('lecons-brouillon.md'), brouillon + `- [${portee}] (${new Date().toISOString().slice(0, 10)}) ${lecon}\n`)
      await popup($, { genre: 'lecon', titre: 'Leçon retenue', texte: lecon }, 12000)
    }
    // carnet du projet : où on en est, relu à la prochaine session dans ce dossier
    if (E.projet && d.contexte) await $.fs.write(f(`carnets/${E.projet}.md`), `(${maintenant()}) ${d.contexte}`)
    const journal = (await lire($, f('journal.log'))).split('\n').slice(-200).join('\n')
    await $.fs.write(f('journal.log'), journal +
      `${new Date().toISOString().slice(0, 19)} ${d.model}/${d.effort}${d.clear ? ' CLEAR' : ''}${d.compact ? ' COMPACT' : ''} ctx=${tokensCtx} routeur=${rep.isAnswered ? `${(rep.usage.input_tokens ?? 0) + (rep.usage.cache_creation_input_tokens ?? 0) + (rep.usage.cache_read_input_tokens ?? 0)}in/${rep.usage.output_tokens ?? 0}out` : '?'} « ${texte.slice(0, 60).replace(/\n/g, ' ')} » → ${d.raison}\n`)
  }
  if (d?.clear && tokensCtx >= SEUIL_CLEAR) s.clears++
  await $.store.set(E.mesure, s)
  await statut($)
  return { d, tokensCtx }
}

async function clearPuisRenvoyer($: $, texte: string) {
  E.clearAuto = true
  try { await $.command.run({ command: 'clear' }) } catch (err) { $.ui.log(`econome: /clear impossible : ${err}`) }
  E.clearAuto = false
  await $.prompt.submit({ text: texte, asUser: true })
}

// ───────── leçons (auto-amélioration) ─────────
// garde les leçons globales + celles du projet courant, sans leurs métadonnées
function leconsPour(carnet: string, projet: string) {
  return carnet.split('\n')
    .map(l => l.match(/^- \[([^\]]+)\] \(×?\d*,?\s*[\d-]*\)\s*(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m && (m[1] === 'global' || (!!projet && m[1] === projet)))
    .map(m => `- ${m[2].trim()}${m[1] === 'global' ? '' : ` (projet ${m[1]})`}`)
    .join('\n')
}

// fusionne le brouillon dans le carnet de leçons (en arrière-plan, au démarrage d'une session)
async function consolider($: $) {
  if (E.consolidation) return
  const brouillon = await lire($, f('lecons-brouillon.md'))
  if (!brouillon.trim()) return
  E.consolidation = true
  // verrou fichier : deux sessions qui démarrent ensemble consolidaient le même brouillon deux fois
  const verrou = f('lecons.verrou')
  const moi = `${E.conv}-${Date.now()}`
  try {
    const pris = (await lire($, verrou)).trim()
    const age = Date.now() - Number(pris.split('-').pop() || 0)
    if (pris && age < 180000) { E.consolidation = false; return }
    await $.fs.write(verrou, moi)
    await $.clock.sleep(300)
    if ((await lire($, verrou)).trim() !== moi) { E.consolidation = false; return }
  } catch { /* verrou illisible : on continue, au pire une consolidation en double */ }
  try {
    const actuel = await lire($, f('lecons.md'))
    const rep = await $.model.complete({
      model: ROUTEUR, effort: 'medium', maxTokens: 3000, timeoutMs: 90000,
      system: [{ text: SYSTEME_CONSOLIDER, cache: true }],
      prompt: `AUJOURD'HUI : ${new Date().toISOString().slice(0, 10)}\n\n<carnet_actuel>\n${actuel.trim() || '(vide)'}\n</carnet_actuel>\n\n<nouvelles_lecons>\n${brouillon.trim()}\n</nouvelles_lecons>`,
    })
    const s = await stats($)
    if (rep.isAnswered) ajouter(s.routeur, rep.usage)
    await $.store.set(E.mesure, s)
    if (!rep.isAnswered) throw new Error(rep.reason)
    const lignes = rep.text.split('\n').map(l => l.trim()).filter(l => /^- \[[^\]]+\] \(×\d+, \d{4}-\d{2}-\d{2}\) .+/.test(l))
    // réponse inexploitable (ni lignes ni VIDE) : on garde tout tel quel et on réessaiera
    if (!lignes.length && !/^\s*VIDE\s*$/.test(rep.text)) throw new Error('réponse hors format')
    await $.fs.write(f('lecons.md'), lignes.join('\n') + (lignes.length ? '\n' : ''))
    // retire du brouillon ce qui a été consolidé (des leçons ont pu arriver entre-temps)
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

// ───────── paliers de compaction ─────────
async function cheminTranscript($: $) {
  try {
    const id = await $.session.id()
    const racine = `${E.home}/.claude/projects`
    for (const d of await $.fs.list(racine)) {
      if (d.kind === 'dir' && (await $.fs.exists(`${racine}/${d.name}/${id}.jsonl`))) return `${racine}/${d.name}/${id}.jsonl`
    }
  } catch { /* chemin inconnu : la consigne garde un modèle générique */ }
  return ''
}

async function noter($: $, ligne: string) {
  const journal = (await lire($, f('journal.log'))).split('\n').slice(-200).join('\n')
  await $.fs.write(f('journal.log'), journal + `${new Date().toISOString().slice(0, 19)} ${ligne}\n`)
}

async function compterCompaction($: $, trigger: string, avant?: number, apres?: number) {
  const s = await stats($)
  s.compactions = (s.compactions ?? 0) + 1
  await $.store.set(E.mesure, s)
  await noter($, `COMPACT ${trigger} ${avant ? k(avant) : '?'}→${apres ? k(apres) : '?'}`)
  await popup($, {
    genre: 'compact', titre: 'Contexte résumé en pyramide',
    texte: avant && apres ? `${k(avant)} → ${k(apres)} tokens · −${Math.round(100 * (1 - apres / avant))} % à relire à chaque appel` : 'les vieux échanges condensés, le récent gardé précis',
    avant, apres,
  }, 12000)
}

// compaction lancée par econome (pause naturelle ou filet) ; vrai si elle a eu lieu.
// $.session.compact REJETTE tant qu'un tour tourne : juste après un drop ou un turn.complete, le tour n'est
// pas encore clos. Avant le 2026-12-12 on n'essayait qu'une fois → 0 compaction réussie sur ~12 décisions.
// On réessaie donc jusqu'à ce que la session soit au repos (pendant que l'utilisateur lit ou tape).
const ESSAI_MS = 700
const ESSAIS_MAX = 400 // ≈ 5 min : couvre un tour suivant déjà en file
async function compacterPalier($: $, tokens: number, origine: 'etape' | 'palier') {
  if (E.compactEnCours) return false
  E.compactEnCours = true
  let derniere = ''
  try {
    $.ui.status(`éco · contexte ${k(tokens)} → compaction en pyramide…`)
    const instructions = pyramide(await cheminTranscript($))
    for (let essai = 0; essai < ESSAIS_MAX; essai++) {
      if (essai) await $.clock.sleep(ESSAI_MS)
      try {
        E.compteParHook = false
        const r = await $.session.compact({ instructions })
        if (r.skip !== undefined) { await noter($, `COMPACTION ignorée (${origine}) : ${r.skip}`); return false }
        if (!E.compteParHook) await compterCompaction($, `${origine}${essai ? ` après ${essai} essai(s)` : ''}`, r.tokensBefore, r.tokensAfter)
        E.palierEnAttente = false
        E.compactVoulue = false
        return true
      } catch (err) { derniere = err instanceof Error ? err.message : String(err) }
    }
    E.palierEnAttente = true
    await noter($, `COMPACTION ÉCHOUÉE (${origine}) après ${ESSAIS_MAX} essais : ${derniere.slice(0, 200)}`)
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
    await suivreCout($, s)
    if (E.actif && E.base && reponse) await $.fs.write(fc('conclusion'), reponse)
    if (E.cartesSales) { E.cartesSales = false; await toutesLesCartes($) }
    await statut($)
  }
  await $.store.set(E.mesure, s)
  // palier : on compacte pendant que l'utilisateur lit la réponse, pas quand il attend
  // (aussi la pause naturelle repérée pendant qu'un tour tournait : compactVoulue)
  if (principal && E.actif) {
    const tokens = (await $.session.usage()).context.tokens ?? 0
    if (tokens > PALIER_SECU || (E.compactVoulue && tokens > COMPACT_MIN)) {
      const origine = tokens > PALIER_SECU ? 'palier' : 'etape'
      $.clock.after(400, () => { void compacterPalier($, tokens, origine) })
    }
  }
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
    return `econome : mesure archivée, compteurs à zéro.\n${archive[archive.length - 1]}`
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
  return [
    `econome : ${E.actif ? 'ACTIF' : 'désactivé'} · décision : ${d ? `${d.model}/${d.effort} (${d.raison})` : 'aucune'}`,
    `Quota : ${quotas || 'inconnu'} · contexte actuel ${k(u.context.tokens ?? 0)} tokens`,
    `Depuis ${s.depuis} : coût estimé $${s.usd.toFixed(3)} · ${s.clears} /clear auto · ${s.compactions ?? 0} compactions en pyramide`,
    `Projet : ${E.projet || '(dossier perso, pas de carnet)'} · atelier : ${E.outils ? E.outils.split('\n').filter(l => l.startsWith('- ')).length + ' scripts' : 'vide'} · leçons appliquées : ${E.lecons ? E.lecons.split('\n').length : 0} (${E.base}/lecons.md)`,
    ligne(`routeur (${ROUTEUR})`, s.routeur),
    ...Object.entries(s.parModele).map(([m, c]) => ligne(m, c)),
    `Cartes : ${E.projets.map(p => p.split('/').pop()).join(', ') || 'aucune'} (${E.base}/cartes)`,
    ...(((await $.store.get('archive')) as string[] | undefined) ?? []).map(a => `Mesure archivée : ${a}`),
  ].join('\n')
}

// ───────── les hooks ─────────
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? e.cwd
    E.home = slash(home)
    E.base = E.home + '/.claude/econome'
    E.actif = ((await $.store.get('actif')) as boolean | undefined) ?? false // s'allume avec /eco on
    E.palierEnAttente = false
    E.reprise = false
    // carnet : seulement dans un dossier projet (le dossier perso mélange trop de sujets)
    const cwd = slash(e.cwd)
    E.projet = cwd.toLowerCase() === E.home.toLowerCase() ? '' : (cwd.split('/').pop() ?? '').replace(/[^\w.-]+/g, '_')
    E.carnet = E.projet ? (await lire($, f(`carnets/${E.projet}.md`))).trim() : ''
    const index = (await lire($, f('outils/INDEX.md'))).trim()
    E.outils = index.length > MAX_INDEX ? index.slice(0, MAX_INDEX) + '\n[…index tronqué : lire INDEX.md]' : index
    E.decision = undefined // chaque conversation repart sans décision ni résumé
    E.conv = new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 8)
    if (E.carnet) await $.fs.write(fc('contexte'), E.carnet) // le routeur repart de là
    // leçons figées pour la session ; le brouillon est consolidé en fond pour la suivante
    E.lecons = leconsPour(await lire($, f('lecons.md')), E.projet)
    if (E.actif) $.clock.after(3000, () => { void consolider($) })
    E.mesure = 'stats:' + E.conv
    E.dernierCout = (await $.session.usage()).cost?.usd ?? 0
    await $.command.register({ name: 'eco', description: 'econome : stats | on | off | reset | carte [dossier]' })
    $.clock.after(100, () => { void demarrer($, e.cwd) }) // les cartes se font en arrière-plan
    return r
  })

  // règles d'économie ajoutées aux instructions
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!E.actif || !E.base) return r
    return { ...r, sections: [...r.sections, { id: 'econome:regles', text: regles(`${E.base}/cartes`, `${E.base}/outils`, E.outils, E.lecons), scope: 'session' as const }] }
  })

  // le routeur, à chaque message
  on('prompt.submit', async ($, e, next) => {
    const o = e.origin
    if (o.kind === 'plugin' && o.name === $.plugin.name) {
      // renvoyé après une compaction : le résumé en pyramide est déjà dans la conversation
      if (E.reprise) { E.reprise = false; return next(e) }
      // message renvoyé par nous après le /clear : on lui joint le mini-contexte
      const ctx = (await lire($, fc('contexte'))).trim()
      return next(ctx ? { ...e, context: [...(e.context ?? []), `Contexte repris après un /clear automatique (plugin econome) :\n${ctx}`] } : e)
    }
    if (!E.actif || e.command || e.isMeta || o.kind === 'plugin' || o.kind === 'task-notification' || !E.base) return next(e)

    const { d, tokensCtx } = await router($, e.text)
    if (d?.clear && tokensCtx >= SEUIL_CLEAR) {
      const texte = e.text
      await popup($, { genre: 'clear', titre: 'Nouveau sujet', texte: `conversation vidée, ton message est renvoyé · ${d.raison}` })
      $.clock.after(50, () => { void clearPuisRenvoyer($, texte) })
      return { drop: `econome : nouveau sujet, /clear puis renvoi du message (${d.raison})` }
    }
    // compaction : pause naturelle repérée par le routeur, ou filet de fin de tour qui n'a pas pu passer
    if (d?.compact || (E.palierEnAttente && tokensCtx > PALIER_SECU)) {
      // message tapé pendant qu'un tour tourne : le retenir le sortirait de la file ; on compactera à la fin du tour
      if (E.tourEnCours || E.compactEnCours) { E.compactVoulue = true; return next(e) }
      const texte = e.text
      const pourquoi = d?.compact ? `nouvelle étape (${d.raison})` : `contexte ${k(tokensCtx)}`
      $.ui.status(`éco · ${pourquoi} → résumé en pyramide…`)
      $.clock.after(50, async () => {
        // le message part quoi qu'il arrive : une compaction ratée ne doit jamais le perdre
        try { await compacterPalier($, tokensCtx, d?.compact ? 'etape' : 'palier') }
        catch (err) { await noter($, `COMPACTION erreur : ${err}`).catch(() => {}) }
        E.reprise = true
        await $.prompt.submit({ text: texte, asUser: true })
      })
      return { drop: `econome : ${pourquoi}, compaction en pyramide puis renvoi du message` }
    }
    // premier message dans un projet déjà travaillé : on rappelle où on en était
    if (E.carnet) {
      const carnet = E.carnet
      E.carnet = ''
      await popup($, { genre: 'carnet', titre: `Reprise de ${E.projet}`, texte: carnet.replace(/^\([^)]*\)\s*/, '').slice(0, 160) })
      return next({ ...e, context: [...(e.context ?? []), `Carnet du projet ${E.projet} (plugin econome, état laissé à la dernière session — à ignorer si le message parle d'autre chose) :\n${carnet}`] })
    }
    return next(e)
  })

  // toute compaction de la conversation principale (palier, /compact, automatique) : consignes pyramide
  on('session.compact', async ($, e, next) => {
    if (!E.actif || e.agentId !== undefined || !E.base) return next(e)
    if (e.trigger === 'precompute') return next(e)
    const deja = (e.instructions ?? '').includes('RÉSUMÉ EN PYRAMIDE')
    const consignes = deja ? '' : pyramide(await cheminTranscript($))
    const r = await next(deja ? e : { ...e, instructions: e.instructions ? `${e.instructions}\n\n${consignes}` : consignes })
    if (r.skip === undefined) { E.compteParHook = true; await compterCompaction($, e.trigger, r.tokensBefore, r.tokensAfter) }
    return r
  })

  // modèle + effort choisis, appliqués à chaque requête de la conversation principale
  on('turn.step', async function* ($, e, next) {
    const d = E.decision
    if (!E.actif || !d || e.agentId !== undefined) return yield* next(e)
    return yield* next({ ...e, model: d.model, effort: d.effort })
  })

  // une grande image lue (capture, rendu…) entre réduite à ~0,6 Mpx : chaque appel suivant la relit
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    if (e.tool !== 'Read' || !E.actif || !E.base || typeof e.file_path !== 'string' || !IMAGE_LUE.test(e.file_path)) return next(e)
    const v = await reduireImage($, e.file_path)
    if (!v) return next(e)
    const r = await next({ ...e, file_path: v.out })
    if (r.deny !== undefined || r.isError) return next(e) // la version réduite n'a pas pu être lue : l'originale
    void noter($, `IMAGE ${v.w}×${v.h} → ${v.nw}×${v.nh} (~${k(Math.round(Math.min(v.w * v.h, 1150000) / 750))} → ~${k(Math.round(v.nw * v.nh / 750))} tokens)`).catch(() => {})
    const ech = (v.nw / v.w).toFixed(3)
    return { ...r, context: [...(r.context ?? []), `econome : image ${e.file_path} réduite de ${v.w}×${v.h} à ${v.nw}×${v.nh} pour alléger le contexte (coordonnées d'origine = coordonnées vues ÷ ${ech}). Pour un détail fin, recadre la zone avec un script et lis le recadrage.`] }
  })

  // une modification de fichier → cartes à rafraîchir en fin de tour
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit') E.cartesSales = true
    return r
  })

  // fin de tour : conclusion, stats, cartes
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

  // la carte popup au-dessus de la zone de saisie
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

  // liste des compétences allégée
  on('prompt.attachment', { type: 'skill_listing' }, async ($, e, next) => {
    const r = await next(e)
    if (!E.actif || typeof r.text !== 'string') return r
    return { ...r, text: filtrerCompetences(r.text) }
  })

  // un /clear tapé par l'utilisateur = nouveau sujet : résumé, conclusion et décision repartent de zéro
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
  await $.fs.write(fc('contexte'), '')
  await $.fs.write(fc('conclusion'), '')
  await statut($)
}
