/**
 * @dotrino/terminal-agent — abre una shell real (PTY) SOLO para aparatos de tu cuenta.
 *
 * Lo común (enrolarse con la bóveda, handshake contra el ACTA, canal cifrado por sesión,
 * revocación, renovación del papel, auditoría) lo hace `@dotrino/remote-agent`: este
 * paquete solo sabe de PTY. Antes lo hacía todo a mano (su propio enrolamiento, su propio
 * cifrado) y por eso se quedó atrás: con la bóveda actual no podía ni emparejarse.
 *
 * Las shells son CONSOLAS que viven aparte de las sesiones (consoles.js): cerrar o recargar
 * el navegador solo las suelta, y cualquier aparato de la cuenta puede volver a ellas.
 *
 * Payloads de dominio (van cifrados dentro de la sesión, el proxio no los ve):
 *   cliente → agente: { type:'list' } · { type:'open', cols, rows, cwd?, tag? } ·
 *                     { type:'attach', id, cols, rows, keep? } · { type:'detach' } ·
 *                     { type:'input', data } · { type:'resize', cols, rows } · { type:'take' } ·
 *                     { type:'close', alone? } (mata la consola enganchada; con `alone`, solo si
 *                       ninguna otra pantalla la mira, y si no la suelta) · { type:'kill', id } ·
 *                     { type:'move', id, before? } (el orden del panel; contesta con `consoles`) ·
 *                     { type:'note', id?, text?, task? } (de qué va una consola: `text` es la nota de
 *                       la persona y `task` la tarea que pone el programa; sin `id`, la enganchada;
 *                       sin ninguno de los dos, solo lee; contesta con `noted`) ·
 *                     { type:'unlock', code } (la clave de la máquina, si tiene: access.js) ·
 *                     { type:'file', up, seq, data, last? } (una imagen, en trozos base64 y en
 *                       orden; cada trozo se acusa con `filed`, y el último trae la `path` donde
 *                       quedó en esta máquina: uploads.js) ·
 *                     { type:'fetch', id, path, seq } (un trozo de un archivo de esta máquina, para
 *                       abrirlo en el aparato; una ruta relativa cuelga de la carpeta de la consola
 *                       enganchada: downloads.js) ·
 *                     { type:'run', rid, cmd, cwd? } (una orden suelta, sin consola: run.js) ·
 *                     { type:'run-kill', rid } (la para)
 *   agente → cliente: { type:'consoles', list } · { type:'attached', id, fresh } ·
 *                     { type:'replay', id, data, last } · { type:'out', id, data } ·
 *                     { type:'exit', code, closedBy? } · { type:'fail', code, message, retryMs? } ·
 *                     { type:'unlocked' } · { type:'noted', console } ·
 *                     { type:'filed', up, seq, path? } ·
 *                     { type:'fetched', id, seq, path, name, size, mtime, data, last? } ·
 *                     { type:'run-out', rid, stream:'out'|'err', data (base64) } ·
 *                     { type:'run-exit', rid, code, signal?, error? }
 *
 * Con clave puesta, una sesión remota que no la ha escrito recibe `fail` con `code:'locked'`
 * a todo lo que pida; tras `unlock` vale para esa conexión. `bad-code` y `wait` traen
 * `retryMs` cuando toca esperar.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { startRemoteAgent } from '@dotrino/remote-agent/agent'
import { serveVaultRequest } from '@dotrino/remote-agent/own-profile'
import { makeInbox, makeReplies, listStore, consoleChat, namedChat, consoleOfChat, readForSend, replyLine, ENTER_DELAY_MS } from './own.js'
import { openLink } from '@dotrino/remote-agent/link'
import { dataDir, loadLink, LABEL } from './link.js'
import { listTransports, netReport } from '@dotrino/proxy-client'
import { shortId } from './far.js'
import { ConsoleHub, pieces, isTyped, cwdOf } from './consoles.js'
import { listenLocal } from './local.js'
import { makeGate, makeLock } from './access.js'
import { makeFar } from './far.js'
import { makeUploads } from './uploads.js'
import { readPiece } from './downloads.js'
import { startRun, defaultShell } from './run.js'

const require = createRequire(import.meta.url)
/** @type {{ version: string }} */
const { version: VERSION } = require('./package.json')

/** @typedef {import('./types/agent.js').Viewer} Viewer */
/** @typedef {import('./types/agent.js').SessionLike} SessionLike */
/** @typedef {ReturnType<typeof makeFar>} Far */

/** Cuánto se espera al canal directo antes de mandar el historial por el proxio. */
export const HISTORY_WAIT_MS = 8000

export { LABEL }

