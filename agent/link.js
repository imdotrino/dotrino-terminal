/**
 * link.js — el enlace de esta máquina con la bóveda. Todo lo hace
 * `@dotrino/remote-agent/link` (que a su vez usa `enrollWithVault`, el único
 * enrolamiento headless del ecosistema), y DÓNDE vive lo decide el estándar
 * `@dotrino/remote-agent/instances`: `~/.dotrino/agent/terminal-agent/<nombre>/`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { enroll as raEnroll, enrollInteractive, loadLink as raLoad, parseQr } from '@dotrino/remote-agent/link'
import { resolveInstance, instancesRoot, isValidName, DEFAULT_NAME } from '@dotrino/remote-agent/instances'
import { deviceInfo } from '@dotrino/vault/device-info'

export { parseQr }

/** El tipo de este agente: lo contesta al ping y da nombre a la carpeta de sus enlaces. */
export const LABEL = 'terminal-agent'

/**
 * La carpeta del enlace. `DOTRINO_TERMINAL_DIR` fuerza una concreta (un contenedor); si no,
 * la de la instancia `name` (sin nombre se busca y solo se exige con empate).
 * @param {string | null} [name]
 * @returns {string}
 */
export function dataDir (name) {
  if (process.env.DOTRINO_TERMINAL_DIR) return process.env.DOTRINO_TERMINAL_DIR
  return resolveInstance(LABEL, name).dir
}

export const loadLink = (dir = dataDir()) => raLoad(dir)

/**
 * Enrola esta máquina con la invitación de la bóveda (cualquiera de sus formas).
 * @param {{ qr:object|string, dir?:string, label?:string, onChallenge?:(c:{deviceId:string,code:string})=>void }} args
 */
export function enroll ({ qr, dir = dataDir(), label = LABEL, onChallenge }) {
  return raEnroll({ qr, dir, label, onChallenge })
}

/**
 * Enlaza la carpeta `dir` preguntando en la terminal, si hace falta: con Dotrino Identity en esta
 * computadora no hace falta. Lo usan el agente (`dotrino-terminal-agent enroll`) y las ventanas
 * (`dotrino-terminal link`).
 * @param {string} dir
 */
export async function linkInteractive (dir) { await enrollInteractive({ dir, label: LABEL }) }

/**
 * Los PERFILES de esta máquina: cada carpeta de agente de terminal, enlazada o no. Uno sin
 * enlazar atiende solo a las ventanas locales. Si no hay ninguno, sale `default` sin enlazar,
 * que es el que usa `dotrino-terminal` a secas.
 *
 * @returns {Promise<Array<{ name: string, dir: string, linked: boolean, id: string|null, vault: string|null, scope: string[] }>>}
 */
export async function listProfiles () {
  const root = instancesRoot(LABEL)
  /** @type {string[]} */
  let names = []
  try { names = fs.readdirSync(root).filter((n) => isValidName(n) && fs.statSync(path.join(root, n)).isDirectory()) } catch (_) {}
  if (!names.length) names = [DEFAULT_NAME]
  /** @type {{ name: string, dir: string, linked: boolean, id: string|null, vault: string|null, scope: string[] }[]} */
  const out = []
  for (const name of names.sort()) {
    const dir = path.join(root, name)
    const link = raLoad(dir)
    const info = link ? await deviceInfo(link) : null
    out.push({ name, dir, linked: !!info, id: info?.id || null, vault: info?.vault || null, scope: info?.scope || [] })
  }
  return out
}
