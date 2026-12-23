/**
 * main.js — UI de Dotrino Terminal. Tres estados:
 *   1. Sin vault/enlace → pasos: instala el vault y conecta este dispositivo
 *      desde profile.dotrino.com/#vault (emparejamiento estándar del ecosistema).
 *   2. Enlazado → abre una o varias shells en tus máquinas, cifradas punto a punto.
 * El enlace vive en el pilar de identidad (ver vault.js), NO en esta app.
 */
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import '@dotrino/theme/theme.css'
import './style.css'
import '@dotrino/topbar' // barra superior estándar (marca+volver+idioma+perfil+support)
import '@dotrino/install' // botón «Instalar app»: captura beforeinstallprompt al importarse
import { createVaultReputation } from '@dotrino/reputation'
import { getLink, getSelfLink, identity } from './vault.js'
import { AgentClient } from './agentClient.js'
import { DemoAgentClient, DEMO_MACHINE } from './demoAgent.js'
import { panelLines, dropTarget } from './panel.js'
import { clampRatio, splitLeaf, removeLeaf, layoutIds, restoreSaved } from './layout.js'
import { doneWatcher } from './done.js'
import { prepareImage, imageIn } from './image.js'
import { findLinks, mimeOf } from './links.js'
import { unwrap } from './unwrap.js'
import { playDone } from '@dotrino/notifications/ring'
import { listAgentsByLabel, probeAgents } from '@dotrino/remote-agent/discover'
import { keyLabel } from '@dotrino/identity/capabilities'

/** @typedef {import('./types').Pane} Pane */
/** @typedef {import('./types').Session} Session */
/** @typedef {import('./types').ConsoleInfo} ConsoleInfo */
/** @typedef {import('./types').AgentError} AgentError */
/** @typedef {import('./types').FoundLink} FoundLink */
/** @typedef {import('./types').TerminalLink} TerminalLink */

// Lo que contesta el agente de terminal cuando se le pregunta qué es (agent/link.js).
// NO es el nombre del acta: ese lo pone el dueño al emparejar («TerminalLocal»).
const AGENT_KIND = 'terminal-agent'

// ---------- i18n (bilingüe es/en, §9) ----------
/** Un texto, o una función que lo arma con lo que se le pase. */
/** @typedef {string | ((...a: (string | number)[]) => string)} Msg */
/** @type {Record<'es' | 'en', Record<string, Msg>>} */
const M = {
  es: {
    home_title: 'Tu terminal, también desde el teléfono',
    home_lead: 'Una terminal para tu computadora. Cada ventana que abres la puedes retomar desde el navegador de otro aparato tuyo, tal como la dejaste.',
    home_download: 'Descargar para tu computadora',
    home_platforms: 'Linux (.deb, .rpm), macOS y Windows',
    home_open: 'Abrir mis consolas',
    home_how: 'Cómo instalar',
    home_video: 'Video: cómo funciona Dotrino Terminal',
    home_p1: 'Tus ventanas, en cualquier aparato',
    home_p1_d: 'Abre en el teléfono la consola que dejaste en la computadora y sigue donde ibas. Las dos pantallas ven lo mismo.',
    home_p2: 'Solo entran tus aparatos',
    home_p2_d: 'Entra únicamente el aparato que tú enlazaste, y lo que escribes viaja cifrado de punta a punta. Si alguien abre una de tus ventanas desde fuera, la ventana te avisa.',
    home_p3: 'Varios perfiles, una terminal',
    home_p3_d: 'Tu cuenta personal y la del trabajo en la misma computadora. Cambias de una a otra desde el menú.',
    home_remote: '¿Solo quieres entrar a una computadora desde el navegador?',
    home_remote_link: 'Así se prepara',
    step1: '1 · Instala la bóveda en tu PC desde',
    step2: '2 · Conecta este dispositivo (escanea el QR de <code>dotrino-vault pair</code>) en',
    step3: '3 · Vuelve aquí y pulsa:',
    recheck: 'Ya lo conecté',
    checking: 'Comprobando…',
    still_not: 'Este dispositivo aún no está conectado a una bóveda.',
    machines_title: 'Tus máquinas',
    machine_open: (n) => `Abrir una consola en ${n}`,
    machines_loading: 'Buscando tus máquinas…',
    machines_none: 'No se puede conectar con ninguna de tus máquinas.',
    conn_machine: (a) => `No se pudo conectar con ${a}.`,
    how_link: 'Cómo ponerla en marcha',
    machines_err: 'No se pudo consultar tu bóveda (¿está encendida?).',
    machine_online: 'En línea',
    machine_offline: 'Desconectada',
    machine_checking: 'Comprobando…',
    linked_to: (dev) => `Dispositivo <code>${dev}</code> conectado a tu bóveda · abre una o varias consolas en tus máquinas.`,
    self_hint: 'Este navegador es tu bóveda · abre una o varias consolas en tus máquinas.',
    connecting: (a) => `Conectando a ${a}…`,
    connected: (a) => `Conectado a ${a}`,
    error: 'Error: ',
    err_unauthorized: (r) => `No autorizado: ${r}`,
    err_missing_cap: 'Este aparato no tiene el permiso «terminal». Dáselo en tu bóveda: dotrino-vault caps <ID> +terminal',
    err_blocked: 'Un aprobador bloqueó este aparato; se desbloquea en la bóveda',
    err_unknown_session: 'La máquina ya no conoce esta sesión; vuelve a conectar',
    close: 'Cerrar',
    close_tab: 'Cerrar la pestaña (la consola sigue en la máquina)',
    exited: (c) => `[la consola terminó (${c})]`,
    new_console: 'Nueva consola',
    kill_console: 'Cerrar esta consola',
    move_old_agent: 'Esa máquina todavía no sabe ordenar las consolas. Actualiza allí dotrino-terminal.',
    consoles: 'Consolas',
    panel_open: 'Abrir el panel',
    panel_close: 'Colapsar el panel',
    pin_here: 'Usar el tamaño de esta pantalla',
    pin_title: (n) => `Usar el tamaño de esta pantalla en la consola ${n}`,
    act_busy: 'trabajando',
    act_done: 'terminó',
    pinned_now: (n, cols, rows) => `Consola ${n}: usa el tamaño de esta pantalla (${cols}×${rows}). Las demás la ven a ese tamaño.`,
    size_label: 'tamaño',
    size_here: 'esta pantalla',
    size_device: 'otro aparato',
    size_window: 'una ventana de la máquina',
    open_here: 'Abrir aquí',
    console_here: 'en esta pestaña',
    console_other: 'abierta en otro aparato',
    console_free: 'suelta',
    console_local: 'ventana abierta en la máquina',
    split_right: 'Dividir a la derecha', split_down: 'Dividir abajo', open_right: 'Abrir a la derecha', open_down: 'Abrir abajo', close_pane: 'Cerrar este panel', pane_last: 'Es el único panel: cierra la pestaña',
    image_add: 'Adjuntar una imagen', image_sending: (pct) => `Enviando la imagen a la máquina… ${pct} %`, image_sent: 'La imagen ya está en la máquina: su ruta quedó escrita en la consola.',
    image_no_console: 'Abre una consola antes de adjuntar una imagen.', image_busy: 'Ya se está enviando una imagen.',
    image_old: 'Esta máquina aún no recibe imágenes: actualiza su terminal.', image_big: 'La imagen pesa demasiado para enviarla.',
    needs_direct: 'Es demasiado grande para pasar por el servidor. En la misma red funciona; si no, configura un TURN o un buzón en tu bóveda.',
    image_not: 'Ese archivo no es una imagen que se pueda enviar (PNG, JPEG, GIF o WebP).', image_fail: 'No se pudo enviar la imagen: ',
    link_open: 'Abrir', link_open_url: 'Abrir el enlace', link_download: 'Descargar', link_copy_url: 'Copiar el enlace', link_copy_path: 'Copiar la ruta',
    copy: 'Copiar', copy_unwrapped: 'Copiar sin saltos', link_copied: 'Copiado.', file_fetching: (pct) => `Trayendo el archivo de la máquina… ${pct} %`, file_ready: (name) => `Listo: ${name}`,
    file_old: 'Esta máquina aún no manda archivos: actualiza su terminal.', file_none: 'Ese archivo no existe en la máquina.',
    file_dir: 'Esa ruta es una carpeta, no un archivo.', file_big: 'El archivo pesa demasiado para traerlo (más de 50 MB).',
    file_noread: 'La máquina no tiene permiso para leer ese archivo.', file_nocwd: 'No se sabe en qué carpeta está la consola: usa la ruta completa.',
    file_changed: 'El archivo cambió mientras llegaba: inténtalo de nuevo.', file_fail: 'No se pudo traer el archivo: ', file_no_console: 'Abre una consola antes de abrir un archivo.',
    about_title: 'De qué va esta consola', about_hide: 'Plegar', about_show: 'De qué va esta consola',
    about_untitled: 'Sin título', about_empty: 'Sin notas.', about_edit: 'Editar', about_add: 'Agregar nota',
    about_save: 'Guardar', about_cancel: 'Cancelar', about_ph: 'Tus notas sobre esta consola…', about_task: 'Tarea en curso', about_task_del: 'Quitar la tarea',
    about_old: 'Esta máquina aún no guarda notas: actualiza su terminal.', about_fail: 'No se pudo guardar la nota.',
    console_gone: 'Esta consola ya no existe en la máquina: se cerró, o el agente se reinició.',
    closed_by_other: (n) => `Otra pantalla cerró la consola ${n}. Esta es otra.`,
    closed_by_other_new: (n) => `Otra pantalla cerró la consola ${n}. Esta es una nueva.`,
    self_choice_title: '¿Cómo quieres entrar?',
    self_choice_intro: 'Para abrir una consola en tus máquinas necesitas certificarlas con una identidad. Elige dónde vive esa identidad:',
    self_choice_vault: 'Conectar tu bóveda',
    self_choice_vault_d: 'Tienes un vault (PC/servidor). Centraliza tu identidad en él.',
    self_choice_self: 'Usar este dispositivo como bóveda',
    self_choice_self_d: 'Sin vault: la identidad de este navegador certifica tus máquinas directamente.',
    self_back_vault: 'Usar una bóveda externa',
    code_title: (alias) => `${alias} pide su clave`,
    code_lead: 'La pusiste en esa máquina con «dotrino-terminal lock». Se recuerda hasta que cierres o recargues esta página.',
    code_label: 'Clave de la máquina',
    code_wrong: 'Esa no es la clave.',
    code_wait: (min) => `Demasiados intentos. Espera ${min} min y vuelve a probar.`,
    code_ok: 'Entrar',
    code_cancel: 'Cancelar',
    code_needed: (alias) => `${alias} pide su clave y no se escribió.`,
  },
  en: {
    home_title: 'Your terminal, from your phone too',
    home_lead: 'A terminal for your computer. Every window you open can be picked up from the browser on another device of yours, right where you left it.',
    home_download: 'Download for your computer',
    home_platforms: 'Linux (.deb, .rpm), macOS and Windows',
    home_open: 'Open my consoles',
    home_how: 'How to install',
    home_video: 'Video: how Dotrino Terminal works',
    home_p1: 'Your windows, on any device',
    home_p1_d: 'Open on your phone the console you left on your computer and carry on. Both screens see the same thing.',
    home_p2: 'Only your devices get in',
    home_p2_d: 'Only a device you linked gets in, and what you type is end-to-end encrypted. If someone opens one of your windows from outside, the window tells you.',
    home_p3: 'Several profiles, one terminal',
    home_p3_d: 'Your personal account and your work one on the same computer. You switch between them from the menu.',
    home_remote: 'Just want to reach a computer from the browser?',
    home_remote_link: 'Here is how to set it up',
    step1: '1 · Install the vault on your PC from',
    step2: '2 · Connect this device (scan the QR from <code>dotrino-vault pair</code>) at',
    step3: '3 · Come back here and press:',
    recheck: 'I connected it',
    checking: 'Checking…',
    still_not: 'This device is not connected to a vault yet.',
    machines_title: 'Your machines',
    machine_open: (n) => `Open a console on ${n}`,
    machines_loading: 'Looking for your machines…',
    machines_none: "Can't connect to any of your machines.",
    conn_machine: (a) => `Couldn't connect to ${a}.`,
    how_link: 'How to get it running',
    machines_err: 'Could not reach your vault (is it on?).',
    machine_online: 'Online',
    machine_offline: 'Offline',
    machine_checking: 'Checking…',
    linked_to: (dev) => `Device <code>${dev}</code> connected to your vault · open one or more consoles on your machines.`,
    self_hint: 'This browser is your vault · open one or more consoles on your machines.',
    connecting: (a) => `Connecting to ${a}…`,
    connected: (a) => `Connected to ${a}`,
    error: 'Error: ',
    err_unauthorized: (r) => `Unauthorized: ${r}`,
    err_missing_cap: 'This device lacks the «terminal» permission. Grant it in your vault: dotrino-vault caps <ID> +terminal',
    err_blocked: 'An approver blocked this device; unblock it from the vault',
    err_unknown_session: 'The machine no longer knows this session; reconnect',
    close: 'Close',
    close_tab: 'Close the tab (the console stays on the machine)',
    exited: (c) => `[console ended (${c})]`,
    new_console: 'New console',
    kill_console: 'Close this console',
    move_old_agent: 'That machine cannot reorder consoles yet. Update dotrino-terminal there.',
    consoles: 'Consoles',
    panel_open: 'Open the panel',
    panel_close: 'Collapse the panel',
    pin_here: "Use this screen's size",
    pin_title: (n) => `Use this screen's size for console ${n}`,
    act_busy: 'working',
    act_done: 'finished',
    pinned_now: (n, cols, rows) => `Console ${n}: uses this screen's size (${cols}×${rows}). Other screens show it at that size.`,
    size_label: 'size',
    size_here: 'this screen',
    size_device: 'another device',
    size_window: 'a window on the machine',
    open_here: 'Open here',
    console_here: 'in this tab',
    console_other: 'open on another device',
    console_free: 'detached',
    console_local: 'window open on the machine',
    about_title: 'What this console is about', about_hide: 'Fold', about_show: 'What this console is about',
    about_untitled: 'Untitled', about_empty: 'No notes.', about_edit: 'Edit', about_add: 'Add a note',
    about_save: 'Save', about_cancel: 'Cancel', about_ph: 'Your notes about this console…', about_task: 'Task in progress', about_task_del: 'Remove the task',
    about_old: 'This machine does not keep notes yet: update its terminal.', about_fail: 'Could not save the note.',
    split_right: 'Split right', split_down: 'Split down', open_right: 'Open to the right', open_down: 'Open below', close_pane: 'Close this pane', pane_last: 'The only pane: close the tab instead',
    image_add: 'Attach an image', image_sending: (pct) => `Sending the image to the machine… ${pct}%`, image_sent: 'The image is on the machine: its path was typed into the console.',
    image_no_console: 'Open a console before attaching an image.', image_busy: 'An image is already being sent.',
    image_old: 'This machine does not take images yet: update its terminal.', image_big: 'The image is too large to send.',
    needs_direct: 'It is too large to go through the server. On the same network it works; otherwise set up a TURN server or a mailbox in your vault.',
    image_not: 'That file is not an image that can be sent (PNG, JPEG, GIF or WebP).', image_fail: 'The image could not be sent: ',
    link_open: 'Open', link_open_url: 'Open link', link_download: 'Download', link_copy_url: 'Copy link', link_copy_path: 'Copy path',
    copy: 'Copy', copy_unwrapped: 'Copy without line breaks', link_copied: 'Copied.', file_fetching: (pct) => `Getting the file from the machine… ${pct}%`, file_ready: (name) => `Ready: ${name}`,
    file_old: 'This machine does not send files yet: update its terminal.', file_none: 'That file does not exist on the machine.',
    file_dir: 'That path is a folder, not a file.', file_big: 'The file is too large to get (over 50 MB).',
    file_noread: 'The machine is not allowed to read that file.', file_nocwd: 'The folder of the console is unknown: use the full path.',
    file_changed: 'The file changed while it was coming: try again.', file_fail: 'Could not get the file: ', file_no_console: 'Open a console before opening a file.',
    console_gone: 'This console no longer exists on the machine: it was closed, or the agent restarted.',
    closed_by_other: (n) => `Another screen closed console ${n}. This is another one.`,
    closed_by_other_new: (n) => `Another screen closed console ${n}. This is a new one.`,
    self_choice_title: 'How do you want to sign in?',
    self_choice_intro: 'To open a console on your machines you need to certify them with an identity. Choose where that identity lives:',
    self_choice_vault: 'Connect your vault',
    self_choice_vault_d: 'You have a vault (PC/server). It centralizes your identity.',
    self_choice_self: 'Use this device as its own vault',
    self_choice_self_d: 'No vault: this browser\'s identity certifies your machines directly.',
    self_back_vault: 'Use an external vault',
    code_title: (alias) => `${alias} asks for its code`,
    code_lead: 'You set it on that machine with "dotrino-terminal lock". It is remembered until you close or reload this page.',
    code_label: 'Machine code',
    code_wrong: 'That is not the code.',
    code_wait: (min) => `Too many tries. Wait ${min} min and try again.`,
    code_ok: 'Enter',
    code_cancel: 'Cancel',
    code_needed: (alias) => `${alias} asks for its code and it was not typed.`,
  }
}
// Idioma: lo gobierna <dotrino-topbar> (clave compartida del ecosistema
// 'dotrino.lang'); aquí solo reflejamos su valor para traducir el contenido.
const topbar = /** @type {import('@dotrino/topbar').DotrinoTopbar | null} */ (document.getElementById('topbar')) ?? missing('#topbar')
/** @type {'es' | 'en'} */
let lang = 'es'
try { lang = (localStorage.getItem('dotrino.lang') || (navigator.language || 'es').slice(0, 2)) === 'en' ? 'en' : 'es' } catch {}
/**
 * El texto de `k` en el idioma activo; si es una función, con `a`.
 * @param {string} k
 * @param {...(string | number)} a
 * @returns {string}
 */
