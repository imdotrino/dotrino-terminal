/**
 * Lo que este paquete añade a `@dotrino/remote-agent`: las consolas. Se prueba con sesiones
 * de mentira y un PTY de verdad. Lo que se fija es la promesa de las sesiones persistentes:
 * irse no mata la shell, y al volver se ve la pantalla como estaba.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { serveSession, makeHub, loadPty } from '../index.js'

/** Una sesión como la que entrega `onSession`, sin transporte ni cifrado. */
function fakeSession () {
  const h = { message: [], close: [] }
  const sent = []
  return {
    sent,
    on (ev, cb) { h[ev].push(cb); return this },
    async send (p) { sent.push(p) },
    close () { for (const cb of h.close) cb() },
    deliver (msg) { for (const cb of h.message) cb(msg) },
    out () { return this.sent.filter((p) => p.type === 'out' || p.type === 'replay').map((p) => p.data).join('') }
  }
}

const until = async (cond, ms = 5000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const hub = () => makeHub(loadPty(), { shell: '/bin/sh' })

test('abre una consola, ejecuta lo que se escribe y devuelve la salida', async () => {
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached' && p.fresh))
  s.deliver({ type: 'input', data: 'echo dotrino-$((40+2))\r' })
  await until(() => s.out().includes('dotrino-42'))
  h.killAll()
})

test('irse NO mata la consola, y al volver se ve lo que había en pantalla', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  a.deliver({ type: 'input', data: 'echo antes-de-irme\r' })
  await until(() => a.out().includes('antes-de-irme\r\n'))
  a.close()                                             // el navegador se fue

  assert.equal(h.list().length, 1, 'la consola sigue viva')
  assert.equal(h.list()[0].viewers, 0, 'y sin nadie mirando')

  const b = fakeSession(); serveSession(b, h)             // otro aparato, o el mismo tras recargar
  b.deliver({ type: 'list' })
  await until(() => b.sent.some((p) => p.type === 'consoles'))
  assert.deepEqual(b.sent.find((p) => p.type === 'consoles').list.map((c) => c.id), [id])

  b.deliver({ type: 'attach', id, cols: 80, rows: 24 })
  await until(() => b.sent.some((p) => p.type === 'attached'))
  const replay = b.sent.filter((p) => p.type === 'replay')
  assert.ok(replay.length >= 1 && replay.at(-1).last, 'la repetición termina con last')
  assert.ok(replay.map((p) => p.data).join('').includes('antes-de-irme'), 'la pantalla vuelve como estaba')

  b.deliver({ type: 'input', data: 'echo ya-volvi\r' })
  await until(() => b.out().includes('ya-volvi\r\n'))
  h.killAll()
})

test('la × (close) sí mata la consola, y quien vuelva se entera de que no existe', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  a.deliver({ type: 'close' })
  await until(() => a.sent.some((p) => p.type === 'exit'))
  assert.equal(h.list().length, 0)

  const b = fakeSession(); serveSession(b, h)
  b.deliver({ type: 'attach', id, cols: 80, rows: 24 })
  await until(() => b.sent.some((p) => p.type === 'fail'))
  assert.equal(b.sent.find((p) => p.type === 'fail').code, 'no-console')
})

test('close con alone: si otra pantalla la mira solo la suelta; si no, la mata', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)              // la terminal de VS Code
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  const b = fakeSession(); serveSession(b, h)              // la misma consola en otra ventana
  b.deliver({ type: 'attach', id, cols: 80, rows: 24 })
  await until(() => b.sent.some((p) => p.type === 'attached'))

  a.deliver({ type: 'close', alone: true })
  await until(() => h.list()[0]?.viewers === 1)
  assert.equal(h.list().length, 1, 'sigue viva: la otra ventana la mira')
  assert.ok(!b.sent.some((p) => p.type === 'exit'), 'la otra ventana no se entera de ningún cierre')

  b.deliver({ type: 'close', alone: true })               // ahora es la única
  await until(() => b.sent.some((p) => p.type === 'exit'))
  assert.equal(h.list().length, 0)
})