/**
 * Cuánto dura sin mensajes una sesión de otro aparato (una ventana en otra máquina, el
 * teléfono). Una consola quieta no manda nada, y con los 30 min del pilar la ventana se
 * perdía a media tarea (dueño, 2026-11-04: «al menos debería intentar estar abierta una hora»).
 */
export const SESSION_IDLE_MS = 60 * 60_000

/** Cada cuánto mira un agente sin enlazar si ya lo enlazaron. */
export const LINK_POLL_MS = 2000
/** Cada cuánto se reintenta la parte remota cuando no pudo arrancar (sin red, proxio caído). */
const REMOTE_RETRY_MS = 15_000

/** @returns {typeof import('node-pty')} */
export function loadPty () {
  // node-pty (Microsoft, el de VS Code) ≥ 1.2 trae los binarios DENTRO del paquete para Linux,
  // macOS y Windows: no compila ni descarga nada al instalarse (funciona con ignore-scripts).
  // Antes: @homebridge/node-pty-prebuilt-multiarch, que los bajaba al instalar con
  // prebuild-install, abandonado (npm avisaba «deprecated»).
  try { return require('node-pty') } catch (e) {
    throw new Error('PTY module missing. Reinstall the agent: `npx @dotrino/terminal-agent` (' + /** @type {Thrown} */ (e).message + ')')
  }
}

/** @param {unknown} p */
const isDir = (p) => {
  try { return typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isDirectory() } catch (_) { return false }
}

/**
 * Las consolas de este agente, sobre el PTY. Exportada para las pruebas.
 * @param {typeof import('node-pty')} pty
 * @param {{ shell?: string, quietMs?: number, dir?: string }} [opts]
 */
export function makeHub (pty, opts = {}) {
  const shell = opts.shell || defaultShell()
  return new ConsoleHub({
    ...(opts.quietMs ? { quietMs: opts.quietMs } : {}),
    spawn: ({ cols, rows, cwd, id }) => pty.spawn(shell, [], {
      name: 'xterm-256color', cols, rows,
      cwd: cwd || os.homedir(),
      // La carpeta del perfil viaja a la shell: `dotrino-terminal rename` sabe así si corre
      // dentro del mismo perfil que renombra (y que parar su agente cerraría su consola).
      // El id de la consola también: `dotrino-terminal note` sabe así cuál es la suya.
      env: { ...process.env, TERM: 'xterm-256color', DOTRINO_TERMINAL_CONSOLE: id, ...(opts.dir ? { DOTRINO_TERMINAL_PROFILE_DIR: opts.dir } : {}) }
    })
  })
}

/**
 * Atiende una sesión: la cifrada de un aparato remoto, o la de una ventana de esta máquina
 * (`local.js`, por el socket). Una sesión mira UNA consola a la vez.
 *
 * Al irse la sesión, la consola se SUELTA, siempre: cerrar una ventana nunca cierra una consola
 * (dueño, 2026-10-08), tampoco la que esa ventana abrió. Se cierra con `close`/`kill` o saliendo
 * de su shell.
 *
 * Tamaño con varios mirando: lo decide quien lo FIJÓ (`pin`, el ⤢ de la app o el teléfono) y, si
 * nadie, el último que se enganchó. Solo esa pantalla lo cambia (sus `resize` se siguen: girar el
 * teléfono, redimensionar la ventana). Escribir o dar foco no cambia nada.
 * Exportada para las pruebas.
 *
 * @param {SessionLike} session
 * @param {ConsoleHub} hub
 * @param {{ origin?: 'local'|'remote', gate?: ReturnType<typeof makeGate> | null, uploadsDir?: string | null }} [opts]
 *   `gate`: la clave de la máquina (access.js). Solo se le pide a las sesiones remotas.
 *   `uploadsDir`: dónde se guardan las imágenes que manda esta sesión (uploads.js). Sin ella,
 *   mandar una imagen falla con `no-uploads`.
 */