const t = (k, ...a) => { const v = M[lang][k]; return typeof v === 'function' ? v(...a) : v }
topbar.addEventListener('dotrino-lang', (e) => { lang = e.detail.lang; render() })
/**
 * Lo que se le enseña al usuario de un error del agente: por su `code`, traducido. Un error
 * sin código es de desarrollo y sale tal cual (e.message), que es lo que hay que pegar en un issue.
 */
/** @param {unknown} err */
const errorText = (err) => {
  const e = /** @type {AgentError | null | undefined} */ (err)
  if (e?.code === 'unauthorized' && e.reason === 'missing-cap') return t('err_missing_cap')
  if (e?.code === 'unauthorized') return t('err_unauthorized', e.reason || '?')
  if (e?.code === 'blocked') return t('err_blocked')
  if (e?.code === 'unknown-session') return t('err_unknown_session')
  return t('error') + (e?.message || String(e))
}

/**
 * Un elemento que index.html tiene que traer: sin él la página no se puede pintar.
 * @param {string} what
 * @returns {never}
 */
function missing (what) { throw new Error(`index.html has no ${what}`) }

const app = document.getElementById('app') ?? missing('#app')

const installEl = document.getElementById('install') ?? missing('#install')

// importNode: los nodos nacen en el documento de la página. Sacados tal cual del <template> (un
// documento inerte), Chrome no carga el poster de un <video>.
/**
 * @param {string} html  un solo elemento
 * @returns {HTMLElement}
 */
function el (html) {
  const tpl = document.createElement('template'); tpl.innerHTML = html.trim()
  const node = document.importNode(tpl.content, true).firstElementChild
  if (!(node instanceof HTMLElement)) throw new Error('el: the html has no element')
  return node
}
/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** @param {unknown} s */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c])

/**
 * El elemento de `root` que casa con `sel`: la plantilla lo trae, así que si falta es un fallo.
 * @template {HTMLElement} [T=HTMLElement]
 * @param {ParentNode} root
 * @param {string} sel
 * @returns {T}
 */
function $ (root, sel) {
  const found = root.querySelector(sel)
  if (!(found instanceof HTMLElement)) throw new Error(`missing ${sel}`)
  return /** @type {T} */ (found)
}

/** El elemento sobre el que ocurrió un evento del DOM. @param {Event} e */
const targetOf = (e) => /** @type {HTMLElement} */ (e.target)

/** El `code` de un error (del agente o de una petición); `undefined` si no trae. @param {unknown} e */
const codeOf = (e) => /** @type {AgentError | null | undefined} */ (e)?.code
/** El mensaje de un error. @param {unknown} e */
const messageOf = (e) => /** @type {Error | null | undefined} */ (e)?.message

// ---------- Mi perfil (§6.1) ----------
// Le pasamos identity + reputation al topbar: con eso pinta el avatar del perfil activo y
// el menú de perfiles, que navega a profile.dotrino.com (ahí se edita el perfil).
;(async () => {
  try {
    const id = await identity()
    let reputation = null
    try { reputation = createVaultReputation(id) } catch {}
    topbar.identity = id
    topbar.reputation = reputation
  } catch {}
})()

// Desconectar/revocar este dispositivo se hace desde profile.dotrino.com (el
// gestor de dispositivos del vault), no desde cada app — por eso no hay botón aquí.

// ---------- Render de estados ----------
/** @type {TerminalLink | null} */
let link = null // { paired, id, cert, iss, proxy, deviceId } (modo vault)
/** @type {ReturnType<typeof setInterval> | null} */
let _probeTimer = null // re-sondeo de presencia; se limpia al re-renderizar
/** @type {import('@dotrino/proxy-client').WebSocketProxyClient | null} */
let _probeClient = null // cliente del proxy solo para la sonda de presencia (modo vault externo)