test('dos aparatos mirando la misma consola ven lo mismo', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  const b = fakeSession(); serveSession(b, h)
  b.deliver({ type: 'attach', id, cols: 80, rows: 24 })
  await until(() => b.sent.some((p) => p.type === 'attached'))
  b.deliver({ type: 'input', data: 'echo los-dos\r' })
  await until(() => a.out().includes('los-dos\r\n') && b.out().includes('los-dos\r\n'))
  h.killAll()
})

test('si la shell termina sola, se avisa con su código y deja de listarse', async () => {
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached'))
  s.deliver({ type: 'input', data: 'exit 3\r' })
  await until(() => s.sent.some((p) => p.type === 'exit'))
  assert.equal(s.sent.find((p) => p.type === 'exit').code, 3)
  assert.equal(h.list().length, 0)
})

test('cada consola tiene un número fijo: al cerrar la 1, la 2 sigue siendo 2 y la próxima es la 1', async () => {
  const h = hub()
  const open = async () => {
    const s = fakeSession(); serveSession(s, h)
    s.deliver({ type: 'open', cols: 80, rows: 24 })
    await until(() => s.sent.some((p) => p.type === 'attached'))
    return s.sent.find((p) => p.type === 'attached').id
  }
  const a = await open(); const b = await open()
  assert.deepEqual(h.list().map((c) => c.n), [1, 2])
  h.kill(a)
  await until(() => h.list().length === 1)
  assert.equal(h.list()[0].n, 2, 'la 2 sigue siendo la 2')
  await open()
  assert.deepEqual(h.list().map((c) => [c.n, c.id === b]), [[1, false], [2, true]], 'la nueva toma el 1')
  h.killAll()
})

test('el ORDEN del panel: por número hasta que alguien mueve una; es de la máquina y no cambia los números', async () => {
  const h = hub()
  try {
    const s = fakeSession(); serveSession(s, h)
    const open = async () => {
      const before = s.sent.filter((p) => p.type === 'attached').length
      s.deliver({ type: 'open', cols: 80, rows: 24 })
      await until(() => s.sent.filter((p) => p.type === 'attached').length > before)
      return s.sent.filter((p) => p.type === 'attached').pop().id
    }
    const a = await open(); const b = await open(); const c = await open()
    const order = () => h.list().map((x) => x.n)
    assert.deepEqual(order(), [1, 2, 3])
    s.deliver({ type: 'move', id: c, before: a })
    assert.deepEqual(order(), [3, 1, 2], 'la 3 pasa delante de la 1')
    assert.deepEqual(s.sent.filter((p) => p.type === 'consoles').pop().list.map((x) => x.n), [3, 1, 2], 'y contesta con la lista ya ordenada')
    s.deliver({ type: 'move', id: c })
    assert.deepEqual(order(), [1, 2, 3], 'sin `before` va al final')
    s.deliver({ type: 'move', id: a, before: c })
    assert.deepEqual(order(), [2, 1, 3])
    s.deliver({ type: 'move', id: a, before: 'no-existe' })
    assert.deepEqual(order(), [2, 3, 1], 'delante de una que ya no existe: al final')
    assert.equal(h.get(a).n, 1, 'el número no cambia')
    // Ordenadas a mano, una nueva va al final: no se le deshace el orden a nadie.
    await open()
    assert.deepEqual(order(), [2, 3, 1, 4])
    s.deliver({ type: 'move', id: 'no-existe' })
    assert.equal(s.sent.filter((p) => p.type === 'fail').pop().code, 'no-console')
  } finally { h.killAll() }
})