export function serveSession (session, hub, { origin = 'remote', gate = null, uploadsDir = null } = {}) {
  /** @type {import('./consoles.js').Console | null} */
  let current = null
  const uploads = uploadsDir ? makeUploads(uploadsDir) : null
  let size = { cols: 80, rows: 24 }
  /** @type {Viewer} */
  const viewer = {
    origin,
    device: session.device || null,
    // Con el `id` de la consola: lo que llega tarde de una consola que ya se dejó, el cliente lo tira.
    // En trozos que quepan en el canal directo (`pieces`): un `cat` largo llega de golpe en 64 KB.
    onOut: (data) => { const id = current ? current.id : null; for (const d of pieces(data)) session.send({ type: 'out', id, data: d }) },
    // `closedBy: 'other'`: la cerró otra pantalla (no esta, ni la shell por su cuenta).
    onExit: (code, why) => { current = null; session.send({ type: 'exit', code, ...(why?.byOther ? { closedBy: 'other' } : {}) }) },
    onMeta: (info) => { session.send({ type: 'meta', console: info }) }
  }
  const release = () => { if (current) { current.detach(viewer); current = null } }
  /** Las órdenes sueltas de esta sesión en marcha (run.js), por su `rid`. */
  /** @type {Map<string, { kill: () => void }>} */
  const runs = new Map()
  /** @type {(code: string, message: string, extra?: object) => unknown} */
  const fail = (code, message, extra = {}) => session.send({ type: 'fail', code, message, ...extra })
  // La clave de la máquina (`@dotrino/remote-agent/access`): una vez escrita vale para ESTA
  // conexión. Solo la piden las sesiones remotas; no saber si hay clave = no pasa.
  const lock = makeLock({ gate: origin === 'remote' ? gate : null, device: viewer.device, send: (m) => session.send(m) })
  const mayPass = () => lock.mayPass()
  /** @param {any} msg  lo que llegó de la sesión */
  const takeSize = (msg) => { if (msg.cols && msg.rows) { size = { cols: msg.cols, rows: msg.rows }; viewer.size = size } }
  // La etiqueta con la que se presenta quien mira (una ventana de la app de escritorio).
  /** @param {any} msg  lo que llegó de la sesión */
  const takeTag = (msg) => { if (typeof msg.tag === 'string') viewer.tag = msg.tag.slice(0, 64) }

  /**
   * @param {import('./consoles.js').Console} c
   * @param {{ fresh: boolean, keep?: boolean }} o
   */
  async function attachTo (c, { fresh, keep = false }) {
    release()
    current = c
    // SI EL CANAL DIRECTO AÚN NO ABRIÓ, PRIMERO SOLO LA PANTALLA. La foto con su historial
    // son cientos de KB y, mandada ya, da toda la vuelta por el proxio (medido: 381 KB por el
    // proxio en cada enganche). La pantalla sola son unos pocos KB y se ve igual de rápido; el
    // historial sale en cuanto abre el directo (`sendHistory`). No se espera a nada para pintar.
    const later = origin === 'remote' && typeof session.whenDirect === 'function' && !session.direct?.() && c.hasHistory()
    const snapshot = await c.attach(viewer, later ? { scrollback: 0 } : {})
    // Mientras se hacía la foto la sesión se fue, soltó la consola o pidió otra: esta ya no es la
    // suya. Quedarse enganchado dejaba un mirón FANTASMA (la consola salía «abierta en otro
    // aparato» sin nadie mirando, y nadie la elegía como libre).
    if (current !== c) { c.detach(viewer); return }
    // Volver a engancharse tras una reconexión (`keep`) no es abrir ni cambiarse: no toca el tamaño.
    // Pero si el tamaño era de esta misma pantalla, lo sigue siendo (y se le sigue el teclado, el giro).
    if (!keep) c.take(viewer); else c.resume(viewer)
    // La pantalla va en trozos que quepan en el canal directo (`pieces`: lo que no cabe da la
    // vuelta por el proxio y llega tarde). Si entre trozo y trozo la sesión pidió otra consola,
    // esta ya no es la suya: lo que falta no se manda.
    const parts = pieces(snapshot)
    for (let i = 0; i < parts.length; i++) {
      if (current !== c) return
      await session.send({ type: 'replay', id: c.id, data: parts[i], last: i === parts.length - 1 })
    }
    if (current !== c) return
    await session.send({ type: 'attached', id: c.id, fresh, console: c.info() })
    // Sin esperarlo (pintar no espera a nada), y un fallo aquí no puede tumbar el agente: se dice.
    if (later) sendHistory(c).catch((/** @type {Thrown} */ e) => console.error('[terminal-agent] could not send the history of console', c.id, '-', e?.message || e))
  }

  /**
   * El historial que `attachTo` dejó para después. Sale cuando abre el canal directo; si en
   * `HISTORY_WAIT_MS` no abrió, sale igual por el proxio: llegar tarde es mejor que no llegar.
   * @param {import('./consoles.js').Console} c
   */
  async function sendHistory (c) {
    await session.whenDirect?.(HISTORY_WAIT_MS)
    if (current !== c) return                    // ya mira otra, o se fue
    const full = await c.history(viewer)
    if (full == null || current !== c) return
    // Cada trozo vuelve a mirar: el historial de A seguía saliendo entero después de cambiarse a
    // B, y como empieza por un reinicio de la terminal, A tapaba a B en la pantalla (2026-10-14).
    const parts = pieces(full)
    for (let i = 0; i < parts.length; i++) {
      if (current !== c) return
      await session.send({ type: 'replay', id: c.id, data: parts[i], last: i === parts.length - 1 })
    }
  }

  session.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return
    if (lock.handle(msg)) return
    if (!mayPass()) return
    // Qué versión corre: tras actualizar el paquete, el agente en marcha sigue con la anterior.
    if (msg.type === 'version') { session.send({ type: 'version', version: VERSION }); return }
    if (msg.type === 'list') { session.send({ type: 'consoles', list: hub.list() }); return }
    if (msg.type === 'open') {
      takeSize(msg)
      takeTag(msg)
      // `cwd`: dónde abre la shell (la carpeta de la ventana que la pide). Si no existe, se
      // dice: abrir en otra carpeta sin avisar haría que un comando corra donde no toca.
      if (msg.cwd != null && !isDir(msg.cwd)) return fail('bad-cwd', `not a directory: ${msg.cwd}`)
      const c = hub.create({ ...size, origin, cwd: msg.cwd || null })
      attachTo(c, { fresh: true })
      return
    }
    if (msg.type === 'attach') {
      const c = hub.get(msg.id)
      if (!c) return fail('no-console', 'that console no longer exists')
      takeSize(msg)
      takeTag(msg)
      attachTo(c, { fresh: false, keep: msg.keep === true })
      return
    }
    if (msg.type === 'detach') { release(); return }
    if (msg.type === 'input') {
      if (!current) return
      const data = String(msg.data ?? '')
      // Quien teclea toma el tamaño. Lo que la terminal contesta sola no cuenta.
      if (isTyped(data) && current.holder !== viewer) current.take(viewer)
      current.write(data)
      return
    }
    if (msg.type === 'resize') { takeSize(msg); current?.sizeFrom(viewer); return }
    // ⤢ «Usar el tamaño de esta pantalla»: se ajusta ahora, sin dejar nada fijado.
    if (msg.type === 'take') { current?.take(viewer); return }
    // `alone`: mátala solo si nadie más la mira; si la mira otra pantalla, esta solo la suelta
    // (la terminal de VS Code cerrada no se lleva una consola abierta en otra ventana).
    if (msg.type === 'close') {
      if (!current) return
      if (msg.alone && [...current.viewers].some((v) => v !== viewer)) { release(); return }
      hub.kill(current.id, viewer)
      return
    }
    if (msg.type === 'kill') { if (!hub.kill(msg.id, viewer)) fail('no-console', 'that console no longer exists'); return }
    // La nota de una consola (de qué va): la escribe cualquier pantalla, o lo que corre dentro.
    if (msg.type === 'note') {
      const c = msg.id == null ? current : hub.get(String(msg.id))
      if (!c) return fail('no-console', 'that console no longer exists')
      if (typeof msg.text === 'string') c.setNote(msg.text)
      if (typeof msg.task === 'string') c.setTask(msg.task)
      if (typeof msg.title === 'string') c.setSubject(msg.title)
      session.send({ type: 'noted', console: c.info() })
      return
    }
    // Una imagen para lo que corre en la consola: se guarda aquí y se contesta dónde quedó.
    if (msg.type === 'file') {
      if (!uploads) return fail('no-uploads', 'this agent has nowhere to keep images')
      try { session.send({ type: 'filed', ...uploads.take(msg) }) } catch (e) {
        if (!/** @type {Thrown} */ (e).code) console.error('[terminal-agent] could not keep an image:', /** @type {Thrown} */ (e).message)
        fail(/** @type {Thrown} */ (e).code || 'file-failed', /** @type {Thrown} */ (e).message)
      }
      return
    }
    // Un archivo de esta máquina, para abrirlo en el aparato (una ruta que salió en la consola).
    if (msg.type === 'fetch') {
      try { session.send({ type: 'fetched', ...readPiece(msg, current ? cwdOf(current.pty?.pid) : null) }) } catch (e) {
        if (!/** @type {Thrown} */ (e).code || !['bad-fetch', 'no-cwd', 'no-file', 'no-read', 'is-dir', 'not-file', 'too-big', 'changed'].includes(/** @type {Thrown} */ (e).code)) console.error('[terminal-agent] could not send a file:', /** @type {Thrown} */ (e).message)
        fail(/** @type {Thrown} */ (e).code || 'fetch-failed', /** @type {Thrown} */ (e).message)
      }
      return
    }
    // Una orden suelta, sin consola (run.js). Corre en la carpeta que diga, o en la de inicio.
    if (msg.type === 'run') {
      const rid = String(msg.rid ?? '')
      if (!rid || typeof msg.cmd !== 'string' || !msg.cmd.trim()) return fail('bad-run', 'run needs a rid and a command', { rid })
      if (runs.has(rid)) return fail('bad-run', 'that run id is already in use', { rid })
      if (msg.cwd != null && !isDir(msg.cwd)) return fail('bad-cwd', `not a directory: ${msg.cwd}`, { rid })
      // Al registro va QUIÉN y CUÁNTO, no la orden: puede llevar una contraseña, y lo que se
      // teclea en una consola tampoco se apunta.
      const who = viewer.device ? shortId(viewer.device).then((id) => `device ${id}`, () => 'a device') : Promise.resolve('a local window')
      who.then((w) => console.log(`[terminal-agent] run (${msg.cmd.length} chars) from ${w}`))
      runs.set(rid, startRun({
        cmd: msg.cmd,
        cwd: msg.cwd || os.homedir(),
        onOut: (stream, data) => { session.send({ type: 'run-out', rid, stream, data }) },
        onExit: (r) => {
          runs.delete(rid)
          who.then((w) => console.log(`[terminal-agent] run from ${w} ended: ${r.error ? `did not start (${r.error})` : r.signal ? `signal ${r.signal}` : `code ${r.code}`}`))
          session.send({ type: 'run-exit', rid, ...r })
        }
      }))
      return
    }
    if (msg.type === 'run-kill') { runs.get(String(msg.rid ?? ''))?.kill(); return }
    // El orden del panel: es de la máquina, así que lo ve igual cualquier pantalla.
    if (msg.type === 'move') {
      if (!hub.move(String(msg.id), msg.before == null ? null : String(msg.before))) return fail('no-console', 'that console no longer exists')
      session.send({ type: 'consoles', list: hub.list() })
    }
  })
  // Si quien pidió la orden se va, la orden se para: nadie leería lo que saca.
  session.on('close', () => { release(); uploads?.drop(); for (const r of runs.values()) r.kill() })
}

