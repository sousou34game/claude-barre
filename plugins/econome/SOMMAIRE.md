# econome — chantier des 18 (2026-12-17)

Mesure de départ : 54 sessions depuis le 12/12, 3 439 appels, contexte moyen 149k.
Coût ≈ 56 % relecture du cache · 29 % écriture du cache · 15 % sortie.
Sauvegarde avant chantier : ~/.claude/sauvegardes-plugins/20261217-econome-avant-18

## A. Corrections (10)
1. Compaction réparée — `$.command.run('compact')` (mise en file, exécutée au repos) au lieu de `$.session.compact` refusé en VS Code/SDK.
2. Message jamais retenu — plus de boucle de 5 min : compaction en file puis renvoi immédiat ; échec = renvoi direct.
3. Bascules de modèle à cache froid — descendre vers Sonnet seulement quand le cache est à refaire (clear, compaction, pause > 1 h, contexte < 30k) ; monter vers Opus seulement si la tâche le vaut (effort ≥ high).
4. Retour après pause > 1 h — cache expiré : compaction d'abord (presque gratuite).
5. Cartes poussées — un Read entier d'un gros fichier de code reçoit 200 lignes + le plan du fichier ; la 2e demande passe entière. Nouveaux langages : Rust, C#, Go, Java/Kotlin, C/C++, PHP, Lua, GDScript, PowerShell, shell.
6. Leçons bien rangées — le projet se déduit des fichiers modifiés, pas du dossier de lancement ; leçons et carnet du projet joints au premier contact.
7. Routeur rapide — messages courts (« ok », « ? », « cbon ») décidés sur place sans appel ; routeur sur Haiku, Sonnet en secours.
8. Bash/PowerShell sans bruit — codes couleur, barres de progression, lignes répétées et bruit npm/pip retirés.
9. Moins de texte fixe — compétences jamais utilisées et instructions MCP verbeuses retirées de chaque requête.
10. Cartes rafraîchies au plus juste — seulement les projets touchés, plus les 20 du dossier perso à chaque tour.

## B. Nouveaux systèmes (8)
11. Copilote de contexte — devine les passages de code utiles et les joint au message avant qu'Opus commence.
12. Loupe — outils `lire_et_repondre`, `regarder`, `rechercher` : le gros contenu est traité à côté, seule la réponse revient.
13. Vestiaire — longues sorties rangées dans un fichier ; le contexte garde début, erreurs, fin et le chemin.
14. Effort par étape — plus d'effort après une erreur, moins après une commande réussie et triviale.
15. Atelier automatique — recettes de commandes qui reviennent, tirées de l'historique, ajoutées à l'atelier.
16. Coach — remarque glissée dans le résultat : attente passive (sleep), Write sur gros fichier existant, petits appels en série.
17. Souvenirs — outil `souvenir` : cherche dans les anciennes conversations et carnets.
18. Thermostat — chaque système mesure son effet et se règle ou se coupe seul ; visible dans /eco.

## État (2026-12-17) — les 18 sont codés
Testé de bout en bout (claude -p, et session SDK ouverte comme VS Code) :
- n°1/2 compaction via /compact en session SDK : `COMPACT manual 52.3k→10.6k` ✔
- n°5 Read entier de main.js (805 l.) → 200 lignes + plan ✔ · n°13 `seq 1 3000` → 2 900 lignes au vestiaire ✔
- n°7 routeur Haiku ✔ · n°11 copilote : 3 extraits joints ✔ · n°15 6 recettes écrites depuis 14 sessions ✔
- n°12 lire_et_repondre ✔ regarder ✔ rechercher ✔ (claude -p annexe : une attente de sous-agent dépassait le temps du hook)
- n°17 souvenir ✔ · n°18 /eco affiche le thermostat ✔ · leçons globales + projet injectées ✔
Test complet des 18 le 2026-12-17 (scripts/tester.mjs, ECONOME_TEST=1 : pause « 1 h » = 20 s, seuils bas, thermostat à part) :
n°3 2 bascules évitées · n°4 cache expiré → compaction 54k→11k · n°2 message renvoyé après compaction · n°6 leçon du projet appliquée (projet déduit d'un Edit depuis le dossier perso) · n°7 « ok » sans routeur · n°8 couleurs/npm retirés · n°9 compétences 23,8k→4,6k car., MCP 4,0k→2,6k · n°10 carte du seul projet touché · n°11 copilote visé juste · n°14 1 montée après erreur, 1 baisse · n°16 3 remarques du coach · n°18 /eco.
Bugs trouvés par ce test et corrigés : journal (écritures simultanées qui s'écrasaient) ; pièces jointes filtrées avant la fin de session.start.

Pièges rencontrés : prompt.compose tourne PENDANT session.start (d'où E.pret) ; un fichier en CRLF cassait la lecture des leçons ;
une attente de sous-agent ou un $.clock.sleep consomment le temps limité d'un hook (un appel $ en cours, non).
Test : ECONOME_TEST_COMPACT=1 force une compaction en fin de tour ; ECONOME_OFF=1 coupe le plugin (claude annexe).

## Suivi
Voir /eco (section thermostat) et ~/.claude/econome/journal.log.

## Atelier enrichi (2026-12-17) — tiré de 97 conversations (13 700 appels dédoublonnés)
Le plus fréquent : 1 323 images lues + 700 appels playwright (vérifier ses propres pages), ~130 sleep, relances d'app/serveur à la main,
46 type-check/validate de plugin, analyses de transcripts réécrites en Python à chaque fois, mesures RAM/CPU (larp), sauvegardes avant modif.
→ 8 scripts dans ~/.claude/econome/outils (listés dans INDEX.md, donc injectés à chaque session) : attendre.mjs, relancer.mjs, parcours.mjs,
zoom.py, verif-plugin.mjs, point-retour.mjs, transcripts.mjs, sante-pc.ps1 — tous testés.
Le coach les propose au bon moment : sleep → attendre ; kill + relance → relancer ; script sur .jsonl → transcripts ; 3 images lues → regarder/zoom/parcours ; 6 appels playwright → parcours.