// ¿Este navegador (su propia identidad) tiene aparatos enrolados bajo su self-vault
// (activado en profile.dotrino.com/#myvault)? Cuáles son terminales lo dice la sonda.
/** @param {import('@dotrino/identity').Identity} id */
async function selfMachines (id) {
  return listAgentsByLabel(id)
}

// Rutas (§5.1: una pantalla es informativa o administrativa, nunca las dos):
//  · `/`          la portada: qué es, descargar la app, cómo instalar. No hace nada del usuario.
//  · `/consoles`  las consolas: tus máquinas, las pestañas. Solo aquí se abre la bóveda.
const onConsoles = /\/consoles\/?$/.test(location.pathname)
const RELEASES = 'https://github.com/imdotrino/dotrino-terminal/releases/latest'
// La portada es la página de entrada: no se vuelve de ninguna parte.
if (!onConsoles) topbar.setAttribute('no-back', '')
/** @param {string} page */
const WIKI = (page) => `https://wiki.dotrino.com${lang === 'en' ? '/en' : ''}/herramientas/${page}/`

function homeScreen () {
  const points = [1, 2, 3].map((i) => `<div class="point"><b>${t('home_p' + i)}</b><span>${t('home_p' + i + '_d')}</span></div>`).join('')
  return el(`
    <section class="home" data-testid="home">
      <h1>${t('home_title')}</h1>
      <p class="lead">${t('home_lead')}</p>
      <div class="home-cta">
        <a class="btn primary" href="${RELEASES}" target="_blank" rel="noopener" data-testid="home-download">${t('home_download')}</a>
        <a class="btn" href="/consoles" data-testid="home-consoles">${t('home_open')}</a>
      </div>
      <p class="home-how">${t('home_platforms')} · <a href="${WIKI('terminal-escritorio')}" target="_blank" rel="noopener" data-testid="home-how">${t('home_how')}</a></p>
      <video class="home-video" controls preload="none" playsinline poster="/video/poster-${lang}.jpg" src="/video/terminal-${lang}.mp4"
        aria-label="${t('home_video')}" data-testid="home-video"></video>
      <div class="home-points">${points}</div>
      <p class="home-remote">${t('home_remote')} <a href="${WIKI('terminal')}" target="_blank" rel="noopener">${t('home_remote_link')}</a></p>
    </section>`)
}

async function render () {
  if (_probeTimer) { clearInterval(_probeTimer); _probeTimer = null }
  if (_probeClient) { try { _probeClient.close() } catch (_) {} _probeClient = null }
  installEl.setAttribute('lang', lang)
  if (!onConsoles) { app.replaceChildren(homeScreen()); return }
  // `?demo`: la pantalla con un agente de muestra, sin red ni perfil (como en Android e iOS).
  if (new URLSearchParams(location.search).has('demo')) { app.replaceChildren(terminalScreen({ mode: 'demo', paired: true })); return }
  /** @type {TerminalLink} */
  const got = await getLink().catch(() => ({ paired: /** @type {const} */ (false) }))
  link = got
  app.innerHTML = ''
  if (got.paired) {
    app.appendChild(terminalScreen(got))
    return
  }
  // Sin vault externo: ¿este navegador es su PROPIA bóveda (self)? Si su identidad
  // ya tiene máquinas enroladas (self-vault activado y agentes enlazados desde
  // profile.dotrino.com/#myvault), operamos en modo self reusando el gestor de
  // consolas — el emparejamiento en sí se hace en profile, no aquí.
  try {
    const selfLink = await getSelfLink()
    if (selfLink.id?.me?.publickey && (await selfMachines(selfLink.id)).length) {
      app.appendChild(terminalScreen(selfLink))
      return
    }
  } catch (_) { /* sin self-vault o sin máquinas: cae a la elección de modo */ }
  app.appendChild(choiceScreen())
}

// --- Pantalla: elegir modo (vault externo vs dispositivo como vault) ---
function choiceScreen () {
  const node = el(`
    <section class="card">
      <h1>${t('self_choice_title')}</h1>
      <p>${t('self_choice_intro')}</p>
      <div class="choice">
        <button class="choice-card" id="goSelf">
          <b>📱 ${t('self_choice_self')}</b>
          <span class="status">${t('self_choice_self_d')}</span>
        </button>
        <button class="choice-card" id="goVault">
          <b>🗄 ${t('self_choice_vault')}</b>
          <span class="status">${t('self_choice_vault_d')}</span>
        </button>
      </div>
      <div id="vaultSteps" hidden>
        <p class="cta">${t('step1')} <a href="https://vault.dotrino.com" target="_blank" rel="noopener">vault.dotrino.com</a></p>
        <p class="cta">${t('step2')} <a href="https://profile.dotrino.com/vault" target="_blank" rel="noopener">profile.dotrino.com</a></p>
        <p>${t('step3')} <button id="recheck" class="primary">${t('recheck')}</button> <span id="chkmsg" class="status"></span></p>
      </div>
      <p class="status"><button id="backFromVault" hidden class="link">${t('self_back_vault')}</button></p>
    </section>`)
  const steps = $(node, '#vaultSteps')
  const backBtn = $(node, '#backFromVault')
  $(node, '#goVault').addEventListener('click', () => { steps.hidden = false; backBtn.hidden = false })
  backBtn.addEventListener('click', () => { steps.hidden = true; backBtn.hidden = true })
  const btn = /** @type {HTMLButtonElement} */ ($(node, '#recheck'))
  btn.addEventListener('click', async () => {
    btn.disabled = true
    $(node, '#chkmsg').textContent = t('checking')
    const l = await getLink().catch(() => ({ paired: false }))
    if (l.paired) return render()
    $(node, '#chkmsg').textContent = t('still_not')
    btn.disabled = false
  })
  $(node, '#goSelf').addEventListener('click', () => {
    const back = encodeURIComponent(location.origin + location.pathname)
    location.href = `https://profile.dotrino.com/myvault?back=${back}`
  })
  return node
}

// --- Gestor de pestañas (compartido por modo vault y modo self) ---
// Cada pestaña es una conexión con una máquina enganchada a UNA consola. Las consolas viven
// en el agente: recargar o cerrar el navegador solo las suelta, y la × las mata. Las
// pestañas abiertas se recuerdan en sessionStorage (CONVENCIONES §4: sobreviven a un
// refresco, no a cerrar la pestaña) para volver a engancharlas al recargar.
const SS_TABS = 'dotrino-terminal:tabs'
/**
 * El diálogo de la clave de una máquina (`dotrino-terminal lock`). Devuelve lo tecleado, o null
 * si la persona lo deja. `wrong`: el fallo del intento anterior (`bad-code` / `wait`).
 * @param {string} alias
 * @param {AgentError | null} wrong
 * @returns {Promise<string | null>}
 */
function askMachineCode (alias, wrong) {
  return new Promise((resolve) => {
    const why = !wrong ? '' : wrong.code === 'wait' ? t('code_wait', Math.max(1, Math.ceil((wrong.retryMs || 0) / 60000))) : t('code_wrong')
    const back = el(`<div class="modal-back" data-testid="code-modal">
      <form class="card modal">
        <h2>${esc(t('code_title', alias))}</h2>
        <p class="status">${esc(t('code_lead'))}</p>
        ${why ? `<p class="status machine-code-why" data-testid="code-why">${esc(why)}</p>` : ''}
        <input type="password" class="machine-code" autocomplete="off" aria-label="${esc(t('code_label'))}" placeholder="${esc(t('code_label'))}" data-testid="code-input">
        <div class="modal-row">
          <button type="button" data-testid="code-cancel">${esc(t('code_cancel'))}</button>
          <button type="submit" class="primary" data-testid="code-ok">${esc(t('code_ok'))}</button>
        </div>
      </form>
    </div>`)
    const input = /** @type {HTMLInputElement} */ ($(back, 'input'))
    /** @param {string | null} v */
    const done = (v) => { back.remove(); resolve(v) }
    $(back, 'form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value) done(input.value) })
    $(back, '[data-testid=code-cancel]').addEventListener('click', () => done(null))
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null) })
    document.body.appendChild(back)
    input.focus()
  })
}

/** @returns {import('./types').SavedTab[]} */
function loadTabs () { try { return JSON.parse(sessionStorage.getItem(SS_TABS) || '[]') } catch { return [] } }
/** @param {import('./types').SavedTab[]} list */
function saveTabs (list) { try { sessionStorage.setItem(SS_TABS, JSON.stringify(list)) } catch {} }


/**
 * @param {{ tabsEl: HTMLElement, termsEl: HTMLElement, hint: HTMLElement, link: TerminalLink }} o
 */
