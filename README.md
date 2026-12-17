# Hey Claude

Claude Code au clavier **et à la voix**, sur Windows, en un raccourci.

- **Ctrl + Espace** : un logo Claude animé et une barre de saisie apparaissent en bas de l'écran.
- Claude répond **à voix haute** avec une voix naturelle (voix neuronales Microsoft Edge, rien à installer), et le texte s'affiche en fondu, au rythme de la voix.
- Glisse un fichier dans la barre, ou colle une image (Ctrl + V) : il est joint à ta demande.
- Barre fermée pendant que Claude travaille ? Une notification arrive quand il a fini (clic = la barre se rouvre).
- Le bouton 🧠 montre son raisonnement et ses actions en direct.
- Depuis le téléphone : la web app mobile pilote Hey Claude à distance.
- Livrée avec deux plugins Claude Code :
  - **econome** : économise les tokens (cartes du code, choix automatique du modèle et de l'effort, compaction) ;
  - **pilote** : Claude peut voir l'écran et utiliser la souris et le clavier (arrêt d'urgence : souris dans le coin haut-gauche).

## Installation

Télécharge **Hey Claude_x.y.z_x64-setup.exe** dans les [Releases](../../releases) et lance-le. C'est tout.

Au premier démarrage :

1. si Claude Code n'est pas sur le PC, Hey Claude l'installe tout seul (installeur officiel, **pas besoin de VS Code**) ;
2. une carte « Connecte ton compte Claude » apparaît : un clic, la page de connexion Claude s'ouvre dans ton navigateur (Chrome…), tu te connectes, tu cliques sur « Autoriser », et c'est prêt ;
3. les plugins **econome** et **pilote** s'installent, et Hey Claude se lance avec Windows.

La version 2 remplace l'ancienne version Electron : ses réglages, son historique et le code du téléphone sont gardés.

Plugins seuls, sans l'app :

```
claude plugin marketplace add <ce dépôt>
claude plugin install econome@claude-barre
claude plugin install pilote@claude-barre
```

## Développement (version 2, Rust + Tauri, dossier `rust/`)

```
cd rust
cargo tauri dev        # ou : npx @tauri-apps/cli@2 dev
cargo tauri build      # installeur dans rust/target/release/bundle/nsis/
cargo test             # jeton de la voix, etc.
```

`powershell -File scripts/sync-plugins.ps1` recopie les plugins depuis ~/.claude/mes-plugins.
L'ancienne version Electron (main.js, distant.js) reste à la racine pour référence.
