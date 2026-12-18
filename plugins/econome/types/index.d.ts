export type GenrePopup = 'lecon' | 'compact' | 'clear' | 'modele' | 'carnet' | 'lecons' | 'copilote'

// une petite carte affichée au-dessus de la zone de saisie, quelques secondes
export type Popup = { id: number; genre: GenrePopup; titre: string; texte: string; avant?: number; apres?: number }

declare module 'claude-code' {
  interface PluginState {
    econome: { popup: Popup | null }
  }
}