test('el TAMAÑO con tres aparatos: lo toma quien abre, se cambia, pulsa ⤢ o teclea; nada queda fijado', async () => {
  const h = hub()
  try {
    const sizeOf = (id) => `${h.get(id).cols}x${h.get(id).rows}`
    const pc = fakeSession(); serveSession(pc, h, { origin: 'local' })
    pc.deliver({ type: 'open', cols: 120, rows: 40 })
    await until(() => pc.sent.some((p) => p.type === 'attached'))
    const id = pc.sent.find((p) => p.type === 'attached').id
    assert.equal(sizeOf(id), '120x40', 'quien la abre tiene el tamaño')

    const tel = fakeSession(); tel.device = 'TEL'; serveSession(tel, h, { origin: 'remote' })
    tel.deliver({ type: 'attach', id, cols: 40, rows: 20 })
    await until(() => sizeOf(id) === '40x20')
    await until(() => pc.sent.some((p) => p.type === 'meta' && p.console.cols === 40), 2000)

    pc.deliver({ type: 'resize', cols: 130, rows: 40 })
    // Lo que la terminal contesta sola (foco, posición del cursor, qué terminal es, ratón) no es teclear.
    for (const data of ['\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[<35;10;5M', '\x1b]11;rgb:0000/0000/0000\x1b\\', '\x1b[I\x1b[3;1R']) pc.deliver({ type: 'input', data })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '40x20', 'ni redimensionar ni las respuestas de la terminal, desde quien NO tiene el tamaño, lo cambian')

    // Teclear sí: quien escribe gana el tamaño, y lo conserva al cambiar su ventana.
    pc.deliver({ type: 'input', data: 'x' })
    await until(() => sizeOf(id) === '130x40')
    pc.deliver({ type: 'resize', cols: 131, rows: 40 })
    await until(() => sizeOf(id) === '131x40')
    tel.deliver({ type: 'input', data: '\x1b[A' })   // una flecha también es teclear
    await until(() => sizeOf(id) === '40x20')
    pc.deliver({ type: 'resize', cols: 130, rows: 40 })

    const tab = fakeSession(); tab.device = 'TAB'; serveSession(tab, h, { origin: 'remote' })
    tab.deliver({ type: 'attach', id, cols: 80, rows: 30 })
    await until(() => sizeOf(id) === '80x30')
    // ⤢: se ajusta en ese instante, y nada queda fijado.
    tel.deliver({ type: 'take' })
    await until(() => sizeOf(id) === '40x20')
    tab.deliver({ type: 'resize', cols: 90, rows: 30 })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '40x20', 'cambiar la pantalla de quien NO puso el tamaño no lo cambia')
    tel.deliver({ type: 'resize', cols: 20, rows: 40 })
    await until(() => sizeOf(id) === '20x40')  // girar el teléfono que lo puso: se sigue
    // ⤢ no fija nada: la tablet teclea y se lo lleva.
    tab.deliver({ type: 'input', data: 'a' })
    await until(() => sizeOf(id) === '90x30')
    pc.deliver({ type: 'take' })
    await until(() => sizeOf(id) === '130x40')

    // Irse no cambia el tamaño ni se lo pasa a otra pantalla.
    pc.deliver({ type: 'detach' })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '130x40', 'se fue quien lo puso: se queda como estaba')
    assert.equal(h.get(id).info().sizeBy, null)
    tel.deliver({ type: 'resize', cols: 30, rows: 40 })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '130x40', 'y cambiar la pantalla de otro tampoco lo toma')

    // Volver a engancharse tras una reconexión (`keep`) no es abrir ni cambiarse: no lo toca.
    const tel2 = fakeSession(); tel2.device = 'TEL'; serveSession(tel2, h, { origin: 'remote' })
    tel2.deliver({ type: 'attach', id, cols: 30, rows: 40, keep: true })
    await until(() => tel2.sent.some((p) => p.type === 'attached'))
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '130x40', 'reconectarse no toma el tamaño')
    // Cambiarse a la consola sí.
    pc.deliver({ type: 'attach', id, cols: 100, rows: 30 })
    await until(() => sizeOf(id) === '100x30')

    // LA PANTALLA QUE TENÍA EL TAMAÑO VUELVE por una conexión nueva: sigue siendo suyo. El
    // teléfono lo toma sin teclado, se le corta la red, vuelve y abre el teclado.
    tel2.deliver({ type: 'take' })
    await until(() => sizeOf(id) === '30x40')
    const tel3 = fakeSession(); tel3.device = 'TEL'; serveSession(tel3, h, { origin: 'remote' })
    tel3.deliver({ type: 'attach', id, cols: 30, rows: 40, keep: true })   // la conexión vieja sigue enganchada
    await until(() => tel3.sent.some((p) => p.type === 'attached'))
    tel3.deliver({ type: 'resize', cols: 30, rows: 22 })
    await until(() => sizeOf(id) === '30x22')
    // Y con la vieja ya soltada: vuelve con otro tamaño y la consola lo toma al engancharse.
    tel2.deliver({ type: 'detach' }); tel3.deliver({ type: 'detach' })
    const tel4 = fakeSession(); tel4.device = 'TEL'; serveSession(tel4, h, { origin: 'remote' })
    tel4.deliver({ type: 'attach', id, cols: 30, rows: 18, keep: true })
    await until(() => sizeOf(id) === '30x18')
    // Si otra pantalla lo tomó entretanto, volver no se lo quita.
    tab.deliver({ type: 'take' })
    await until(() => sizeOf(id) === '90x30')
    tel4.deliver({ type: 'detach' })
    const tel5 = fakeSession(); tel5.device = 'TEL'; serveSession(tel5, h, { origin: 'remote' })
    tel5.deliver({ type: 'attach', id, cols: 30, rows: 18, keep: true })
    await until(() => tel5.sent.some((p) => p.type === 'attached'))
    tel5.deliver({ type: 'resize', cols: 30, rows: 12 })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sizeOf(id), '90x30', 'el tamaño era de la tablet: el teléfono que vuelve no lo toma')
  } finally { h.killAll() }
})