/**
 * Una ventana de ESTA máquina (el socket local). Lo normal es que mire las consolas de aquí
 * (`serveSession`); con `via` como primer mensaje pasa a mirar las de OTRA máquina de la
 * cuenta (`far.js`), con el mismo protocolo. `machines` y `far` se atienden siempre: qué
 * otras máquinas hay, y una orden suelta para una de ellas.
 * Exportada para las pruebas.
 */
/**
 * El uso de red de este agente: cada conexión con otro aparato, por qué camino va (directo,
 * TURN o el proxio) y cuánto pasó por cada uno. El mismo informe que el modal de red del topbar.
 * Una máquina de la cuenta sale con su nombre; cualquier otro aparato, con su id.
 * @param {Far} far
 */
export async function netOf (far) {
  const transports = await Promise.all(listTransports().map(async (c) => {
    // `url` existe en el cliente (client.js) pero el .d.ts de proxy-client no lo declara.
    try { return await c.stats() } catch (e) { return { url: /** @type {{ url: string }} */ (/** @type {unknown} */ (c)).url, error: /** @type {Thrown} */ (e)?.message || String(e) } }
  }))
  const names = new Map(far.known().map((m) => [m.id, m.name ? `${m.name} ${m.id}` : m.id]))
  /** @param {string} pubkey */
  const label = async (pubkey) => { const id = await shortId(pubkey); return names.get(id) || id }
  return { transports, report: await netReport(transports, { label }) }
}

