const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('barre', {
  taille: h => ipcRenderer.send('taille', h),
  demander: t => ipcRenderer.send('demander', t),
  arreter: () => ipcRenderer.send('arreter'),
  nouvelle: () => ipcRenderer.send('nouvelle'),
  cacher: () => ipcRenderer.send('cacher'),
  parle: v => ipcRenderer.send('parle', v),
  dictee: () => ipcRenderer.send('dictee'),
  icone: url => ipcRenderer.send('icone', url),
  voix: t => ipcRenderer.invoke('voix', t),
  config: () => ipcRenderer.invoke('config'),
  essaiVoix: id => ipcRenderer.invoke('voix-essai', id),
  choisirVoix: id => ipcRenderer.send('voix-choisir', id),
  voixActive: v => ipcRenderer.send('voix-active', v),
  memoriser: e => ipcRenderer.send('memoriser', e),
  demande: q => ipcRenderer.send('demande', q),
  historique: () => ipcRenderer.invoke('historique'),
  conversation: cle => ipcRenderer.invoke('conversation', cle),
  ouvrirCapture: f => ipcRenderer.send('ouvrir-capture', f),
  log: t => ipcRenderer.send('log', t),
  sur: (canal, f) => ipcRenderer.on(canal, (_, m) => f(m)),
})