test('quien cierra una consola: las DEMÁS pantallas saben que no fueron ellas (closedBy)', async () => {
  const h = hub()
  try {
    const exitOf = (s) => s.sent.find((p) => p.type === 'exit')
    // La ventana del PC abre una consola; el teléfono la mira y la cierra.
    const pc = fakeSession(); serveSession(pc, h, { origin: 'local' })
    pc.deliver({ type: 'open', cols: 80, rows: 24 })
    await until(() => pc.sent.some((p) => p.type === 'attached'))
    const id = pc.sent.find((p) => p.type === 'attached').id
    const tel = fakeSession(); tel.device = 'TEL'; serveSession(tel, h, { origin: 'remote' })
    tel.deliver({ type: 'attach', id, cols: 40, rows: 20 })
    await until(() => tel.sent.some((p) => p.type === 'attached'))
    tel.deliver({ type: 'kill', id })
    await until(() => exitOf(pc) && exitOf(tel))
    assert.equal(exitOf(pc).closedBy, 'other', 'a la ventana se la cerró otra pantalla')
    assert.equal(exitOf(tel).closedBy, undefined, 'el teléfono la cerró él mismo')

    // La shell que termina sola (exit) no es «otra pantalla» para nadie.
    const w = fakeSession(); serveSession(w, h, { origin: 'local' })
    w.deliver({ type: 'open', cols: 80, rows: 24 })
    await until(() => w.sent.some((p) => p.type === 'attached'))
    w.deliver({ type: 'input', data: 'exit\r' })
    await until(() => exitOf(w))
    assert.equal(exitOf(w).closedBy, undefined)
  } finally { h.killAll() }
})

test('ACTIVIDAD: un título que cambia de seguido es trabajo (así giran Claude y Codex), y «terminó» dura hasta que alguien la atiende', async () => {
  const h = makeHub(loadPty(), { shell: '/bin/sh', quietMs: 2000 })
  try {
    const s = fakeSession(); serveSession(s, h, { origin: 'local' })
    s.deliver({ type: 'open', cols: 80, rows: 24 })
    await until(() => s.sent.some((p) => p.type === 'attached'))
    const id = s.sent.find((p) => p.type === 'attached').id
    const info = () => h.get(id).info()
    assert.equal(info().activity, 'idle')
    // Solo cambia el título, una vez por segundo; en la pantalla no sale nada. No se lee QUÉ dice.
    s.deliver({ type: 'input', data: "for i in 1 2 3 4 5; do printf '\\033]0;paso %s\\007' $i; sleep 1; done\r" })
    await until(() => info().activity === 'busy', 4000)
    assert.equal(info().doneAt, null, 'trabajando no es terminado')
    await until(() => info().activity === 'idle' && info().doneAt != null, 9000)
    assert.ok(s.sent.some((p) => p.type === 'meta' && p.console.activity === 'busy'), 'y quien mira se entera sin preguntar')
    // Atenderla (teclear en ella) apaga el «terminó».
    s.deliver({ type: 'input', data: ' ' })
    await until(() => info().doneAt == null)
  } finally { h.killAll() }
})

