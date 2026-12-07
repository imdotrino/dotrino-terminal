/**
 * own.js — LO QUE ESTA MÁQUINA LE MANDA A TUS OTROS APARATOS, Y LO QUE ELLOS LE CONTESTAN.
 *
 * Para qué (dueño, 2026-12-04): que lo que corre en una consola —Claude, un script— le mande al
 * teléfono un texto, un audio o un vídeo (`dotrino-terminal send`), y lea lo que el dueño le
 * conteste desde el messenger (`dotrino-terminal inbox`). El protocolo y quién es quién son de
 * `@dotrino/remote-agent` (`sendOwn`, `onOwnMessage`): aquí solo se lee el archivo, se guarda lo
 * que llega y se le contesta a la ventana.
 *
 * La bandeja vive en MEMORIA: se pierde al reiniciar el agente. Los archivos que llegan se
 * guardan en `<perfil>/inbox/` (solo para el usuario) y se borran solos a los 7 días, como las
 * imágenes de `uploads.js`: quien llega a esa carpeta ya tiene una shell en la máquina.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/** Lo que se recuerda de la bandeja. */
export const INBOX_MAX = 200
/** Lo que se guarda un archivo recibido. */
export const INBOX_KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** @type {(code: string, message: string) => Error & { code: string }} */
const fail = (code, message) => Object.assign(new Error(message), { code })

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
 * @typedef {{ id: string, from: string, device: string | null, text: string, ts: number, file: { name: string, mime: string, size: number, path: string } | null, re: string | null }} InboxEntry
 */

/**
 * La bandeja de esta máquina.
 * @param {string} dir  donde se guardan los archivos que llegan
 */
export function makeInbox (dir) {
  /** @type {InboxEntry[]} */
  const list = []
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
    const e = { id: m.id, from: m.from, device: m.label, text: m.text, ts: m.ts, file, re: m.re ?? null }
    list.push(e)
    if (list.length > INBOX_MAX) list.splice(0, list.length - INBOX_MAX)
    for (const w of waiters) { try { w(e) } catch (_) {} }
    return e
  }

  /**
   * Lo que llegó después de `since` (id de una entrada, o una fecha en ms). Con `waitMs` y nada
   * nuevo, espera a lo siguiente que llegue o a que pase el tiempo.
   * @param {{ since?: string | number | null, waitMs?: number }} [q]
   * @returns {Promise<InboxEntry[]>}
   */
  const read = async ({ since = null, waitMs = 0 } = {}) => {
    const after = () => {
      if (since == null || since === '') return list.slice()
      const i = list.findIndex((e) => e.id === since)
      if (i >= 0) return list.slice(i + 1)
      const ts = Number(since)
      return Number.isFinite(ts) ? list.filter((e) => e.ts > ts) : list.slice()
    }
    const now = after()
    if (now.length || !waitMs) return now
    return new Promise((resolve) => {
      /** @param {InboxEntry} e */
      const w = (e) => { clearTimeout(timer); waiters.delete(w); resolve([e]) }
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

  return { add, read, ack, acked }
}

/** Cuántos mensajes mandados se recuerdan para saber a qué consola va su respuesta. */
export const REPLIES_MAX = 500
/** Lo que se espera entre el texto y el Enter: si llegan juntos, la consola los toma por un pegado. */
export const ENTER_DELAY_MS = 150

/**
 * A QUÉ CONSOLA VA UNA RESPUESTA (dueño, 2026-12-06: «que pueda responderle en el messenger y que
 * el terminal sepa coherentemente a qué sesión va la respuesta»). `dotrino-terminal send` corre
 * dentro de una consola y dice cuál (`DOTRINO_TERMINAL_CONSOLE`); aquí se apunta qué consola mandó
 * cada `mid`. Lo que el dueño contesta con «Responder» trae `re: <mid>`, y va a ESA consola, escrito
 * como si lo hubiera tecleado él. En memoria, como la bandeja: al reiniciar el agente las consolas
 * también se cierran.
 */
export function makeReplies () {
  /** @type {Map<string, { console: string, said: string }>} */
  const byMid = new Map()
  /** @param {string} mid @param {string} consoleId @param {string} [said] lo que decía el mensaje (su texto, o el nombre del archivo) */
  const remember = (mid, consoleId, said = '') => {
    byMid.set(mid, { console: consoleId, said })
    if (byMid.size > REPLIES_MAX) byMid.delete(/** @type {string} */ (byMid.keys().next().value))
  }
  /** @param {string} mid @returns {string | null} */
  const consoleOf = (mid) => byMid.get(mid)?.console ?? null
  /** @param {string} mid @returns {string} lo que decía ese mensaje ('' si no se sabe) */
  const saidOf = (mid) => byMid.get(mid)?.said ?? ''
  return { remember, consoleOf, saidOf }
}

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
