/**
 * local.js — las ventanas de ESTA máquina hablan con el agente por un socket local.
 *
 * El socket (y en Windows la tubería con nombre y su llave) es el de `@dotrino/remote-agent/local`:
 * esto solo le pone el nombre de la terminal (`terminal.sock`, `terminal.pipe`). Antes era una copia
 * entera de ese archivo, que nació aquí y se movió a remote-agent el 2026-11-17 para el escritorio
 * remoto; la copia se quedó (lo enseñó `dotrino-decisions`, «Dónde más se decide», 2026-12-10).
 */
import * as Local from '@dotrino/remote-agent/local'

/** El nombre del socket y del archivo de la tubería de la terminal. */
export const LOCAL_NAME = 'terminal'

/** @param {string} dir */
export const socketPath = (dir) => Local.socketPath(dir, LOCAL_NAME)
/** @param {string} dir */
export const pipeFile = (dir) => Local.pipeFile(dir, LOCAL_NAME)

/**
 * @param {{ dir: string, serve: Parameters<typeof Local.listenLocal>[0]['serve'], platform?: NodeJS.Platform }} o
 */
export const listenLocal = (o) => Local.listenLocal({ ...o, name: LOCAL_NAME })

/**
 * @param {string} dir
 * @param {{ platform?: NodeJS.Platform }} [o]
 */
export const connectLocal = (dir, o = {}) => Local.connectLocal(dir, { ...o, name: LOCAL_NAME })