test('ACTIVIDAD: contenido que cambia de seguido es trabajo, el eco de teclear no, y el silencio la termina', async () => {
  // Diez segundos sin cambios por defecto; aquí, 2 s para no esperar.
  const h = makeHub(loadPty(), { shell: '/bin/sh', quietMs: 2000 })
  try {
    const s = fakeSession(); serveSession(s, h, { origin: 'local' })
    s.deliver({ type: 'open', cols: 80, rows: 24 })
    await until(() => s.sent.some((p) => p.type === 'attached'))
    const id = s.sent.find((p) => p.type === 'attached').id
    const info = () => h.get(id).info()
    // Teclear (y su eco) no es trabajar.
    for (const ch of 'echo hola') { s.deliver({ type: 'input', data: ch }); await new Promise((r) => setTimeout(r, 60)) }
    s.deliver({ type: 'input', data: '\r' })
    await new Promise((r) => setTimeout(r, 700))
    assert.equal(info().activity, 'idle', 'un comando instantáneo no enciende nada')
    // Dos ráfagas sueltas, separadas por segundos, tampoco (el prompt al cambiar de tamaño…).
    s.deliver({ type: 'input', data: 'sleep 0.6; echo uno; sleep 2.6; echo dos\r' })
    await new Promise((r) => setTimeout(r, 4200))
    assert.equal(info().activity, 'idle', 'ráfagas sueltas no son trabajo')
    // Un comando que va escribiendo durante un rato, sí.
    s.deliver({ type: 'input', data: 'for i in 1 2 3 4 5 6 7 8; do echo paso $i; sleep 0.5; done\r' })
    await until(() => info().activity === 'busy', 5000)
    await until(() => info().activity === 'idle' && info().doneAt != null, 9000)
  } finally { h.killAll() }
})



test('cada consola dice en qué carpeta está AHORA, aunque el título no lo diga', { skip: process.platform !== 'linux' }, async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'term-cwd-')))
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached'))
  assert.equal(h.list()[0].cwd, '~', 'abre en la carpeta personal')
  assert.equal(h.list()[0].host, `${os.userInfo().username}@${os.hostname().split('.')[0]}`, 'dice de qué máquina es, como el prompt')
  s.deliver({ type: 'input', data: `cd ${dir}\r` })
  await until(() => h.list()[0].cwd === dir)
  h.killAll()
})

test('cerrar una consola cuya shell ignora SIGHUP la cierra igual: se insiste con SIGTERM y SIGKILL', async () => {
  const h = makeHub(loadPty(), { shell: '/bin/bash' })
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached'))
  const id = s.sent.find((p) => p.type === 'attached').id
  s.deliver({ type: 'input', data: 'trap "" HUP TERM; echo listo; sleep 100\r' })
  await until(() => s.out().includes('listo\r\n'))
  s.deliver({ type: 'kill', id })
  // Hasta SIGKILL hay ~3 s; antes, la × no hacía nada y la consola se quedaba para siempre.
  await until(() => s.sent.some((p) => p.type === 'exit'), 6000)
  assert.equal(h.list().length, 0)
})

