const { contextBridge, ipcRenderer } = require('electron');

// レンダラに渡すのはこれだけ。UI は http://127.0.0.1:PORT/ui/ を
// 普通のブラウザで開いても動く必要があるので、無くても壊れない形にする。
contextBridge.exposeInMainWorld('overlay', {
  // 操作要素の上に来たときだけクリックを受け取る。バーは既定でクリック透過
  setInteractive: (on) => ipcRenderer.send('overlay:interactive', !!on),
});