/**
 * @typedef {{ inbox: ReturnType<typeof makeInbox>, replies: ReturnType<typeof makeReplies>, hub: { get: (id: string) => any }, remote: () => import('@dotrino/remote-agent/agent').RemoteAgent | null }} OwnDeps
 */

/** Con qué permisos entra un aparato admitido en el perfil propio (`dotrino-terminal pair`): firmar y abrir consolas. */
const PAIR_CAPS = ['sign', 'terminal']

/**
 * Las órdenes de `dotrino-terminal send` / `inbox` (own.js): mandar a tus otros aparatos y leer
 * lo que contestan. Devuelve true si el mensaje era una de ellas.
 * @param {SessionLike} session @param {any} msg @param {OwnDeps | null} own
 */
function serveOwn (session, msg, own) {
  if (typeof msg.type !== 'string' || !msg.type.startsWith('own-')) return false
  /** @param {{ code?: string, message?: string }} e */
  const failed = (e) => session.send({ type: 'fail', code: e.code || 'own-error', message: e.message || String(e) })
  const remote = own?.remote() || null
  if (!own || (!remote && msg.type !== 'own-inbox')) {
    failed(Object.assign(new Error('this machine is not linked to a vault, or its remote side is not up yet: there is nobody to send to'), { code: 'not-linked' }))
    return true
  }
  if (msg.type === 'own-devices') { session.send({ type: 'own-devices', list: remote?.ownDevices() || [] }); return true }
  if (msg.type === 'own-send') {
    (async () => {
      const file = msg.path ? readForSend(msg.path, typeof msg.mime === 'string' ? msg.mime : null) : null
      // CADA CONSOLA, SU SUBCHAT (dueño, 2026-12-22: «preferiría tener un chat por terminal»): el
      // mensaje va en el `chat` de su consola y lo que se escriba ahí vuelve a ella. Quien manda desde
      // fuera de una consola puede dar el suyo (`--chat`); sin él, va al chat de la máquina.
      // Se apunta qué decía y de qué consola salió, para que la respuesta vuelva ahí (makeReplies).
      // Se apunta ANTES de mandar: a once aparatos tarda más de lo que el dueño tarda en contestar.
      const c = typeof msg.console === 'string' && msg.console ? own.hub.get(msg.console) : null
      const mid = globalThis.crypto.randomUUID()
      own.replies.remember(mid, c?.id ?? null, (typeof msg.text === 'string' && msg.text) || (file ? `[archivo: ${file.name}]` : ''))
      const r = await /** @type {import('@dotrino/remote-agent/agent').RemoteAgent} */ (remote).sendOwn({
        text: typeof msg.text === 'string' ? msg.text : '', file, to: typeof msg.to === 'string' && msg.to ? msg.to : null,
        chat: typeof msg.chat === 'string' && msg.chat ? namedChat(msg.chat) : c ? consoleChat(c) : null, mid
      })
      session.send({ type: 'own-sent', ...r })
    })().catch(failed)
    return true
  }
  if (msg.type === 'own-acked') { session.send({ type: 'own-acked', id: msg.id, by: own.inbox.acked(String(msg.id || '')) }); return true }
  if (msg.type === 'own-inbox') {
    own.inbox.read({ since: msg.since ?? null, waitMs: Number(msg.waitMs) || 0, unread: msg.unread === true })
      .then((list) => session.send({ type: 'own-inbox', list })).catch(failed)
    return true
  }
  failed(Object.assign(new Error(`unknown order ${msg.type}`), { code: 'bad-request' }))
  return true
}

