/**
 * own.js — LO QUE ESTA MÁQUINA LE MANDA A TUS OTROS APARATOS, Y LO QUE ELLOS LE CONTESTAN.
 *
 * Para qué (dueño, 2026-12-04): que lo que corre en una consola —Claude, un script— le mande al
 * teléfono un texto, un audio o un vídeo (`dotrino-terminal send`), y lea lo que el dueño le
 * conteste desde el messenger (`dotrino-terminal inbox`). El protocolo y quién es quién son de
 * `@dotrino/remote-agent` (`sendOwn`, `onOwnMessage`): aquí solo se lee el archivo, se guarda lo
 * que llega y se le contesta a la ventana.
 *
 * La bandeja y a qué contesta cada cosa van en disco, CIFRADAS (dueño, 2026-12-22: reiniciar el
 * agente la vaciaba, y un «aprobado» no decía de qué). Los archivos que llegan se guardan en `<perfil>/inbox/` (solo para el usuario) y se borran solos a los 7 días, como las
 * imágenes de `uploads.js`: quien llega a esa carpeta ya tiene una shell en la máquina.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { atRestFor } from '@dotrino/vault/atrest'

/** Lo que se recuerda de la bandeja. */
export const INBOX_MAX = 200
/** Lo que se guarda un archivo recibido. */
export const INBOX_KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** @type {(code: string, message: string) => Error & { code: string }} */
const fail = (code, message) => Object.assign(new Error(message), { code })

/**
 * Una lista en un archivo cifrado de la carpeta del agente (la de su `atrest.salt`).
 * @template T
 * @param {string} dir @param {string} name
 * @returns {ListStore<T>}
 */
export function listStore (dir, name) {
  const box = atRestFor(dir)
  const file = path.join(dir, name)
  return {
    load () {
      let text
      try { text = fs.readFileSync(file, 'utf8') } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return []
        throw e
      }
      return JSON.parse(box.decrypt(text))
    },
    save (list) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(file + '.tmp', box.encrypt(JSON.stringify(list)), { mode: 0o600 })
      fs.renameSync(file + '.tmp', file)
    }
  }
}
/** @template T @typedef {{ load: () => T[], save: (list: T[]) => void }} ListStore */

/** El tipo de un archivo por su extensión: lo que el messenger necesita para enseñarlo. */
const MIME = /** @type {Record<string, string>} */ ({
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', flac: 'audio/flac', weba: 'audio/webm',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json', zip: 'application/zip'
})

/** @param {string} file @returns {string} */
export const mimeOf = (file) => MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream'

/**
 * Un nombre que se puede guardar: sin rutas ni caracteres de control.
 * @param {unknown} name
 */
export function cleanName (name) {
  const base = String(name || '').split(/[\\/]/).pop() || ''
  // eslint-disable-next-line no-control-regex
  const n = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120)
  return n && n !== '.' && n !== '..' ? n : 'archivo'
}

/**
 * Lee el archivo que se va a mandar. Solo archivos normales. El tamaño no se mira aquí: el tope
 * es del camino, y lo pone `@dotrino/proxy-client` al mandar (8 MB si espera en la cola, 25 MB
 * por el proxio en vivo, sin tope por el canal directo).
 * @param {string} file ruta absoluta
 * @param {string | null} [mime]
 */
export function readForSend (file, mime = null) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw fail('bad-path', 'send: the file path must be absolute')
  let st
  try { st = fs.statSync(file) } catch (e) { throw fail('no-file', `send: ${file}: ${/** @type {Error} */ (e).message}`) }
  if (!st.isFile()) throw fail('not-file', `send: ${file} is not a regular file`)
  if (st.size === 0) throw fail('empty-file', `send: ${file} is empty`)
  return { name: cleanName(path.basename(file)), mime: mime || mimeOf(file), data: new Uint8Array(fs.readFileSync(file)) }
}

/** @param {string} dir */
export function pruneInbox (dir, now = Date.now()) {
  let names
  try { names = fs.readdirSync(dir) } catch (e) { if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return; throw e }
  for (const name of names) {
    const file = path.join(dir, name)
    try { if (now - fs.statSync(file).mtimeMs > INBOX_KEEP_MS) fs.rmSync(file) } catch (e) {
      console.error('[terminal-agent] could not remove an old inbox file', file, '-', /** @type {Error} */ (e).message)
    }
  }
}

