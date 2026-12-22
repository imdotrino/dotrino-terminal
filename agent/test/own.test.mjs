/**
 * `dotrino-terminal send` / `inbox` (own.js): leer el archivo que se manda, guardar lo que llega
 * y esperar a lo siguiente.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeInbox, makeReplies, listStore, consoleChat, namedChat, consoleOfChat, replyLine, readForSend, mimeOf, cleanName, pruneInbox, INBOX_KEEP_MS, REPLIES_MAX } from '../own.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'own-'))

test('el tipo sale de la extensión', () => {
  assert.equal(mimeOf('/a/clip.MP4'), 'video/mp4')
  assert.equal(mimeOf('voz.ogg'), 'audio/ogg')
  assert.equal(mimeOf('raro.xyz'), 'application/octet-stream')
})

test('un nombre sin rutas ni controles', () => {
  assert.equal(cleanName('../../etc/passwd'), 'passwd')
  assert.equal(cleanName('a\u0000b.mp3'), 'ab.mp3')
  assert.equal(cleanName('..'), 'archivo')
})

test('readForSend: ruta absoluta, archivo normal y no vacío; el tamaño lo decide el camino', () => {
  const d = tmp()
  const f = path.join(d, 'a.mp3')
  fs.writeFileSync(f, Buffer.from([1, 2, 3]))
  const r = readForSend(f)
  assert.equal(r.mime, 'audio/mpeg')
  assert.deepEqual([...r.data], [1, 2, 3])
  assert.throws(() => readForSend('a.mp3'), (e) => e.code === 'bad-path')
  assert.throws(() => readForSend(d), (e) => e.code === 'not-file')
  assert.throws(() => readForSend(path.join(d, 'no')), (e) => e.code === 'no-file')
  const empty = path.join(d, 'e.txt'); fs.writeFileSync(empty, '')
  assert.throws(() => readForSend(empty), (e) => e.code === 'empty-file')
  const big = path.join(d, 'big.bin'); fs.writeFileSync(big, Buffer.alloc(9 * 1024 * 1024))
  assert.equal(readForSend(big).data.length, 9 * 1024 * 1024)
})

test('la bandeja guarda el archivo, no repite y lee desde un id', async () => {
  const d = tmp()
  const inbox = makeInbox(path.join(d, 'inbox'))
  inbox.add({ id: 'a', from: 'P', label: 'Teléfono', text: 'hola', ts: 1, file: null, queued: false })
  inbox.add({ id: 'b', from: 'P', label: 'Teléfono', text: 'foto', ts: 2, file: { name: '../x.png', mime: 'image/png', data: new Uint8Array([9]) }, queued: false })
  inbox.add({ id: 'a', from: 'P', label: 'Teléfono', text: 'hola', ts: 1, file: null, queued: true })
  const all = await inbox.read()
  assert.deepEqual(all.map((e) => e.id), ['a', 'b'])
  assert.ok(all[1].file.path.startsWith(path.join(d, 'inbox')))
  assert.ok(all[1].file.path.endsWith('-x.png'))
  assert.deepEqual([...fs.readFileSync(all[1].file.path)], [9])
  assert.deepEqual((await inbox.read({ since: 'a' })).map((e) => e.id), ['b'])
})

test('con --wait espera a lo siguiente que llegue', async () => {
  const inbox = makeInbox(path.join(tmp(), 'inbox'))
  const p = inbox.read({ since: '', waitMs: 5000 })
  // Vacía y con espera: la promesa no resuelve hasta que llega algo.
  setTimeout(() => inbox.add({ id: 'z', from: 'P', label: null, text: 'ya', ts: 3, file: null, queued: false }), 20)
  const got = await p
  assert.deepEqual(got.map((e) => e.id), ['z'])
  assert.deepEqual(await inbox.read({ since: 'z', waitMs: 30 }), [])
})

test('los acuses se juntan por mensaje', () => {
  const inbox = makeInbox(path.join(tmp(), 'inbox'))
  inbox.ack('m', 'P'); inbox.ack('m', 'Q'); inbox.ack('m', 'P')
  assert.deepEqual(inbox.acked('m').sort(), ['P', 'Q'])
  assert.deepEqual(inbox.acked('otro'), [])
})

test('los archivos viejos de la bandeja se borran', () => {
  const d = tmp()
  const old = path.join(d, 'viejo.mp3'); fs.writeFileSync(old, 'x')
  const now = Date.now()
  fs.utimesSync(old, (now - INBOX_KEEP_MS - 1000) / 1000, (now - INBOX_KEEP_MS - 1000) / 1000)
  const fresh = path.join(d, 'nuevo.mp3'); fs.writeFileSync(fresh, 'y')
  pruneInbox(d, now)
  assert.equal(fs.existsSync(old), false)
  assert.equal(fs.existsSync(fresh), true)
})

test('responder: cada mensaje recuerda su consola, y la respuesta trae a cuál contesta', () => {
  const r = makeReplies()
  r.remember('m1', 'c1'); r.remember('m2', 'c2')
  assert.equal(r.consoleOf('m1'), 'c1')
  assert.equal(r.consoleOf('nada'), null)
  for (let i = 0; i < REPLIES_MAX; i++) r.remember('x' + i, 'c3')
  assert.equal(r.consoleOf('m1'), null)    // los más viejos se olvidan
  const inbox = makeInbox(path.join(tmp(), 'inbox'))
  const e = inbox.add({ id: 'a', from: 'P', label: null, text: 'dale', ts: 1, file: null, queued: false, re: 'm2' })
  assert.equal(e.re, 'm2')
  assert.equal(inbox.add({ id: 'a', from: 'P', label: null, text: 'dale', ts: 1, file: null, queued: false, re: 'm2' }), undefined)  // repetido: no se teclea dos veces
})

test('lo que se teclea por una respuesta es una sola línea, con la ruta del archivo si trajo uno', () => {
  assert.equal(replyLine({ text: 'sí,\nhazlo\r\n  ya', file: null }), 'sí, hazlo ya')
  assert.equal(replyLine({ text: 'mira', file: { path: '/i/a.png' } }), 'mira [archivo: /i/a.png]')
  assert.equal(replyLine({ text: '', file: null }), '')
  // Con lo que decía el mensaje citado, delante: si contesta algo viejo, se sabe a qué.
  assert.equal(replyLine({ text: 'sí', file: null }, '¿Lo\npublico?'), '[Respuesta a «¿Lo publico?»] sí')
  assert.equal(replyLine({ text: 'ok', file: null }, 'x'.repeat(400)), `[Respuesta a «${'x'.repeat(300)}…»] ok`)
  const r = makeReplies()
  r.remember('m', 'c', 'hola')
  assert.equal(r.saidOf('m'), 'hola')
  assert.equal(r.saidOf('otro'), '')
})

test('la bandeja y lo mandado sobreviven a un reinicio, cifrados, y dicen a qué contesta cada cosa', async () => {
  const d = tmp()
  const open = () => {
    const replies = makeReplies(listStore(d, 'sent-said'))
    return { replies, inbox: makeInbox(path.join(d, 'inbox'), { store: listStore(d, 'inbox-list'), saidOf: replies.saidOf }) }
  }
  const one = open()
  assert.deepEqual(await one.inbox.read(), [])
  one.replies.remember('m1', null, 'Vista previa del 55')     // mandado desde fuera de una consola
  one.inbox.add({ id: 'a', from: 'P', label: 'Tablet', text: 'aprobado', ts: 1, file: null, queued: false, re: 'm1', chat: { id: 'named:x', title: 'Videos' } })
  const two = open()
  const [e] = await two.inbox.read({ unread: true })
  assert.deepEqual([e.text, e.about, e.chat, e.read], ['aprobado', 'Vista previa del 55', 'Videos', false])
  assert.equal(two.replies.consoleOf('m1'), null)
  const three = open()
  assert.deepEqual(await three.inbox.read({ unread: true }), [])   // ya se leyó
  assert.equal((await three.inbox.read())[0].read, true)
  assert.equal(three.inbox.add({ id: 'a', from: 'P', label: 'Tablet', text: 'aprobado', ts: 1, file: null, queued: true }), undefined)   // la cola lo repite tras reiniciar
  for (const f of ['sent-said', 'inbox-list']) assert.doesNotMatch(fs.readFileSync(path.join(d, f), 'latin1'), /aprobado|Vista/)
})

test('cada consola, su subchat: por su id aunque cambie el título; el de fuera, por su nombre', () => {
  const c = { id: 'abc', n: 3, subject: '', title: 'bash' }
  assert.deepEqual(consoleChat(c), { id: 'console:abc', title: 'bash' })
  assert.equal(consoleOfChat(consoleChat({ ...c, subject: 'Arreglar X' })), 'abc')
  assert.equal(namedChat('Videos').id, namedChat(' videos ').id)
  assert.equal(consoleOfChat(namedChat('Videos')), null)
  assert.equal(consoleOfChat(null), null)
  assert.match(namedChat('Vídeos ñ').id, /^[\x21-\x7e]{1,64}$/)
})