/**
 * @param {SessionLike} session
 * @param {ConsoleHub} hub
 * @param {Far} far
 * @param {{ uploadsDir?: string | null, own?: OwnDeps | null, vault?: () => import('@dotrino/remote-agent/own-profile').OwnVault | null, profileName?: string }} [opts]
 *   `vault`: la bóveda del perfil propio, que corre remote-agent (`remote.ownVault`); por aquí se empareja.
 *   `profileName`: el nombre que el dueño le dio al perfil; el aparato que entra ve la cuenta con él.
 */
export function serveLocal (session, hub, far, { uploadsDir = null, own = null, vault = () => null, profileName = '' } = {}) {
  /** @type {Record<'message' | 'close', ((msg?: any) => void)[]>} */
  const h = { message: [], close: [] }
  /** @type {SessionLike} */
  const inner = { device: null, send: (/** @type {object} */ p) => session.send(p), on (/** @type {'message' | 'close'} */ ev, /** @type {(msg?: any) => void} */ cb) { h[ev]?.push(cb); return this } }
  /** @param {Thrown} e */
  const failed = (e) => session.send({ type: 'fail', code: e.code || 'far-error', message: e.message })
  /** @type {'far' | 'hub' | null} */
  let mode = null
  session.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return
    if (mode !== 'far' && serveOwn(session, msg, own)) return
    if (mode !== 'far' && serveVaultRequest(session, msg, vault(), { caps: PAIR_CAPS, account: profileName })) return
    if (mode !== 'far' && msg.type === 'machines') { far.list().then((list) => session.send({ type: 'machines', list })).catch(failed); return }
    if (mode !== 'far' && msg.type === 'net') { netOf(far).then((r) => session.send({ type: 'net', ...r })).catch(failed); return }
    if (mode !== 'far' && msg.type === 'far') { far.send(msg.machine, msg.msg).catch(failed); return }
    if (!mode) {
      if (msg.type === 'via') { mode = 'far'; far.via(inner, msg.machine).catch(failed); return }
      mode = 'hub'
      serveSession(inner, hub, { origin: 'local', uploadsDir })
    }
    for (const cb of h.message) { try { cb(msg) } catch (_) {} }
  })
  session.on('close', () => { for (const cb of h.close) { try { cb() } catch (_) {} } })
}