test('desde que se pide cerrarla, la consola no se lista ni se puede volver a ella, y su número lo hereda la que la reemplaza', async () => {
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached'))
  const id = s.sent.find((p) => p.type === 'attached').id
  assert.equal(h.list()[0].n, 1)
  // Lo que hace cualquier cliente al cerrar la consola que mira y no queda otra: abre una NUEVA y
  // después mata la suya. La nueva tiene que ser la 1, no la 2.
  s.deliver({ type: 'kill', id })
  assert.equal(h.list().length, 0, 'ya no se lista, aunque la shell tarde en morir')
  const b = fakeSession(); serveSession(b, h)
  b.deliver({ type: 'attach', id, cols: 80, rows: 24 })
  await until(() => b.sent.some((p) => p.type === 'fail'))
  assert.equal(b.sent.find((p) => p.type === 'fail').code, 'no-console')
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.filter((p) => p.type === 'attached').length === 2)
  assert.deepEqual(h.list().map((c) => c.n), [1])
  // La vieja muere por detrás (quien la cerró ya la había soltado, así que no recibe su `exit`).
  await new Promise((r) => setTimeout(r, 500))
  assert.deepEqual(h.list().map((c) => c.n), [1], 'la que murió no se lleva a la nueva por delante')
  h.killAll()
})

test('si la sesión se va mientras se engancha, no queda mirando (antes dejaba un mirón fantasma)', async () => {
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  s.close()                                              // se fue antes de recibir `attached`
  await until(() => h.list().length === 1)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(h.list()[0].viewers, 0, 'nadie la mira')
  assert.deepEqual(h.list()[0].watchers, [])
  assert.ok(!s.sent.some((p) => p.type === 'attached'), 'no se contesta a quien ya se fue')
  // Y lo mismo si en vez de irse pide OTRA consola antes de que termine el enganche.
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const first = h.list().find((c) => c.viewers === 0)
  a.deliver({ type: 'attach', id: first.id, cols: 80, rows: 24 })
  a.deliver({ type: 'detach' })
  await new Promise((r) => setTimeout(r, 300))
  assert.deepEqual(h.list().map((c) => c.viewers), [0, 0], 'soltó las dos')
  h.killAll()
})

