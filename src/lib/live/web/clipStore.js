// ═══════════════════════════════════════════════════════════
//  clipStore.js  –  the saved quick lines, kept in this browser
//
//  "Okay sir", "Yes sir, बोलिए" …: LiveClips (voice.js) makes each one once
//  with the chosen voice and replays it for free. The core reads clips
//  synchronously, so they live in memory (MemoryClipStore); this keeps them
//  in IndexedDB too (database nandi-live, store clips, key = the core's path
//  <voice>/<model>/<key>_<n>_<text hash>.pcm), so a reload doesn't pay for them
//  again; a clip whose line changed in the pack is deleted once it is remade.
//  load() before Live starts. Without IndexedDB (or when it fails) the clips
//  are made again in the next session: Live itself never stops for this.
// ═══════════════════════════════════════════════════════════

import { MemoryClipStore } from '../voice.js'

const DB = 'nandi-live'
const STORE = 'clips'

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

export class SavedClips extends MemoryClipStore {
  constructor({ indexedDB = globalThis.indexedDB, onError = (e) => console.warn('[live] clips:', e) } = {}) {
    super()
    this.idb = indexedDB || null
    this.onError = onError
    this.db = null
  }

  async open() {
    if (this.db || !this.idb) return this.db
    const r = this.idb.open(DB, 1)
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE)
    }
    this.db = await req(r)
    return this.db
  }

  /** Reads every saved clip into memory. Never rejects. */
  async load() {
    try {
      const db = await this.open()
      if (!db) return 0
      const tx = db.transaction(STORE, 'readonly')
      const store = tx.objectStore(STORE)
      const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())])
      let n = 0
      keys.forEach((k, i) => {
        const v = values[i]
        if (typeof k === 'string' && v instanceof Int16Array) {
          this.map.set(k, v)
          n++
        }
      })
      return n
    } catch (e) {
      this.onError(e)
      return 0
    }
  }

  set(path, pcm) {
    super.set(path, pcm)
    this.write(store => store.put(pcm, path))
  }

  delete(path) {
    super.delete(path)
    this.write(store => store.delete(path))
  }

  write(change) {
    if (!this.idb) return
    this.open()
      .then((db) => {
        if (!db) return undefined
        const tx = db.transaction(STORE, 'readwrite')
        change(tx.objectStore(STORE))
        return new Promise((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error)
        })
      })
      .catch(e => this.onError(e))
  }
}