/**
 * Arranca el agente: las consolas, el socket de las ventanas de esta máquina y, si la
 * máquina está enlazada con la bóveda, la parte remota (`startRemoteAgent`).
 *
 * Sin enlace el agente atiende SOLO a las ventanas locales: una terminal tiene que abrir
 * aunque no haya bóveda (ninguna app puede exigirla). Lo que no hay es acceso desde otros
 * aparatos, y se dice en `remote: null`.
 *
 * @param {object} [opts]
 * @param {string} [opts.dir]       dónde vive el enlace (default dataDir()).
 * @param {string} [opts.proxyUrl]  override del proxio del enlace.
 * @param {string} [opts.shell]     shell a lanzar (default $SHELL).
 * @param {boolean} [opts.quiet]
 * @param {()=>void} [opts.onRevoked]
 * @param {(remote:import('@dotrino/remote-agent/agent').RemoteAgent)=>void} [opts.onLinked]   se enlazó mientras corría y ya atiende a otros aparatos.
 * @param {(e:Error)=>void} [opts.onLinkError]     se enlazó, pero la parte remota no arrancó.
 * @returns {Promise<{ consoles: ConsoleHub, socket: string, remote: import('@dotrino/remote-agent/agent').RemoteAgent|null, machineId: string|null, close: ()=>void }>}
 */
