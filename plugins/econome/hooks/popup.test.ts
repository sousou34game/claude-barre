import { expect, test } from 'claude-code/testing'

const BANDE = {
  plugin: 'econome',
  component: 'AbovePrompt',
  requestId: 'econome-popup',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 80 },
} as const

test('la carte de compaction s’affiche avec sa barre, sur chaque surface', async ($, on) => {
  on('state.get', () => ({
    value: { value: { id: 1, genre: 'compact', titre: 'Contexte résumé en pyramide', texte: '312k → 48k tokens', avant: 312000, apres: 48000 }, version: 1 },
  }))
  for (const surface of ['terminal', 'vscode', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BANDE, surface })
    expect((await ui.find({ type: 'Text', text: /Contexte résumé/ }))?.text).toBe('🗜️ Contexte résumé en pyramide')
    expect((await ui.find({ type: 'Text', text: /312k/ }))?.text).toBe('312k → 48k tokens')
    // la barre avant → après (Progress, dessinée en boîtes sur le terminal)
    expect(JSON.stringify(await ui.drawn())).toMatch(/312k → 48\.0k/)
    await ui.unmount()
  }
})

test('sans popup, rien n’est dessiné par econome', async ($, on) => {
  on('state.get', () => ({ value: { value: null, version: 1 } }))
  const ui = await $.ui.mount({ ...BANDE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /Leçon|Contexte/ })).toBeFalsy()
  await ui.unmount()
})
