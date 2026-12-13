# Hey Claude

Claude Code au clavier **et à la voix**, sur Windows, en un raccourci.

- **Ctrl + Espace** : un logo Claude animé et une barre de saisie apparaissent en bas de l'écran.
- Claude répond **à voix haute** avec des **voix naturelles locales** (Qwen3-TTS sur ta carte graphique NVIDIA : Malik, Hugo, Antoine, Léa, Camille, Jade), en flux : la voix démarre ~1 s après le texte. Sans carte NVIDIA : voix edge-tts. Le texte s'affiche en fondu, au rythme de la voix.
- Glisse un fichier dans la barre, ou colle une image (Ctrl + V) : il est joint à ta demande.
- Barre fermée pendant que Claude travaille ? Une notification arrive quand il a fini (clic = la barre se rouvre).
- Le bouton 🧠 montre son raisonnement et ses actions en direct.
- Livrée avec deux plugins Claude Code :
  - **econome** : économise les tokens (cartes du code, choix automatique du modèle et de l'effort, compaction) ;
  - **pilote** : Claude peut voir l'écran et utiliser la souris et le clavier (arrêt d'urgence : souris dans le coin haut-gauche).

## Installation

1. Il faut [Claude Code](https://claude.com/claude-code) (extension VS Code ou CLI) connecté à ton compte, et [Python 3](https://www.python.org/downloads/) pour la voix.
2. Télécharge **Hey-Claude-Setup-x.y.z.exe** dans les [Releases](../../releases) et lance-le.

Au premier démarrage, l'app installe toute seule la voix (`edge-tts`, puis en fond les voix naturelles si tu as une carte NVIDIA : ~4 Go, désactivables dans le menu de l'icône) et les plugins **econome** et **pilote** (s'ils ne sont pas déjà là), puis se lance avec Windows.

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