/**
 * @typedef {{ id: string, from: string, device: string | null, text: string, ts: number, file: { name: string, mime: string, size: number, path: string } | null, re: string | null, about: string | null, chat: string | null, read: boolean }} InboxEntry
 * `about`: lo que decía el mensaje al que contesta (`re`); `chat`: el título del subchat donde lo escribió.
 */

/**
 * La bandeja de esta máquina.
 * @param {string} dir  donde se guardan los archivos que llegan
 * @param {{ store?: ListStore<InboxEntry> | null, saidOf?: (mid: string) => string }} [opts]
 *   `store`: dónde se guarda la lista; sin él, solo en memoria. `saidOf`: lo que decía un mensaje mandado.
 */
export function makeInbox (dir, { store = null, saidOf = () => '' } = {}) {
  /** @type {InboxEntry[]} */
  const list = store ? store.load() : []
  const save = () => store?.save(list)
  /** @type {Set<(e: InboxEntry) => void>} */
  const waiters = new Set()
  /** Acuses de lo que se mandó: id → aparatos que lo recibieron. */
  /** @type {Map<string, Set<string>>} */
  const acks = new Map()
  let pruned = 0

  /**
   * Lo que llega de un aparato (lo entrega `onOwnMessage` de remote-agent, ya autenticado).
   * @param {import('@dotrino/remote-agent/agent').OwnMessage} m
   */
  const add = (m) => {
    if (list.some((e) => e.id === m.id)) return     // cola + en vivo: una vez basta
    /** @type {InboxEntry['file']} */
    let file = null
    if (m.file) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (Date.now() - pruned > 60 * 60 * 1000) { pruned = Date.now(); pruneInbox(dir) }
      const where = path.join(dir, `${crypto.randomBytes(4).toString('hex')}-${cleanName(m.file.name)}`)
      fs.writeFileSync(where, m.file.data, { mode: 0o600 })
      file = { name: cleanName(m.file.name), mime: m.file.mime, size: m.file.data.length, path: where }
    }
    /** @type {InboxEntry} */
    const e = { id: m.id, from: m.from, device: m.label, text: m.text, ts: m.ts, file, re: m.re ?? null, about: (m.re && saidOf(m.re)) || null, chat: m.chat?.title ?? null, read: false }
    list.push(e)
    if (list.length > INBOX_MAX) list.splice(0, list.length - INBOX_MAX)
    save()
    for (const w of waiters) { try { w(e) } catch (_) {} }
    return e
  }

  /** Lo entrega como estaba y lo deja leído. @param {InboxEntry[]} got @returns {InboxEntry[]} */
  const take = (got) => {
    const out = got.map((e) => ({ ...e }))
    if (got.some((e) => !e.read)) { for (const e of got) e.read = true; save() }
    return out
  }
  /** Ya se entregó por otro lado (se tecleó en su consola). @param {string} id */
  const markRead = (id) => { const e = list.find((x) => x.id === id); if (e && !e.read) { e.read = true; save() } }

  /**
   * Lo que llegó después de `since` (id de una entrada, o una fecha en ms). Con `waitMs` y nada
   * nuevo, espera a lo siguiente que llegue o a que pase el tiempo. `unread`: solo lo que nadie ha
   * leído. Lo que se devuelve queda como leído; en la respuesta, `read` dice cómo estaba.
   * @param {{ since?: string | number | null, waitMs?: number, unread?: boolean }} [q]
   * @returns {Promise<InboxEntry[]>}
   */
  const read = async ({ since = null, waitMs = 0, unread = false } = {}) => {
    const after = () => unread ? from().filter((e) => !e.read) : from()
    const from = () => {
      if (since == null || since === '') return list.slice()
      const i = list.findIndex((e) => e.id === since)
      if (i >= 0) return list.slice(i + 1)
      const ts = Number(since)
      return Number.isFinite(ts) ? list.filter((e) => e.ts > ts) : list.slice()
    }
    const now = after()
    if (now.length || !waitMs) return take(now)
    return new Promise((resolve) => {
      /** @param {InboxEntry} e */
      const w = (e) => { clearTimeout(timer); waiters.delete(w); resolve(take([e])) }
      const timer = setTimeout(() => { waiters.delete(w); resolve([]) }, Math.min(waitMs, 60 * 60 * 1000))
      waiters.add(w)
    })
  }

  /** @param {string} id @param {string} from */
  const ack = (id, from) => {
    const s = acks.get(id) || new Set()
    s.add(from)
    acks.set(id, s)
    if (acks.size > 500) acks.delete(/** @type {string} */ (acks.keys().next().value))
  }
  /** @param {string} id */
  const acked = (id) => [...(acks.get(id) || [])]

  return { add, read, markRead, ack, acked }
}