function makeSessionHost ({ tabsEl, termsEl, hint, link }) {
  // Una pestaña es una MÁQUINA con uno o varios PANELES (split, dueño 2026-10-07): cada panel es
  // su propia conexión al agente con su xterm. `s.agent`/`s.term`/`s.fit`/`s.view` son los del
  // panel con el foco, para que el panel de consolas, el tamaño y el menú sigan hablando de «la
  // consola de esta pestaña». El reparto es un árbol: { pane } | { dir: 'row'|'col', a, b, ratio }.
  /** Adjuntar una imagen: un marco con montaña y sol, dibujado (no depende de fuentes). */
  const ICON_IMAGE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.6" cy="6.4" r="1"/><path d="M2.5 11.5l3.5-3 2.5 2 2-1.7 3 2.7"/></svg>'
  /** @type {Session[]} */
  const sessions = [] // { id, alias, pub, panes: [pane], focus: pane, layout, box, side, panesEl, tab, status, list, collapsed, poll }
  /** @type {Session | null} */
  let active = null
  let counter = 0
  let paneCounter = 0

  /** El xterm de un panel ya montado (`mountTerm`). @param {Pane} p */
  const termOf = (p) => { if (!p.term) throw new Error('the pane has no terminal yet'); return p.term }
  /** El ajuste de tamaño de un panel ya montado. @param {Pane} p */
  const fitOf = (p) => { if (!p.fit) throw new Error('the pane has no terminal yet'); return p.fit }
  /** La conexión de un panel ya conectado (`connectPane`). @param {Pane} p */
  const agentOf = (p) => { if (!p.agent) throw new Error('the pane is not connected yet'); return p.agent }

  /** El árbol, con los `consoleId` en las hojas (para recordarlo al recargar). */
  /** @param {Pane} p */
  const consoleOf = (p) => p.agent?.consoleId
  const persist = () => saveTabs(sessions.flatMap((s) => {
    const consoleId = s.agent?.consoleId
    return consoleId ? [{ sub: s.pub, alias: s.alias, consoleId, layout: layoutIds(s.layout, consoleOf) }] : []
  }))

  /** Las consolas abiertas en cualquier panel de cualquier pestaña. */
  const openEverywhere = () => new Set(sessions.flatMap((x) => x.panes.flatMap((p) => p.agent?.consoleId || [])))

  /**
   * @param {Session} s
   * @param {boolean} [collapsed]
   * @returns {Pane}
   */
  function newPane (s, collapsed = true) {
    // Cada panel lleva SU panel de consolas (dueño, 2026-10-08): elige, abre y cierra para ese panel.
    const paneEl = el(`<div class="pane" data-testid="pane"><div class="side" data-testid="pane-side" hidden></div><span class="cur-arrow" data-testid="current-arrow" aria-hidden="true" hidden></span><div class="pane-tools">
      <button data-p="image" data-testid="pane-image" title="${esc(t('image_add'))}" aria-label="${esc(t('image_add'))}">${ICON_IMAGE}</button>
      <button data-p="right" title="${esc(t('split_right'))}" aria-label="${esc(t('split_right'))}">◫</button>
      <button data-p="down" title="${esc(t('split_down'))}" aria-label="${esc(t('split_down'))}">⊟</button>
      <button data-p="close" title="${esc(t('close_pane'))}" aria-label="${esc(t('close_pane'))}">×</button>
    </div><input class="pane-file" data-testid="pane-file" type="file" accept="image/*" hidden><aside class="about" data-testid="about" hidden></aside><div class="term"></div></div>`)
    /** @type {Pane} */
    const p = { id: ++paneCounter, s, collapsed, el: paneEl, view: $(paneEl, '.term'), about: $(paneEl, '.about'), side: $(paneEl, '.side'), arrow: $(paneEl, '.cur-arrow') }
    wireAbout(s, p)
    p.side.addEventListener('scroll', () => placeArrow(p), { passive: true })
    wireSide(s, p)
    p.el.addEventListener('pointerdown', () => focusPane(s, p), true)
    $(p.el, '.pane-tools').addEventListener('click', (e) => {
      const a = targetOf(e).closest('button')?.dataset.p; if (!a) return
      e.stopPropagation()
      if (a === 'image') picker.click()
      else if (a === 'close') closePane(s, p)
      else splitPane(s, p, a === 'right' ? 'row' : 'col', null)
    })
    // ADJUNTAR UNA IMAGEN: con el botón (en el teléfono abre la galería o la cámara), pegándola
    // o soltándola encima. Va a la máquina y su ruta se escribe en la consola.
    const picker = /** @type {HTMLInputElement} */ ($(p.el, '.pane-file'))
    picker.addEventListener('change', () => { const f = picker.files?.[0]; picker.value = ''; if (f) attachImage(s, p, f) })
    p.el.addEventListener('paste', (e) => {
      const f = imageIn(e.clipboardData); if (!f) return
      e.preventDefault(); e.stopPropagation()
      attachImage(s, p, f)
    }, true)
    p.el.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault() })
    p.el.addEventListener('drop', (e) => {
      const f = imageIn(e.dataTransfer); if (!f) return
      e.preventDefault()
      attachImage(s, p, f)
    })
    s.panes.push(p)
    return p
  }

  /**
   * La ruta tal como se escribe en la consola: entre comillas si lleva algo que la shell partiría.
   * @param {string} file
   */
  const typedPath = (file) => (/^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replace(/'/g, `'\\''`)}'`)

  /**
   * @param {Session} s
   * @param {Pane} p
   * @param {File} file
   */
  async function attachImage (s, p, file) {
    const agent = p.agent
    const term = p.term
    if (!agent?.consoleId || !term) { hint.textContent = t('image_no_console'); return }
    if (p.sending) { hint.textContent = t('image_busy'); return }
    p.sending = true
    /** @param {string} text */
    const said = (text) => { if (active === s) { hint.textContent = text; hint.title = '' } }
    said(t('image_sending', 0))
    try {
      const bytes = await prepareImage(file)
      const where = await agent.sendImage(bytes, { onProgress: (sent, total) => said(t('image_sending', Math.round(sent * 100 / total))) })
      // `paste` y no `input`: un programa que pidió pegado entre corchetes (Claude Code) recibe
      // la ruta como algo pegado, que es como reconoce un archivo.
      term.paste(typedPath(where) + ' ')
      said(t('image_sent'))
      try { term.focus() } catch {}
    } catch (e) {
      /** @type {Record<string, string>} */
      const texts = { timeout: 'image_old', 'too-big': 'image_big', 'not-image': 'image_not', 'needs-direct-or-config': 'needs_direct' }
      const code = codeOf(e)
      const known = code ? texts[code] : undefined
      said(known ? t(known) : t('image_fail') + messageOf(e))
    } finally { p.sending = false }
  }

  /**
   * ENLACES Y RUTAS de la consola (src/links.js): se subrayan al pasar por encima, Ctrl+clic (⌘ en
   * macOS) los abre, y el clic derecho (o un toque, en una pantalla táctil) da a elegir. Una ruta
   * es de la MÁQUINA, no de este aparato: se trae por la sesión (`fetchFile`) y se abre aquí.
   * @param {Session} s
   * @param {Pane} p
   */
  function wireLinks (s, p) {
    const term = termOf(p)
    term.registerLinkProvider({
      provideLinks (y, done) {
        const line = term.buffer.active.getLine(y - 1)
        if (!line) return done(undefined)
        const found = findLinks(line.translateToString(true))
        if (!found.length) return done(undefined)
        done(found.map((l) => ({
          text: l.text,
          range: { start: { x: l.start + 1, y }, end: { x: l.end, y } },
          decorations: { underline: true, pointerCursor: true },
          hover: () => { p.hoverLink = l },
          leave: () => { if (p.hoverLink === l) p.hoverLink = null },
          activate: (e) => {
            if (e.ctrlKey || e.metaKey) return openLink(s, p, l)
            // Un toque en una pantalla táctil no tiene Ctrl: da a elegir.
            if (/** @type {MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }} */ (e).sourceCapabilities?.firesTouchEvents) linkMenu(s, p, l, e.clientX, e.clientY)
          }
        })))
      }
    })
    // Clic derecho: el enlace de debajo y, si hay algo seleccionado, Copiar y Copiar sin saltos.
    p.view.addEventListener('contextmenu', (e) => {
      if (!p.hoverLink && !term.hasSelection()) return
      e.preventDefault()
      linkMenu(s, p, p.hoverLink, e.clientX, e.clientY)
    })
  }

  /**
   * `file://` es una ruta de la máquina, no un enlace que el navegador pueda abrir.
   * @param {FoundLink} l
   */
  const asPath = (l) => l.kind === 'path' ? l.target : /^file:\/\//i.test(l.target) ? decodeURIComponent(l.target.replace(/^file:\/\/[^/]*/i, '')) : null

  /**
   * @param {Session} s
   * @param {Pane} p
   * @param {FoundLink} l
   * @param {{ download?: boolean }} [opts]
   */
  function openLink (s, p, l, { download = false } = {}) {
    const file = asPath(l)
    if (file == null) { window.open(l.target, '_blank', 'noopener'); return }
    openFile(s, p, file, { download })
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   * @param {FoundLink | null | undefined} l
   * @param {number} x
   * @param {number} y
   */
  function linkMenu (s, p, l, x, y) {
    document.querySelector('.cmenu')?.remove()
    const file = l && asPath(l)
    // La selección se lee al abrir el menú: el clic sobre una entrada no debe cambiarla.
    const selected = p.term?.hasSelection() ? p.term.getSelection() : ''
    const m = el(`<div class="cmenu" data-testid="link-menu" style="left:${x}px;top:${y}px">
      ${l ? `<button data-a="open">${t(file == null ? 'link_open_url' : 'link_open')}</button>
      ${file == null ? '' : `<button data-a="download">${t('link_download')}</button>`}
      <button data-a="copy">${t(file == null ? 'link_copy_url' : 'link_copy_path')}</button>` : ''}
      ${selected ? `<button data-a="copy-sel" data-testid="menu-copy">${t('copy')}</button>
      <button data-a="copy-unwrapped" data-testid="menu-copy-unwrapped">${t('copy_unwrapped')}</button>` : ''}
    </div>`)
    /** @param {string} text */
    const write = (text) => navigator.clipboard.writeText(text).then(() => { hint.textContent = t('link_copied') }, (err) => { hint.textContent = err.message })
    m.addEventListener('click', (e) => {
      const a = targetOf(e).dataset.a
      m.remove()
      // Abrir, descargar y copiar el enlace solo salen en el menú si hay enlace (`l`).
      if (l && (a === 'open' || a === 'download')) openLink(s, p, l, { download: a === 'download' })
      if (l && a === 'copy') write(file ?? l.target)
      if (a === 'copy-sel') write(selected)
      if (a === 'copy-unwrapped') write(unwrap(selected))
    })
    document.body.appendChild(m)
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0)
  }

  /** Lo que el navegador enseña en una pestaña; lo demás se descarga. */
  const VIEWABLE = /^(?:application\/pdf|image\/|text\/plain|application\/json|text\/csv|audio\/|video\/)/

  /**
   * @param {Session} s
   * @param {Pane} p
   * @param {string} file
   * @param {{ download?: boolean }} [opts]
   */
  async function openFile (s, p, file, { download = false } = {}) {
    const agent = p.agent
    if (!agent?.consoleId) { hint.textContent = t('file_no_console'); return }
    /** @param {string} text */
    const said = (text) => { if (active === s) { hint.textContent = text; hint.title = '' } }
    // La pestaña se abre YA, con el clic: abierta después de esperar, el navegador la bloquea.
    const tab = download ? null : window.open('', '_blank')
    said(t('file_fetching', 0))
    try {
      const got = await agent.fetchFile(file, { onProgress: (n, total) => said(t('file_fetching', total ? Math.round(n * 100 / total) : 100)) })
      const type = mimeOf(got.name)
      const url = URL.createObjectURL(new Blob([got.bytes], { type }))
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      if (tab && VIEWABLE.test(type)) tab.location.href = url
      else {
        tab?.close()
        const a = document.createElement('a')
        a.href = url; a.download = got.name
        document.body.appendChild(a); a.click(); a.remove()
      }
      said(t('file_ready', got.name))
    } catch (e) {
      tab?.close()
      /** @type {Record<string, string>} */
      const texts = { timeout: 'file_old', 'no-file': 'file_none', 'is-dir': 'file_dir', 'not-file': 'file_none', 'too-big': 'file_big', 'no-read': 'file_noread', 'no-cwd': 'file_nocwd', changed: 'file_changed', 'needs-direct-or-config': 'needs_direct' }
      const code = codeOf(e)
      const known = code ? texts[code] : undefined
      said(known ? t(known) : t('file_fail') + messageOf(e))
    }
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function focusPane (s, p) {
    if (s.focus === p) return
    s.focus = p
    for (const x of s.panes) x.el.classList.toggle('focus', x === p)
    try { p.term?.focus() } catch {}
  }

  /**
   * Pinta el árbol en `.panes`: los elementos de los paneles se REUBICAN (el xterm no se vuelve a montar).
   * @param {Session} s
   */
  function renderLayout (s) {
    /** @type {(n: import('./types').Layout<Pane>) => HTMLElement} */
    const build = (n) => {
      if ('pane' in n) return n.pane.el
      const box = el(`<div class="split dir-${n.dir}"></div>`)
      const a = build(n.a); const b = build(n.b)
      const bar = el('<div class="divider" role="separator"></div>')
      box.append(a, bar, b)
      const apply = () => { a.style.flex = `${n.ratio} 1 0`; b.style.flex = `${1 - n.ratio} 1 0` }
      apply()
      // Arrastrar el divisor cambia el reparto; los xterm se ajustan por su ResizeObserver.
      bar.addEventListener('pointerdown', (e) => {
        e.preventDefault(); bar.setPointerCapture(e.pointerId)
        const r = box.getBoundingClientRect()
        /** @param {PointerEvent} ev */
        const move = (ev) => {
          const f = n.dir === 'row' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height
          n.ratio = clampRatio(f); apply()
        }
        const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); persist() }
        bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up)
      })
      return box
    }
    const root = build(s.layout)
    // La raíz ocupa todo: un panel que venía de una división trae puesto su reparto (la mitad), y
    // al quedarse solo dejaba vacío el sitio del que se cerró.
    root.style.flex = ''
    s.panesEl.replaceChildren(root)
    for (const p of s.panes) p.el.classList.toggle('focus', p === s.focus)
    s.panesEl.classList.toggle('single', s.panes.length === 1)
  }

  /**
   * Divide el panel `p`: a la derecha (`row`) o abajo (`col`), con la consola `consoleId` o —sin
   * ella— con una libre que no esté abierta en ningún panel, o una nueva.
   * @param {Session} s
   * @param {Pane} p
   * @param {'row' | 'col'} dir
   * @param {string | null} consoleId
   */
  async function splitPane (s, p, dir, consoleId) {
    const q = newPane(s, p.collapsed)
    splitLeaf(s.layout, p, dir, q)
    renderLayout(s)
    focusPane(s, q)
    await connectPane(s, q, consoleId)
    persist(); refresh(s)
  }

  /**
   * Cierra el panel `p` (la consola sigue viva en la máquina). El último no se cierra: para eso está la pestaña.
   * @param {Session} s
   * @param {Pane} p
   */
  function closePane (s, p) {
    if (s.panes.length === 1) { hint.textContent = t('pane_last'); return }
    if (!removeLeaf(s.layout, p)) return
    try { p.agent?.disconnect() } catch {}
    p.resizeObs?.disconnect()
    try { p.term?.dispose() } catch {}
    p.el.remove()
    s.panes.splice(s.panes.indexOf(p), 1)
    if (s.focus === p) { s.focus = null; focusPane(s, s.panes[0]) }
    renderLayout(s); persist(); refresh(s)
  }

  // Al cambiar de pestaña no se toca el tamaño de nadie (§ tamaño: la pantalla lo toma al abrir o
  // cambiar de consola, o con «Ajustar a esta pantalla»).
  /** @param {Session | null} s */
  function setActive (s) {
    active = s
    for (const x of sessions) {
      x.box.style.display = x === s ? 'flex' : 'none'
      x.tab.classList.toggle('on', x === s)
    }
    if (s?.term) { try { s.term.focus() } catch {} }
  }

  /** @param {Session} s */
  function removeSession (s) {
    clearInterval(s.poll)
    for (const p of s.panes) { p.resizeObs?.disconnect(); try { p.term?.dispose() } catch {} }
    s.box.remove(); s.tab.remove()
    const i = sessions.indexOf(s); if (i >= 0) sessions.splice(i, 1)
    persist()
    if (active === s) setActive(sessions[sessions.length - 1] || null)
  }
  // La × de la pestaña SUELTA las consolas (siguen vivas en la máquina; dueño, 2026-10-07: cerrar la
  // pestaña nunca cierra la consola) y quita la pestaña. Una consola se cierra desde el panel.
  /** @param {Session} s */
  function closeSession (s) { for (const p of s.panes) { try { p.agent?.disconnect() } catch {} } removeSession(s) }

  /** @param {Session} s */
  function renderTab (s) {
    s.tab = el(`<button class="tab" data-testid="term-tab"><span class="dot"></span><span class="tlabel" title="${esc(s.alias)}">${esc(s.alias.split(' · ')[0])}</span><span class="x" title="${t('close_tab')}">×</span></button>`)
    s.tab.addEventListener('click', (e) => { if (!targetOf(e).classList.contains('x')) setActive(s) })
    $(s.tab, '.x').addEventListener('click', (e) => { e.stopPropagation(); closeSession(s) })
    tabsEl.appendChild(s.tab)
  }
  /**
   * @param {Session} s
   * @param {'conn' | 'ok' | 'err'} state
   */
  function setTabState (s, state) { // 'conn' | 'ok' | 'err'
    $(s.tab, '.dot').className = 'dot ' + state
    s.tab.title = state === 'err' ? (s.status || 'error') : ''
  }

  /**
   * El tamaño que cabe en el panel `p` de esta pantalla.
   * @param {Pane} p @returns {{ cols: number, rows: number }}
   */
  const fitted = (p) => { const term = termOf(p); return fitOf(p).proposeDimensions() || { cols: term.cols, rows: term.rows } }

  /**
   * La vista sigue el tamaño de la consola: si otra pantalla lo tiene, se muestra a ese tamaño (con
   * desplazamiento), sin encogerla.
   * @param {Pane} p
   * @param {ConsoleInfo | null | undefined} info
   */
  function follow (p, info) {
    if (!info?.cols || !info?.rows) return
    const term = termOf(p)
    if (info.cols !== term.cols || info.rows !== term.rows) { try { term.resize(info.cols, info.rows) } catch {} }
    markOverflow(p)
  }

  /**
   * UNA sola barra de desplazamiento. Si la consola no cabe en el panel (su tamaño lo tiene otra
   * pantalla), el panel se desplaza para llegar a lo que queda fuera, y la barra del historial de
   * xterm se esconde: con las dos a la vez no se sabía cuál mover. El historial sigue con la rueda
   * o el dedo. Al dejar de caber se va al final, que es donde está el cursor.
   * @param {Pane} p
   */
  function markOverflow (p) {
    requestAnimationFrame(() => {
      const v = p.view
      if (!v?.isConnected) return
      const over = v.scrollHeight > v.clientHeight + 1 || v.scrollWidth > v.clientWidth + 1
      if (over === v.classList.contains('over')) return
      v.classList.toggle('over', over)
      if (over) v.scrollTop = v.scrollHeight
    })
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function mountTerm (s, p) {
    const agent = agentOf(p)
    const term = p.term = new Terminal({ fontSize: 14, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', cursorBlink: true, theme: { background: '#0f1416', foreground: '#dfe3e6', cursor: '#81cfff', selectionBackground: '#004c6b' } })
    const fit = p.fit = new FitAddon(); term.loadAddon(fit)
    p.view.replaceChildren()
    term.open(p.view); fit.fit()
    wireLinks(s, p)
    agent.onData = (d) => term.write(d)
    agent.onExit = (code, why) => {
      if (why?.closedBy === 'other') return closedByOther(s, p, why.id)
      term.write(`\r\n${t('exited', code)}\r\n`); persist(); refresh(s)
    }
    agent.onMeta = (info) => { p.meta = info; follow(p, info); renderAbout(s, p); done.one(s.pub, info) }
    term.onData((d) => agent.input(d))
    // Cambió el espacio del panel (girar el teléfono, redimensionar, aparecer o colapsar el panel
    // de consolas, mover un divisor): se le dice al agente, que lo aplica solo si el tamaño es de
    // este panel; si no, la vista sigue al tamaño de la consola.
    let pending = false
    p.onResize = () => {
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        if (active === s && p.agent?.consoleId) { const d = fitted(p); p.agent.resize(d.cols, d.rows) }
        markOverflow(p)
      })
    }
    p.resizeObs = new ResizeObserver(p.onResize)
    p.resizeObs.observe(p.view)
  }

  // ---- El panel de consolas: el mismo de la app de escritorio ----

  /** ⤢ «Usar el tamaño de esta pantalla»: una flecha diagonal doble, dibujada (no depende de fuentes). */
  const ICON_SIZE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-11 11"/></svg>'

  /**
   * Las líneas de una consola en el panel: máquina, carpeta y título del programa. Ni la tarea ni las notas: esas van solo en la tarjeta.
   * @param {ConsoleInfo} c
   */
  function linesOf (c) {
    const l = panelLines(c.title, c.cwd, c.host)
    return [l.host, l.dir && shortTitle(l.dir), l.name].filter(Boolean)
  }

  /**
   * Esas líneas como filas del panel abierto; el número va con la primera.
   * @param {ConsoleInfo} c
   * @param {number} i
   * @param {string | null | undefined} mine
   */
  function rows (c, i, mine) {
    const [first, ...more] = linesOf(c)
    const head = `${c.id === mine ? '● ' : ''}${numOf(c, i)}${first ? ' · ' + esc(first) : ''}`
    return `<span>${head}</span>` + more.map((l) => `<span>${esc(l)}</span>`).join('')
  }


  /**
   * Una ruta para el panel: lo que importa es la carpeta final, así que se recorta POR LA
   * IZQUIERDA, por carpetas enteras, hasta `max` caracteres.
   * @param {string} text
   * @param {number} [max]
   */
  function shortTitle (text, max = 24) {
    if (text.length <= max) return text
    const parts = text.split('/')
    // `split` siempre da al menos un trozo, y el bucle solo saca mientras quedan.
    let out = /** @type {string} */ (parts.pop())
    while (parts.length && out.length + parts[parts.length - 1].length + 1 <= max - 1) out = /** @type {string} */ (parts.pop()) + '/' + out
    return '…/' + (out.length > max - 2 ? '…' + out.slice(-(max - 3)) : out)
  }

  /**
   * Número fijo (lo da el agente ≥ 0.12); con uno anterior, la posición.
   * @type {(c: ConsoleInfo, i: number) => number}
   */
  const numOf = (c, i) => c.n ?? i + 1

  /** La llave de este aparato: con ella se reconoce, en `sizeBy`, si el tamaño es nuestro. */
  const myDevice = () => link?.id?.me?.publickey || null

  /**
   * @param {Session} s
   * @param {ConsoleInfo} c
   * @param {Pane} p
   */
  function where (s, c, p) {
    const inPane = s.panes.some((p) => p.agent?.consoleId === c.id)
    const others = (c.watchers || []).length - (inPane ? 1 : 0)
    let w = t('console_free')
    if ((c.watchers || []).some((v) => v.origin === 'local')) w = t('console_local')
    else if (others > 0) w = t('console_other')
    else if (inPane) w = t('console_here')
    // Quién puso el tamaño, si la miran varias pantallas.
    const b = c.sizeBy
    if (b && c.id !== p.agent?.consoleId && (c.watchers || []).length > 1) {
      const who = sizeWho(b)
      w += ` · ${t('size_label')}: ${who}`
    }
    return w
  }


  /**
   * La consola del panel `p` (con su número), tal como la cuenta el agente.
   * @param {Session} s
   * @param {Pane} p
   * @returns {{ c: ConsoleInfo, n: number } | null}
   */
  function current (s, p) {
    const list = s.list || []
    const i = list.findIndex((x) => x.id === p.agent?.consoleId)
    return i < 0 ? null : { c: list[i], n: numOf(list[i], i) }
  }

  /** @param {ConsoleInfo['sizeBy']} b */
  function sizeWho (b) {
    return b?.device && b.device === myDevice() ? t('size_here') : b?.origin === 'local' ? t('size_window') : t('size_device')
  }

  /**
   * El estado de una consola, que da el agente (≥ 0.17): `busy` = está trabajando (un agente de
   * IA lo dice en su título; para lo demás, salida sostenida); `doneAt` = terminó, o pidió
   * atención, y nadie ha entrado ni tecleado desde entonces.
   * @param {ConsoleInfo} c
   */
  const actClass = (c) => c.activity === 'busy' ? ' busy' : c.doneAt ? ' done' : ''
  /** @param {ConsoleInfo} c */
  const actText = (c) => c.activity === 'busy' ? ` · ${t('act_busy')}` : c.doneAt ? ` · ${t('act_done')}` : ''

  /**
   * El panel de consolas de CADA panel de la pestaña: la lista es de la máquina, la marcada es la suya.
   * @param {Session} s
   */
  function renderSide (s) { for (const p of s.panes) renderPaneSide(s, p) }

  /**
   * La flecha de la consola activa: un triángulo que sale del borde del panel, a la altura de su
   * consola, y apunta a la terminal. Va fuera del panel (que recorta lo que se sale) y lo sigue
   * cuando se desplaza; si la activa queda fuera de la vista, no se enseña.
   * @param {Pane} p
   */
  function placeArrow (p) {
    const on = p.side.hidden ? null : p.side.querySelector('.sbtn.num.on, .srow.item.on')
    if (!on) { p.arrow.hidden = true; return }
    const box = p.el.getBoundingClientRect()
    const side = p.side.getBoundingClientRect()
    const r = on.getBoundingClientRect()
    const mid = r.top + r.height / 2
    if (mid < side.top || mid > side.bottom) { p.arrow.hidden = true; return }
    p.arrow.style.top = `${mid - box.top}px`
    p.arrow.style.left = `${side.right - box.left}px`
    p.arrow.hidden = false
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function renderPaneSide (s, p) {
    if (p.drag?.on) return             // a media arrastrada no se repinta: se llevaría lo que se arrastra
    const list = s.list || []
    const cur = current(s, p)
    const pinTitle = cur ? t('pin_title', cur.n) : t('pin_here')
    const mine = p.agent?.consoleId
    /** @param {ConsoleInfo} c */
    const inPane = (c) => c.id !== mine && s.panes.some((x) => x.agent?.consoleId === c.id) ? ' here' : ''
    const side = p.side
    side.classList.toggle('collapsed', p.collapsed)
    if (p.collapsed) {
      side.innerHTML = `
        <button class="sbtn" data-act="expand" title="${esc(t('panel_open'))}">»</button>
        <button class="sbtn" data-act="new" title="${esc(t('new_console'))}">+</button>
        <button class="sbtn pin" data-act="pin" title="${esc(pinTitle)}" aria-label="${esc(pinTitle)}" ${cur ? '' : 'disabled'}>${ICON_SIZE}</button>
        ${list.map((c, i) => `<button class="sbtn num${c.id === mine ? ' on' : ''}${inPane(c)}${actClass(c)}" data-id="${esc(c.id)}" title="${esc((linesOf(c).join('\n') || String(numOf(c, i))) + actText(c))}">${numOf(c, i)}</button>`).join('')}`
    } else {
      side.innerHTML = `
        <div class="srow head"><button class="sbtn" data-act="collapse" title="${esc(t('panel_close'))}">«</button><b>${t('consoles')}</b></div>
        <div class="srow"><span class="grow">${t('new_console')}</span><button class="sbtn" data-act="new">+</button></div>
        ${cur ? `<div class="srow"><span class="grow" data-testid="panel-size">${cur.c.cols}×${cur.c.rows}</span><button class="sbtn pin" data-act="pin" title="${esc(pinTitle)}" aria-label="${esc(pinTitle)}">${ICON_SIZE}</button></div>` : ''}
        ${list.map((c, i) => `<div class="srow item${c.id === mine ? ' on' : ''}${inPane(c)}${actClass(c)}" data-id="${esc(c.id)}">
          <span class="grip" aria-hidden="true">⠿</span>
          <button class="pick" data-id="${esc(c.id)}" title="${esc(c.title || '')}">${rows(c, i, mine)}<small>${esc(where(s, c, p) + actText(c))}</small></button>
          <button class="sbtn" data-kill="${esc(c.id)}" title="${esc(t('kill_console'))}">×</button>
        </div>`).join('')}`
    }
    placeArrow(p)
    renderAbout(s, p)
  }

  // ---- La tarjeta «de qué va»: el título de la consola y su nota, flotando arriba a la derecha ----

  const SS_ABOUT = 'dotrino-terminal:about-folded'
  let aboutFolded = (() => { try { return localStorage.getItem(SS_ABOUT) === '1' } catch { return false } })()

  /**
   * La consola del panel, con lo último que dijo el agente de ella (`meta` llega antes que la lista).
   * @param {Session} s
   * @param {Pane} p
   * @returns {ConsoleInfo | null}
   */
  function aboutOf (s, p) {
    const id = p.agent?.consoleId
    if (!id) return null
    return p.meta?.id === id ? p.meta : current(s, p)?.c || null
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function renderAbout (s, p) {
    const box = p.about
    if (!box) return
    const c = aboutOf(s, p)
    if (!c) { box.hidden = true; p.editing = null; return }
    // A media edición no se repinta: se llevaría lo que se está escribiendo. Sí si cambió de consola.
    if (p.editing) { if (p.editing === c.id) return; p.editing = null }
    box.hidden = false
    box.classList.toggle('folded', aboutFolded)
    if (aboutFolded) {
      box.innerHTML = `<button class="about-btn" data-a="show" data-testid="about-show" title="${esc(t('about_show'))}" aria-label="${esc(t('about_show'))}" aria-expanded="false">i</button>`
      return
    }
    const n = current(s, p)?.n ?? c.n ?? ''
    // Arriba, las mismas líneas que el panel abierto: usuario@máquina, carpeta y título del programa.
    const note = c.note || ''
    const task = c.task || ''
    // La tarea la pone el programa de dentro: aquí se lee y se quita, no se edita. La nota es de la persona.
    const taskBox = task ? `<div class="about-task" data-testid="about-task"><span>${esc(task)}</span><button class="about-btn" data-a="task-del" data-testid="about-task-del" title="${esc(t('about_task_del'))}" aria-label="${esc(t('about_task_del'))}">×</button></div>` : ''
    box.innerHTML = `
      <div class="about-head">
        <b class="about-n">${esc(String(n))}</b>
        <span class="about-titles"><span class="about-title" data-testid="about-title">${(linesOf(c).length ? linesOf(c) : [t('about_untitled')]).map((l) => `<span>${esc(l)}</span>`).join('')}</span><small class="about-where" data-testid="about-where">${esc(where(s, c, p))}</small></span>
        <button class="about-btn" data-a="hide" data-testid="about-hide" title="${esc(t('about_hide'))}" aria-label="${esc(t('about_hide'))}" aria-expanded="true">–</button>
      </div>
      ${taskBox}
      <div class="about-note${note ? '' : ' empty'}" data-testid="about-note">${esc(note || t('about_empty'))}</div>
      <div class="about-row"><span class="about-msg" data-testid="about-msg"></span><button class="about-act" data-a="edit" data-testid="about-edit">${esc(t(note ? 'about_edit' : 'about_add'))}</button></div>`
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function wireAbout (s, p) {
    const box = p.about
    const done = () => { p.editing = null; renderAbout(s, p); try { p.term?.focus() } catch {} }
    const save = async () => {
      const id = p.editing
      // Guardar solo se ofrece editando (el botón y Ctrl+Enter).
      if (!id) throw new Error('no note is being edited')
      const agent = agentOf(p)
      const text = /** @type {HTMLTextAreaElement} */ ($(box, 'textarea')).value.replace(/\s+$/, '')
      const msg = $(box, '.about-msg')
      try {
        const c = await agent.note(id, { text })
        if (agent.consoleId === c.id) p.meta = c
        done(); refresh(s)
      } catch (e) {
        // Lo escrito se queda en la caja: un fallo no se lleva la nota.
        msg.textContent = t(codeOf(e) === 'timeout' ? 'about_old' : 'about_fail')
      }
    }
    box.addEventListener('click', (e) => {
      const a = targetOf(e).closest('button')?.dataset.a; if (!a) return
      if (a === 'hide' || a === 'show') {
        aboutFolded = a === 'hide'
        try { localStorage.setItem(SS_ABOUT, aboutFolded ? '1' : '0') } catch {}
        for (const x of sessions) for (const q of x.panes) renderAbout(x, q)
        return
      }
      if (a === 'task-del') {
        const c = aboutOf(s, p); if (!c) return
        const agent = agentOf(p)
        agent.note(c.id, { task: '' }).then((r) => { if (agent.consoleId === r.id) p.meta = r; renderAbout(s, p); refresh(s) })
          .catch((e) => { const m = box.querySelector('.about-msg'); if (m) m.textContent = t(codeOf(e) === 'timeout' ? 'about_old' : 'about_fail') })
        return
      }
      if (a === 'cancel') return done()
      if (a === 'save') return save()
      if (a === 'edit') {
        const c = aboutOf(s, p); if (!c) return
        p.editing = c.id
        $(box, '.about-note').outerHTML = `<textarea class="about-text" data-testid="about-text" maxlength="4000" aria-label="${esc(t('about_title'))}" placeholder="${esc(t('about_ph'))}"></textarea>`
        $(box, '.about-row').innerHTML = `<span class="about-msg" data-testid="about-msg"></span><button class="about-act" data-a="cancel" data-testid="about-cancel">${esc(t('about_cancel'))}</button><button class="about-act primary" data-a="save" data-testid="about-save">${esc(t('about_save'))}</button>`
        const ta = /** @type {HTMLTextAreaElement} */ ($(box, 'textarea'))
        ta.value = c.note || ''
        ta.focus()
      }
    })
    // Ctrl+Enter guarda, Esc cancela; lo tecleado en la nota no llega a la consola.
    box.addEventListener('keydown', (e) => {
      if (!p.editing) return
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); done() }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() }
    })
  }

  // Una consola que termina (o toca la campana) suena con el trino, una vez. Lo que la máquina
  // empuja de la consola que miras y la lista de las demás pasan por el mismo sitio.
  // El trino de TERMINADO, no el de aviso: de oído se distingue «terminó» de «te avisan». En su
  // versión `low`, como el escritorio y las apps del teléfono: la original sonaba muy fuerte.
  const ring = () => playDone({ level: 'low' }).catch((e) => console.warn('ring: could not play', /** @type {Error} */ (e).name))
  const done = doneWatcher({ onRing: ring })

  /** @param {Session} s */
  async function refresh (s) {
    const agent = s.agent
    if (!agent?.rc?.key) return
    try { s.list = await agent.list(); renderSide(s) } catch (_) { return }
    done.list(s.pub, s.list)
  }

  /**
   * Pasar a otra consola (o a una nueva) en la misma conexión: toma el tamaño de esta pantalla.
   * @param {Session} s
   * @param {string | null} id  null: una nueva
   * @param {Pane | null} [p]
   */
  async function switchTo (s, id, p = s.focus) {
    if (!p) throw new Error('switchTo: the tab has no pane')
    const agent = agentOf(p)
    const term = termOf(p)
    if (id && id === agent.consoleId) return
    // Cada panel elige por su cuenta (dueño, 2026-10-08): la misma consola puede verse en dos
    // paneles a la vez, como en dos pantallas.
    const { cols, rows } = fitted(p)
    try {
      term.reset()
      try { term.resize(cols, rows) } catch {}
      const r = id ? await agent.attach(id, cols, rows) : await agent.open(cols, rows)
      follow(p, r.console)
      persist()
    } catch (e) {
      term.write(`\r\n\x1b[31m${codeOf(e) === 'no-console' ? t('console_gone') : errorText(e)}\x1b[0m\r\n`)
    }
    refresh(s); term.focus()
  }

  /**
   * Dejar la consola `id` por otra. A una que YA existe: primero una que no mire nadie; si todas
   * se miran, la primera igual. Una NUEVA solo si la máquina se queda sin ninguna (dueño,
   * 2026-10-07: vale para todo cliente remoto). Si la elegida ya no existía (el panel iba un
   * instante por detrás), se vuelve a elegir con la lista fresca, una vez. Devuelve si abrió una nueva.
   * @param {Session} s
   * @param {Pane} p
   * @param {string | null} id
   * @param {boolean} [fresh]
   * @returns {Promise<boolean>}
   */
  async function moveAway (s, p, id, fresh = false) {
    const agent = agentOf(p)
    /** @type {ConsoleInfo[]} */
    const list = fresh ? await agent.list().catch(() => []) : (s.list || [])
    const open = openEverywhere()
    const rest = list.filter((c) => c.id !== id && !open.has(c.id))
    const other = rest.find((c) => !(c.watchers || []).length) || rest[0]
    await switchTo(s, other?.id || null, p)
    const now = agent.consoleId
    if (now && now !== id) return !other
    if (fresh) return false
    return moveAway(s, p, id, true)
  }

  /**
   * Cerrar una consola. Si está en un panel de esta pestaña, ese panel pasa antes a otra (o a una nueva).
   * @param {Session} s
   * @param {string} id
   */
  async function killConsole (s, id) {
    for (const p of s.panes.filter((x) => x.agent?.consoleId === id)) await moveAway(s, p, id)
    s.agent?.kill(id)
    setTimeout(() => refresh(s), 200)
  }

  /**
   * OTRA pantalla cerró la consola de esta pestaña (el teléfono, una ventana de la máquina). La
   * pestaña no se queda muerta: pasa a una consola que ya existe, o a una nueva, y lo dice —
   * la misma regla que la ventana de la máquina (agente 0.24.1).
   * @param {Session} s
   * @param {Pane} p
   * @param {string | null} id
   */
  async function closedByOther (s, p, id) {
    const n = (s.list || []).find((c) => c.id === id)?.n ?? '?'
    const isNew = await moveAway(s, p, id, true)
    persist()
    if (active === s) hint.textContent = t(isNew ? 'closed_by_other_new' : 'closed_by_other', n)
  }

  /**
   * ⤢ «Usar el tamaño de esta pantalla»: la consola lo toma ahora. No queda fijado: lo cambia la
   * siguiente pantalla que la abra, se cambie a ella, pulse ⤢ o teclee.
   * @param {Session} s
   * @param {Pane} p
   */
  function takeSize (s, p) {
    const cur = current(s, p)
    if (!cur) return
    const term = termOf(p)
    const agent = agentOf(p)
    const { cols, rows } = fitted(p)
    try { term.resize(cols, rows) } catch {}
    agent.resize(cols, rows)
    agent.take()
    // Dicho en la línea de estado: si esta pantalla ya tenía el tamaño, no se ve otro cambio.
    hint.textContent = t('pinned_now', cur.n, cols, rows)
    setTimeout(() => refresh(s), 200)
    term.focus()
  }

  /**
   * Clic derecho (o mantener pulsado) sobre una consola: lo que se puede hacer con ella.
   * @param {Session} s
   * @param {Pane} p
   * @param {string} id
   * @param {number} x
   * @param {number} y
   */
  function consoleMenu (s, p, id, x, y) {
    document.querySelector('.cmenu')?.remove()
    // «Abrir aquí» solo sobra si este panel ya la tiene; a la derecha o abajo vale siempre.
    const mine = p.agent?.consoleId === id
    const m = el(`<div class="cmenu" style="left:${x}px;top:${y}px">
      <button data-a="here" ${mine ? 'disabled' : ''}>${t('open_here')}</button>
      <button data-a="right">${t('open_right')}</button>
      <button data-a="down">${t('open_down')}</button>
      <button data-a="kill">${t('kill_console')}</button>
    </div>`)
    m.addEventListener('click', (e) => {
      const a = targetOf(e).dataset.a
      m.remove()
      if (a === 'here') switchTo(s, id, p)
      if (a === 'right' || a === 'down') splitPane(s, p, a === 'right' ? 'row' : 'col', id)
      if (a === 'kill') killConsole(s, id)
    })
    document.body.appendChild(m)
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0)
  }

  /**
   * @param {Session} s
   * @param {Pane} p
   */
  function wireSide (s, p) {
    p.side.addEventListener('click', (e) => {
      if (p.dragged) { p.dragged = false; return }   // soltar tras arrastrar no es un clic
      const b = targetOf(e).closest('button'); if (!b) return
      if (b.dataset.act === 'expand' || b.dataset.act === 'collapse') { p.collapsed = !p.collapsed; renderPaneSide(s, p); return }
      if (b.dataset.act === 'new') return switchTo(s, null, p)
      if (b.dataset.act === 'pin') return takeSize(s, p)
      if (b.dataset.kill) return killConsole(s, b.dataset.kill)
      if (b.dataset.id) return switchTo(s, b.dataset.id, p)
    })
    /** @type {(target: HTMLElement, x: number, y: number) => void} */
    const menuAt = (target, x, y) => { const id = target.closest(/** @type {'div'} */ ('[data-id]'))?.dataset.id; if (id) consoleMenu(s, p, id, x, y) }
    p.side.addEventListener('contextmenu', (e) => { if (targetOf(e).closest('[data-id]')) { e.preventDefault(); menuAt(targetOf(e), e.clientX, e.clientY) } })
    // Mantener pulsado en el teléfono: lo mismo que el clic derecho.
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let hold
    p.side.addEventListener('touchstart', (e) => { const tt = e.touches[0]; hold = setTimeout(() => menuAt(targetOf(e), tt.clientX, tt.clientY), 550) }, { passive: true })
    for (const ev of ['touchend', 'touchmove', 'touchcancel']) p.side.addEventListener(ev, () => clearTimeout(hold), { passive: true })

    // ORDENAR ARRASTRANDO, solo en el panel ABIERTO: una consola se suelta sobre otra y toma su sitio.
    // Con ratón se arrastra la fila entera; con el dedo, por el asa ⠿, para que el resto de la fila
    // siga sirviendo para desplazar el panel. En la franja plegada NO se ordena con nada (dueño,
    // 2026-10-07, dos veces): los números solo se tocan, y la franja se desplaza. El orden es de la máquina.
    const ITEMS = '.srow.item'
    const unmark = () => { for (const el of p.side.querySelectorAll('.drop-before, .drop-after, .dragged')) el.classList.remove('drop-before', 'drop-after', 'dragged') }
    const endDrag = () => { p.drag = null; p.side.classList.remove('dragging'); unmark() }
    /** El `data-id` de una fila del panel (la plantilla se lo pone a todas). @param {HTMLElement} row */
    const idOf = (row) => /** @type {string} */ (row.dataset.id)
    p.side.addEventListener('pointerdown', (e) => {
      const target = targetOf(e)
      const item = target.closest(/** @type {'div'} */ (ITEMS))
      if (!item || e.button !== 0 || target.closest('[data-kill]')) return
      if (e.pointerType !== 'mouse' && !target.closest('.grip')) return
      p.drag = { id: idOf(item), y: e.clientY, pointer: e.pointerId, on: false, over: null }
    })
    p.side.addEventListener('pointermove', (e) => {
      const d = p.drag
      if (!d || e.pointerId !== d.pointer) return
      if (!d.on) {
        if (Math.abs(e.clientY - d.y) < 6) return      // un clic con el pulso flojo no es arrastrar
        d.on = true
        clearTimeout(hold)
        try { p.side.setPointerCapture(e.pointerId) } catch {}
        p.side.classList.add('dragging')
      }
      const items = [...p.side.querySelectorAll(/** @type {'div'} */ (ITEMS))]
      if (!items.length) return
      // La fila bajo el puntero; por encima de la primera o por debajo de la última, esa.
      const over = items.find((el) => e.clientY < el.getBoundingClientRect().bottom) || items[items.length - 1]
      const ids = items.map(idOf)
      unmark()
      items[ids.indexOf(d.id)]?.classList.add('dragged')
      d.over = idOf(over)
      const to = dropTarget(ids, d.id, d.over)
      if (to) over.classList.add(ids.indexOf(d.over) < ids.indexOf(d.id) ? 'drop-before' : 'drop-after')
    })
    p.side.addEventListener('pointerup', async (e) => {
      const d = p.drag
      if (!d || e.pointerId !== d.pointer) return
      const ids = (s.list || []).map((c) => c.id)
      endDrag()
      if (!d.on) return
      p.dragged = true; setTimeout(() => { p.dragged = false }, 0)
      const to = d.over && dropTarget(ids, d.id, d.over)
      if (!to) return renderPaneSide(s, p)
      try { s.list = await agentOf(p).move(d.id, to.before) } catch (err) { termOf(p).write(`\r\n\x1b[33m${codeOf(err) === 'timeout' ? t('move_old_agent') : messageOf(err)}\x1b[0m\r\n`) }
      renderPaneSide(s, p)
    })
    p.side.addEventListener('pointercancel', () => { if (p.drag) { endDrag(); renderPaneSide(s, p) } })
  }

  /**
   * Se engancha a la consola `target`, o abre una nueva si no hay `target`. Si `target` ya no
   * existe (la máquina se reinició, o alguien la cerró), lo dice en la pantalla y pasa a una que SÍ
   * exista —una que no mire nadie y no esté en otra pestaña, o la primera—; una nueva solo si la
   * máquina se quedó sin ninguna (dueño, 2026-10-07: vale para todo cliente remoto; antes aquí se
   * abría siempre una nueva y la máquina acababa con consolas de más).
   * @param {Session} s
   * @param {Pane} p
   * @param {string | null | undefined} target
   * @param {{ keep?: boolean }} [opts]
   */
  async function attachOrOpen (s, p, target, { keep = false } = {}) {
    const agent = agentOf(p)
    const { cols, rows } = fitted(p)
    try {
      const r = target ? await agent.attach(target, cols, rows, { keep }) : await agent.open(cols, rows)
      follow(p, r.console)
    } catch (e) {
      if (codeOf(e) !== 'no-console') throw e
      termOf(p).write(`\x1b[33m${t('console_gone')}\x1b[0m\r\n`)
      const open = openEverywhere()
      /** @type {ConsoleInfo[]} */
      const all = await agent.list().catch(() => [])
      const list = all.filter((c) => c.id !== target && !open.has(c.id))
      const other = list.find((c) => !(c.watchers || []).length) || list[0]
      const r = other ? await agent.attach(other.id, cols, rows) : await agent.open(cols, rows)
      follow(p, r.console)
    }
  }

  /**
   * Conecta el panel `p` a la máquina de `s` y lo engancha a `consoleId`; sin él, a una consola
   * que no mire nadie y no esté en ningún panel, o a una nueva.
   * @param {Session} s
   * @param {Pane} p
   * @param {string | null | undefined} consoleId
   */
  async function connectPane (s, p, consoleId) {
    /** @type {import('./types').Agent} */
    const agent = p.agent = link.mode === 'demo' ? new DemoAgentClient() : new AgentClient(link, { agentPubkey: s.pub, kind: AGENT_KIND })
    agent.askCode = ({ wrong }) => askMachineCode(s.alias, wrong)
    agent.onError = (e) => { s.status = errorText(e); setTabState(s, 'err'); if (active === s) hint.textContent = errorText(e) }
    // La máquina se reinició (sus sesiones viven en memoria) y el pilar ya volvió a saludar:
    // a la misma consola si sigue viva, o a otra diciéndolo.
    agent.onResumed = () => {
      attachOrOpen(s, p, agent.consoleId, { keep: true }).then(() => {
        persist()
        s.status = 'conectado'; setTabState(s, 'ok')
        if (active === s) hint.textContent = t('connected', s.alias)
      }).catch((e) => agent.onError(e))
    }
    await agent.connect()
    mountTerm(s, p)
    let target = consoleId
    if (!target) {
      const open = openEverywhere()
      target = (await agent.list()).find((c) => !(c.watchers || []).length && !open.has(c.id))?.id
    }
    await attachOrOpen(s, p, target)
    p.side.hidden = false               // el panel de consolas, solo con la máquina conectada
    renderPaneSide(s, p)
  }

  /**
   * Abre una pestaña con la máquina `pub`. Con `consoleId` se engancha a esa consola (al
   * recargar); sin él, a una consola libre de la máquina, o a una nueva si no hay.
   * @param {string} pub
   * @param {string} [alias]
   * @param {{ consoleId?: string, layout?: import('./types').SavedLayout }} [opts]
   */
  async function openConsole (pub, alias, { consoleId, layout } = {}) {
    const id = ++counter
    const box = el('<div class="term-wrap"><div class="panes"></div></div>'); box.style.display = 'none'
    // La pestaña y su primer panel se necesitan el uno al otro: `layout` y `tab` se ponen justo
    // después, al crear el panel (`newPane`) y la pestaña (`renderTab`), antes de usarlos.
    const s = /** @type {Session} */ (/** @type {unknown} */ ({ id, pub, alias: alias || `#${id} ${pub.slice(0, 8)}…`, status: 'conectando', list: [], panes: [], focus: null, box, panesEl: $(box, '.panes') }))
    // Lo del panel con el foco, con los nombres de siempre.
    Object.defineProperties(s, {
      agent: { get: () => s.focus?.agent },
      term: { get: () => s.focus?.term },
      fit: { get: () => s.focus?.fit },
      view: { get: () => s.focus?.view },
    })
    termsEl.appendChild(s.box)
    sessions.push(s)
    const first = newPane(s)
    s.focus = first
    s.layout = { pane: first }
    renderLayout(s)
    renderTab(s); setActive(s); setTabState(s, 'conn')
    hint.textContent = t('connecting', s.alias)
    try {
      // Como en la app de escritorio: una consola que no esté abierta en ninguna parte, antes
      // que crear otra.
      await connectPane(s, first, consoleId)
      persist()
      s.status = 'conectado'; setTabState(s, 'ok')
      if (active === s) hint.textContent = t('connected', s.alias)
      setActive(s)
      refresh(s)
      s.poll = setInterval(() => { if (active === s) refresh(s) }, 2000)
      // El reparto que había antes de recargar: los demás paneles, uno a uno.
      if (layout && !(typeof layout === 'string')) await restoreLayout(s, first, layout)
    } catch (e) {
      // Sin conexión no queda una pestaña vacía (ni al recargar, que las reabre): se quita y se
      // dice, con el enlace a la guía.
      for (const p of s.panes) { try { p.agent?.disconnect() } catch {} }
      removeSession(s)
      if (codeOf(e) === 'locked') { hint.textContent = t('code_needed', s.alias); hint.title = ''; return }
      hint.innerHTML = `${esc(t('conn_machine', s.alias))} <a href="${WIKI('terminal')}" target="_blank" rel="noopener">${t('how_link')}</a>`
      hint.title = errorText(e)
    }
  }

  /**
   * Reconstruye un reparto guardado a partir de su PRIMER panel (`first`, ya conectado a la primera
   * hoja): cada división se vuelve a hacer con la consola que tenía la otra rama; si ya no existe,
   * `attachOrOpen` elige otra y lo dice.
   * @param {Session} s
   * @param {Pane} first
   * @param {import('./types').SavedLayout} saved
   */
  async function restoreLayout (s, first, saved) {
    await restoreSaved(saved, first, async (pane, dir, ratio, consoleId) => {
      const q = newPane(s)
      splitLeaf(s.layout, pane, dir, q, ratio)
      renderLayout(s)
      // Un panel que no llega a conectarse se quita, y su rama no se sigue.
      try { await connectPane(s, q, consoleId); return q } catch { closePane(s, q); return null }
    })
    focusPane(s, first); persist(); refresh(s)
  }

  /** Vuelve a abrir las pestañas que había antes de recargar. */
  function restore () { for (const x of loadTabs()) openConsole(x.sub, x.alias, { consoleId: x.consoleId, layout: x.layout }) }

  // Al irse (recargar, cerrar), se SUELTAN las consolas: siguen vivas en la máquina.
  window.addEventListener('pagehide', () => { for (const x of sessions) for (const p of x.panes) { try { p.agent?.disconnect() } catch {} } })

  return { openConsole, restore, sessions }
}

