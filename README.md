# Barre Claude

Claude Code au clavier **et à la voix**, sur Windows, en un raccourci.

- **Ctrl + Espace** : un logo Claude animé et une barre de saisie apparaissent en bas de l'écran.
- Claude répond **à voix haute** (voix françaises naturelles, au choix). Le texte s'affiche en fondu, au rythme de la voix.
- Le bouton 🧠 montre son raisonnement et ses actions en direct.
- Livrée avec deux plugins Claude Code :
  - **econome** : économise les tokens (cartes du code, choix automatique du modèle et de l'effort, compaction) ;
  - **pilote** : Claude peut voir l'écran et utiliser la souris et le clavier (arrêt d'urgence : souris dans le coin haut-gauche).

## Installation

1. Il faut [Claude Code](https://claude.com/claude-code) (extension VS Code ou CLI) connecté à ton compte, et [Python 3](https://www.python.org/downloads/) pour la voix.
2. Télécharge **Barre-Claude-Setup-x.y.z.exe** dans les [Releases](../../releases) et lance-le.

Au premier démarrage, l'app installe toute seule la voix (`edge-tts`) et les plugins **econome** et **pilote** (s'ils ne sont pas déjà là), puis se lance avec Windows.

Plugins seuls, sans l'app :

```
claude plugin marketplace add <ce dépôt>
claude plugin install econome@claude-barre
claude plugin install pilote@claude-barre
```

## Développement

```
npm install
npm start                                            # lance la barre
powershell -File scripts/sync-plugins.ps1            # recopie les plugins depuis ~/.claude/mes-plugins
npm run dist                                         # construit l'installeur dans dist/
```