export async function startAgent (opts = {}) {
  const dir = opts.dir || dataDir()
  const hub = makeHub(loadPty(), { ...opts, dir })
  /** @type {import('@dotrino/remote-agent/agent').RemoteAgent | null} */
  let remote = null
  // TRES CLAVES MAL SEGUIDAS DE UN MISMO APARATO: se reporta a la bóveda, que se lo pone en
  // la mesa a quien aprueba (bloquear o ignorar). El freno local ya está puesto; esto es el
  // aviso. Si no se puede reportar se dice: un aviso que no sale es un teléfono que no suena.
  const gate = makeGate(dir, {
    onIncident: ({ device, tries }) => {
      if (!remote?.reportIncident) return
      remote.reportIncident({ kind: 'bad-code', about: device, tries })
        .then((r) => { if (!opts.quiet) console.log(`[terminal-agent] incident reported: ${r.id ? `request ${r.id} to ${r.approvers} approver(s)` : r.blocked ? 'that device is already blocked' : 'nobody can approve, nothing asked'}`) })
        .catch((e) => console.error(`[terminal-agent] could not report the incident: ${e.message}`))
    }
  })
  // Las consolas de las otras máquinas de la cuenta, para las ventanas de esta (far.js).
  const far = makeFar({ dir, loadLink: () => loadLink(dir), kind: LABEL })
  const uploadsDir = path.join(dir, 'uploads')
  // Lo que le contestan tus otros aparatos (own.js), cifrado en disco; sus archivos, en `inbox/`.
  const replies = makeReplies(listStore(dir, 'sent-said'))
  const inbox = makeInbox(path.join(dir, 'inbox'), { store: listStore(dir, 'inbox-list'), saidOf: replies.saidOf })
  const own = { inbox, replies, hub, remote: () => remote }
  const local = await listenLocal({ dir, serve: (session) => serveLocal(session, hub, far, { uploadsDir, own, vault: () => remote?.ownVault ?? null, profileName: path.basename(dir) }) })
  let stopped = false
  /**
   * Lo que el dueño escribe para una consola —en su subchat, o con «Responder» a algo que ella
   * mandó— se teclea en ella, como si lo escribiera él. Solo en una consola con tarjeta (la puso Claude con
   * `dotrino-terminal note --title`): en una shell suelta el texto se ejecutaría como una orden. Si
   * no hay a dónde, se le dice al aparato que contestó; la respuesta queda en la bandeja igual.
   * @param {import('./own.js').InboxEntry} e @param {string | null} id la consola
   * @param {import('./own.js').Chat | null} chat el subchat donde lo escribió
   */
  const answerInConsole = (e, id, chat) => {
    const c = id ? hub.get(id) : null
    const line = replyLine(e, e.re ? replies.saidOf(e.re) : '')
    if (c && c.subject && line) {
      c.write(line)
      setTimeout(() => { try { c.write('\r') } catch (err) { console.error('[terminal-agent] could not press Enter for a reply:', /** @type {Thrown} */ (err).message) } }, ENTER_DELAY_MS)
      inbox.markRead(e.id)
      return
    }
    const why = !id ? 'no sé de qué consola salió ese mensaje (¿se reinició el agente?)' : !c ? 'esa consola ya se cerró' : 'esa consola no tiene una sesión de Claude con tarjeta'
    remote?.sendOwn({ text: `No escribí tu respuesta en ninguna consola: ${why}. Quedó en «dotrino-terminal inbox».`, to: e.from, chat })
      .catch((err) => console.error('[terminal-agent] could not say where a reply went:', /** @type {Thrown} */ (err).message))
  }
  const startRemote = () => startRemoteAgent({
    label: LABEL,
    // Con Dotrino Identity esta computadora es un solo aparato para varias apps: lo que se le escriba
    // sin decir para cuál es de la terminal, como siempre.
    name: 'Terminal', ownInbox: true,
    // Solo quien tenga `terminal` en el acta abre consolas (auditoría del 2026-11-16): con `sign`
    // bastaba, y cualquier aparato de la cuenta —un bot, un navegador prestado— abría una shell.
    needs: ['terminal'],
    dir,
    proxyUrl: opts.proxyUrl,
    quiet: opts.quiet,
    sessionTtlMs: SESSION_IDLE_MS,
    onRevoked: () => { hub.killAll(); opts.onRevoked?.() },
    onSession: (session) => serveSession(session, hub, { origin: 'remote', gate, uploadsDir }),
    onOwnMessage: (m) => {
      let e = null
      try { e = inbox.add(m) } catch (err) { console.error('[terminal-agent] could not keep a message from', m.label || m.from.slice(0, 24), '-', /** @type {Thrown} */ (err).message) }
      // Lo que vuelve a algo mandado desde fuera de una consola (o a un chat propio) es de la bandeja.
      const id = consoleOfChat(m.chat) ?? (m.re ? replies.consoleOf(m.re) : null)
      if (e && (id || (m.re && !replies.saidOf(m.re)))) answerInConsole(e, id, m.chat)
    },
    onOwnAck: (id, from) => inbox.ack(id, from)
  })
  /** @type {ReturnType<typeof setInterval> | null} */
  let watcher = null
  if (loadLink(dir)) {
    try { remote = await startRemote() } catch (e) {
      // SIN RED AL ARRANCAR (o con el proxio caído) LAS VENTANAS DE ESTA MÁQUINA ABREN IGUAL:
      // una terminal no puede depender de internet. Antes el agente moría aquí y, con la
      // máquina enlazada, no se podía abrir ni una consola local. La parte remota se
      // reintenta por detrás hasta que salga; mientras, se dice.
      console.error(`[terminal-agent] the remote side did not start (${/** @type {Thrown} */ (e).message}); local windows work, retrying every ${REMOTE_RETRY_MS / 1000} s`)
      opts.onLinkError?.(/** @type {Thrown} */ (e))
      let trying = false
      const timer = watcher = setInterval(() => {
        if (trying) return
        trying = true
        startRemote().then((r) => {
          if (stopped) { r.close(); return }
          clearInterval(timer); watcher = null
          remote = r
          opts.onLinked?.(r)
        }).catch(() => {}).finally(() => { trying = false })
      }, REMOTE_RETRY_MS)
      timer.unref()
    }
  } else {
    // Sin enlace: se mira cada poco si aparece (`dotrino-terminal link` desde una ventana).
    // Al aparecer se enciende la parte remota SIN reiniciar, así las consolas abiertas siguen.
    // Si arrancar falla se sigue mirando: con `link --own`, el enlace aparece un momento antes de
    // que la orden suelte la bóveda, y abrirla en ese instante choca con su candado.
    // Con Dotrino Identity en esta computadora el enlace aparece solo, en cuanto el dueño lo deja.
    openLink(dir, { app: LABEL, waitMs: Infinity }).catch((e) => opts.onLinkError?.(e))
    let trying = false
    const timer = watcher = setInterval(() => {
      if (trying || !loadLink(dir)) return
      trying = true
      startRemote().then((r) => {
        clearInterval(timer); watcher = null
        if (stopped) { r.close(); return }
        remote = r
        opts.onLinked?.(r)
      }).catch((e) => opts.onLinkError?.(e)).finally(() => { trying = false })
    }, LINK_POLL_MS)
    timer.unref()
  }
  // Parar el agente sí mata las consolas: sin agente no hay quién las atienda.
  return {
    consoles: hub,
    socket: local.path,
    get remote () { return remote },
    get machineId () { return remote?.machineId || null },
    close: () => { stopped = true; if (watcher) clearInterval(watcher); hub.killAll(); far.close(); local.close(); remote?.close() }
  }
}

export default { startAgent, LABEL }