// --- Pantalla: gestor multi-consola (modo vault externo) ---
/** @param {TerminalLink} link */
function terminalScreen (link) {
  const node = el(`
    <section class="card term-card">
      <div class="bar">
        <div id="tabs" class="tabs"></div>
        <div id="machines" class="machines">
          <span class="status">${t('machines_loading')}</span>
        </div>
      </div>
      <div id="terms" class="terms"></div>
      <span id="hint" class="status">${link.mode === 'self' ? t('self_hint') : t('linked_to', esc(('deviceId' in link && link.deviceId) || ''))}</span>
    </section>`)
  /** @param {string} sel */
  const qs = (sel) => $(node, sel)
  const tabsEl = qs('#tabs'); const termsEl = qs('#terms'); const hint = qs('#hint')
  const host = makeSessionHost({ tabsEl, termsEl, hint, link })
  host.restore()

  if (link.mode === 'demo') {
    const box = qs('#machines')
    box.innerHTML = `<span class="mlabel">${t('machines_title')}</span><div class="machine-list"><div class="machine-row" data-sub="${DEMO_MACHINE.sub}"><button class="machine" data-testid="machine-item"><span class="mdot on"></span>${DEMO_MACHINE.label} +</button></div></div>`
    $(box, '.machine').addEventListener('click', () => host.openConsole(DEMO_MACHINE.sub, DEMO_MACHINE.label))
    return node
  }

  // --- AUTODESCUBRIMIENTO: se pregunta a los miembros del acta qué son (`probeAgents`) y
  // se listan los que contestan como terminal, con el nombre que les puso el dueño. Una
  // máquina apagada no contesta y no sale; el re-sondeo la añade en cuanto se enciende.
  ;(async () => {
    const box = qs('#machines')
    let members
    try {
      const { WebSocketProxyClient } = await import('@dotrino/proxy-client')
      members = await listAgentsByLabel(link.id)
      _probeClient = new WebSocketProxyClient({ url: ('proxy' in link && link.proxy) || 'wss://proxy.dotrino.com', autoReconnect: true, acceptDirectFrom: () => false })
      await _probeClient.connect()
    } catch {
      box.innerHTML = `<span class="status">${t('machines_err')}</span>`
      return
    }
    /** @type {Map<string, HTMLElement>} */
    const seen = new Map() // sub → fila: las que alguna vez contestaron como terminal
    const holderOf = () => {
      const holder = box.querySelector('.machine-list')
      if (holder) return holder
      box.innerHTML = `<span class="mlabel">${t('machines_title')}</span><div class="machine-list"></div>`
      return $(box, '.machine-list')
    }
    // Página administrativa (§5.1): dice lo que pasa y enlaza la guía; cómo se instala y se
    // pone en marcha vive en el wiki (§9.2), no aquí.
    const showNone = () => {
      box.innerHTML = `<p class="status" data-testid="no-machines">${t('machines_none')} <a href="${WIKI('terminal')}" target="_blank" rel="noopener">${t('how_link')}</a></p>`
    }
    const update = async () => {
      if (!_probeClient) return
      const found = await probeAgents(_probeClient, members.map((m) => m.sub), { kind: AGENT_KIND })
      for (const m of members) {
        if (found.get(m.sub)?.kind !== AGENT_KIND || seen.has(m.sub)) continue
        const deviceId = await keyLabel(m.sub)
        const name = m.label ? `${m.label} · ${deviceId}` : deviceId
        const row = el(`<div class="machine-row" data-sub="${esc(m.sub)}">
          <button class="machine" data-testid="machine-item" title="${esc(t('machine_open', name))}"><span class="mdot"></span>${esc(m.label || deviceId)} +</button>
        </div>`)
        $(row, '.machine').addEventListener('click', () => host.openConsole(m.sub, name))
        holderOf().appendChild(row)
        seen.set(m.sub, row)
      }
      for (const [sub, row] of seen) {
        const on = found.has(sub)
        const dot = $(row, '.mdot')
        dot.className = 'mdot ' + (on ? 'on' : 'off')
        dot.title = on ? t('machine_online') : t('machine_offline')
      }
      if (!seen.size) showNone()
    }
    await update()
    // Re-sondeo: añade la máquina que se enciende y apaga el punto de la que se cierra.
    _probeTimer = setInterval(update, 30000)
  })()

  return node
}

document.documentElement.lang = lang
render()

// --- Service worker ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
      setInterval(() => reg.update(), 30 * 60 * 1000)
    }).catch(() => {})
  })
}