/** Cuántos mensajes mandados se recuerdan para saber a qué consola va su respuesta. */
export const REPLIES_MAX = 500
/** Cuánto se guarda de lo que decía cada uno. */
export const SAID_MAX = 1000
/** Lo que se espera entre el texto y el Enter: si llegan juntos, la consola los toma por un pegado. */
export const ENTER_DELAY_MS = 150

/**
 * A QUÉ CONSOLA VA UNA RESPUESTA (dueño, 2026-12-06: «que pueda responderle en el messenger y que
 * el terminal sepa coherentemente a qué sesión va la respuesta»). `dotrino-terminal send` corre
 * dentro de una consola y dice cuál (`DOTRINO_TERMINAL_CONSOLE`); aquí se apunta qué consola mandó
 * cada `mid`. Lo que el dueño contesta con «Responder» trae `re: <mid>`, y va a ESA consola, escrito
 * como si lo hubiera tecleado él. Lo que salió de fuera de una consola se apunta sin consola: su
 * respuesta va a la bandeja diciendo a qué contesta. En disco, como la bandeja: las consolas se
 * cierran al reiniciar el agente, pero la respuesta a algo de antes tiene que decir de qué habla.
 * @param {ListStore<[string, { console: string | null, said: string }]> | null} [store]
 */
export function makeReplies (store = null) {
  /** @type {Map<string, { console: string | null, said: string }>} */
  const byMid = new Map(store ? store.load() : [])
  /** @param {string} mid @param {string | null} consoleId @param {string} [said] lo que decía el mensaje (su texto, o el nombre del archivo) */
  const remember = (mid, consoleId, said = '') => {
    byMid.set(mid, { console: consoleId, said: said.slice(0, SAID_MAX) })
    if (byMid.size > REPLIES_MAX) byMid.delete(/** @type {string} */ (byMid.keys().next().value))
    store?.save([...byMid])
  }
  /** @param {string} mid @returns {string | null} */
  const consoleOf = (mid) => byMid.get(mid)?.console ?? null
  /** @param {string} mid @returns {string} lo que decía ese mensaje ('' si no se sabe) */
  const saidOf = (mid) => byMid.get(mid)?.said ?? ''
  return { remember, consoleOf, saidOf }
}

/**
 * EL SUBCHAT DE CADA QUIEN en el messenger: el de una consola, por su id (el título puede cambiar y
 * sigue siendo el mismo hilo); el de quien manda desde fuera, por el nombre que le dio.
 * @typedef {{ id: string, title: string }} Chat
 */
const CONSOLE_CHAT = 'console:'
/** @param {{ id: string, n: number, subject: string, title: string }} c @returns {Chat} */
export const consoleChat = (c) => ({ id: CONSOLE_CHAT + c.id, title: c.subject || c.title || `#${c.n}` })
/** @param {string} title @returns {Chat} */
export const namedChat = (title) => ({ id: 'named:' + crypto.createHash('sha256').update(title.trim().toLowerCase()).digest('hex').slice(0, 32), title: title.trim() })
/** La consola de un subchat; null si no es de una. @param {{ id: string } | null | undefined} chat @returns {string | null} */
export const consoleOfChat = (chat) => chat?.id.startsWith(CONSOLE_CHAT) ? chat.id.slice(CONSOLE_CHAT.length) : null

/** Hasta cuánto de lo citado se escribe: lo justo para saber a qué se contesta. */
export const QUOTE_MAX = 300

/** @param {string} t @returns {string} en una línea: un salto de línea mandaría la respuesta a medias */
const oneLine = (t) => t.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/ {2,}/g, ' ').trim()

/**
 * Lo que se teclea en la consola por una respuesta: una línea, con la ruta del archivo si trajo
 * uno. Y DELANTE, A QUÉ CONTESTA (dueño, 2026-12-06: «si respondo un mensaje viejo la IA no va a
 * tener idea de qué hablo»): `[Respuesta a «…»]`, con lo que decía el mensaje citado.
 * @param {{ text: string, file: { path: string } | null }} e @param {string} [said] @returns {string}
 */
export function replyLine (e, said = '') {
  const text = oneLine(e.text)
  const body = [text, e.file ? `[archivo: ${e.file.path}]` : ''].filter(Boolean).join(' ')
  if (!body) return ''
  const q = oneLine(said)
  return q ? `[Respuesta a «${q.length > QUOTE_MAX ? q.slice(0, QUOTE_MAX) + '…' : q}»] ${body}` : body
}