test('sin canal directo, primero va solo la pantalla; el historial sale cuando abre', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 5 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  // Más líneas de las que caben: lo de arriba queda en el historial.
  a.deliver({ type: 'input', data: 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo linea-$i-fin; done\r' })
  await until(() => a.out().includes('linea-12-fin\r\n'))
  a.close()

  // Un cliente remoto cuyo canal directo todavía no abrió.
  const b = fakeSession()
  let abierto = false
  b.direct = () => abierto
  b.whenDirect = async () => { await until(() => abierto, 4000); return true }
  serveSession(b, h, { origin: 'remote' })
  b.deliver({ type: 'attach', id, cols: 80, rows: 5 })
  await until(() => b.sent.some((p) => p.type === 'attached'))
  const primera = b.sent.filter((p) => p.type === 'replay').map((p) => p.data).join('')
  assert.ok(primera.includes('linea-12-fin'), 'lo que se ve llega ya')
  assert.ok(!primera.includes('linea-1-fin'), 'el historial NO se mandó por el proxio')

  // Mientras espera, la consola sigue viva: lo nuevo llega como siempre.
  b.deliver({ type: 'input', data: 'echo entre-medias\r' })
  await until(() => b.out().includes('entre-medias\r\n'))

  const antes = b.sent.length
  abierto = true
  await until(() => b.sent.slice(antes).some((p) => p.type === 'replay' && p.last))
  const segunda = b.sent.slice(antes).filter((p) => p.type === 'replay').map((p) => p.data).join('')
  assert.ok(segunda.startsWith('\x1bc'), 'empieza reiniciando el terminal: se pinta encima de lo que había')
  assert.ok(segunda.includes('linea-1-fin') && segunda.includes('linea-12-fin'), 'y ahora sí viene todo')
  assert.ok(segunda.includes('entre-medias'), 'con lo que se escribió mientras tanto')
  h.killAll()
})

test('con el canal directo ya abierto (o en local) va todo de una vez', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 5 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  a.deliver({ type: 'input', data: 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo linea-$i-fin; done\r' })
  await until(() => a.out().includes('linea-12-fin\r\n'))
  a.close()
  const b = fakeSession()
  b.direct = () => true
  b.whenDirect = async () => true
  serveSession(b, h, { origin: 'remote' })
  b.deliver({ type: 'attach', id, cols: 80, rows: 5 })
  await until(() => b.sent.some((p) => p.type === 'attached'))
  const todo = b.sent.filter((p) => p.type === 'replay').map((p) => p.data).join('')
  assert.ok(todo.includes('linea-1-fin') && todo.includes('linea-12-fin'))
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(b.sent.filter((p) => p.type === 'replay' && p.data.startsWith('\x1bc')).length, 0, 'sin segunda foto')
  h.killAll()
})

test('la nota de una consola: la pone una pantalla, la ve la otra y sale en la lista', async () => {
  const h = hub()
  const a = fakeSession(); serveSession(a, h)
  a.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => a.sent.some((p) => p.type === 'attached'))
  const id = a.sent.find((p) => p.type === 'attached').id
  assert.equal(h.list()[0].note, '', 'nace sin nota')

  // Otra pantalla, sin engancharse a nada, la cambia por el id (así lo hace `dotrino-terminal note`).
  const b = fakeSession(); serveSession(b, h)
  b.deliver({ type: 'note', id, text: 'arreglando el login' })
  await until(() => b.sent.some((p) => p.type === 'noted'))
  assert.equal(b.sent.find((p) => p.type === 'noted').console.note, 'arreglando el login')
  assert.equal(h.list()[0].note, 'arreglando el login')
  await until(() => a.sent.some((p) => p.type === 'meta' && p.console.note === 'arreglando el login'))

  // Sin `text` solo se lee; sin `id` es la consola enganchada.
  a.deliver({ type: 'note' })
  await until(() => a.sent.some((p) => p.type === 'noted'))
  assert.equal(a.sent.find((p) => p.type === 'noted').console.note, 'arreglando el login')

  // La tarea es otro campo: ponerla no toca la nota, y cambiar la nota no toca la tarea.
  b.deliver({ type: 'note', id, task: 'migrando' })
  await until(() => h.list()[0].task === 'migrando')
  assert.equal(h.list()[0].note, 'arreglando el login')
  b.deliver({ type: 'note', id, text: 'otra nota' })
  await until(() => h.list()[0].note === 'otra nota')
  assert.equal(h.list()[0].task, 'migrando')

  // El título que pone el programa sustituye al de la shell, que sigue sabiéndose; quitar la
  // tarea se lo lleva.
  const shell = h.list()[0].title
  b.deliver({ type: 'note', id, title: '  Login  nuevo ' })
  await until(() => h.list()[0].title === 'Login nuevo')
  assert.equal(h.list()[0].subject, 'Login nuevo')
  assert.equal(h.list()[0].shellTitle, shell)
  assert.equal(h.list()[0].task, 'migrando')
  b.deliver({ type: 'note', id, task: '' })
  await until(() => h.list()[0].task === '')
  assert.equal(h.list()[0].subject, '')
  assert.equal(h.list()[0].title, shell)
  b.sent.length = 0

  b.deliver({ type: 'note', id: 'nope', text: 'x' })
  await until(() => b.sent.some((p) => p.type === 'fail'))
  assert.equal(b.sent.find((p) => p.type === 'fail').code, 'no-console')
  h.killAll()
})

test('la shell de una consola sabe cuál es la suya (DOTRINO_TERMINAL_CONSOLE)', async () => {
  const h = hub()
  const s = fakeSession(); serveSession(s, h)
  s.deliver({ type: 'open', cols: 80, rows: 24 })
  await until(() => s.sent.some((p) => p.type === 'attached'))
  const id = s.sent.find((p) => p.type === 'attached').id
  s.deliver({ type: 'input', data: 'echo "id=<$DOTRINO_TERMINAL_CONSOLE>"\r' })
  await until(() => s.out().includes(`id=<${id}>`))
  h.killAll()
})
