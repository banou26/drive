// The same as `tests/domain/folder-histories.test.ts` with the real engine, on disks and an account in memory: people come in
// between any two looks at a disk, tabs are closed in the middle of a step, and deleted files are really removed.
import type { Backend } from '../../src/backends/port'
import type { FolderComputer } from './folder-sync-rig'

import { isDeepStrictEqual } from 'node:util'

import { expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createPeople } from '../domain/folder-people'
import { createFolderWorld } from './folder-sync-rig'
import { bySeed, drawing, turns } from './random'

const HISTORIES = Number(process.env.HISTORIES ?? 25)
const FIRST = Number(process.env.SEED ?? 1)
const STEPS = 50
const START = 1_700_000_000_000

const history = async (seed: number): Promise<string[]> => {
  const { next, pick } = drawing(seed)
  const world = createFolderWorld({ next })
  const web = await world.page()
  let isHome = false
  let isCutting = false
  const act = async () => {
    if (next() < 0.35) await people.atWeb()
    else people.atComputer(pick(computers))
    people.noteChanges()
  }
  const cutIn = async () => {
    people.noteChanges()
    if (isCutting || isHome || next() > 0.03) return
    isCutting = true
    // Whoever has just looked at a file is done with it by then: the moment between the two is one that no page can close.
    await turns(1)
    await act().finally(() => {
      isCutting = false
    })
  }
  const pc = await world.computer('pc', { isWindows: true, knowsCase: next() < 0.4, cutIn })
  const computers = [await world.computer('mac', { cutIn }), pc]
  const people = createPeople({ web, computers, textOf: id => world.stored.get(id), isAnyoneElse: false, next, pick })
  const { log } = people
  /** Now and then something breaks off: before it is done, or after, when only the answer is lost. */
  const breaks = () => {
    if (!isHome && next() < 0.04) throw platformError('unavailable', 'It breaks off.')
  }
  const breaking = (backend: Backend): Backend => ({ ...backend, put: async (...args) => {
    breaks()
    const stored = await backend.put(...args)
    breaks()
    return stored
  } })
  for (const each of computers) {
    each.trace = line => log.push(`    ${world.server.time() - START} ${each.name} ${line}`)
    each.save = async () => breaks()
    each.opened = () => void each.device.wraps.set(FKN_BACKEND, breaking)
  }
  const devices = () => [web.device, ...computers.map(each => each.device)]
  /** A folder that all was taken out of at once is one that a person has to say something about. */
  const answer = async (computer: FolderComputer) => {
    if (computer.state()?.status !== 'other' || !computer.sync) return
    log.push(`${computer.name} takes the folder as a new one`)
    await world.stop(computer.sync)
    computer.agreed.rows.clear()
    computer.agreed.dirs.clear()
    computer.start()
  }

  for (const computer of computers) computer.start()
  for (let step = 0; step < STEPS; step++) {
    const turn = next()
    if (turn < 0.4) {
      await act()
    } else if (turn < 0.45) {
      const computer = pick(computers)
      log.push(`${computer.name} is closed and opened again`)
      await computer.crash()
    } else if (turn < 0.55) {
      await pick(devices()).library.sync()
    } else if (turn < 0.65) {
      await pick(devices()).pass()
    } else if (turn < 0.7) {
      const { files, held } = pc.folder
      if (held.size > 0) held.clear()
      else if (files.size > 0) held.set(pick([...files.keys()]), next() < 0.5)
      log.push(`pc has ${JSON.stringify([...held])} open`)
    } else {
      await world.pass(Math.floor(next() * 8_000))
    }
    people.noteChanges()
    for (const computer of computers) await answer(computer)
  }
  isHome = true
  pc.folder.held.clear()
  log.push('--- everybody goes home')
  let before = ''
  for (let round = 0, still = 0; still < 3; round++) {
    if (round === 80) return ['never comes to an end', ...computers.map(each => `${each.name} is ${JSON.stringify(each.state())}: ${JSON.stringify(each.files())}`), JSON.stringify(world.inDrive(web.device.library)), ...log]
    for (const device of devices()) {
      await device.library.commit([])
      await device.library.sync()
      await device.pass()
    }
    await world.pass(40_000)
    for (const computer of computers) await answer(computer)
    await web.sync()
    const now = JSON.stringify([world.inDrive(web.device.library), ...computers.map(each => [each.state(), each.files(), each.dirs()])])
    still = now === before && computers.every(each => isDeepStrictEqual(each.state(), { status: 'same', left: 0 })) ? still + 1 : 0
    before = now
  }
  const failures = people.failures(web.view())
  return failures.length > 0 ? [...failures, ...log] : []
}

test(`${HISTORIES} random histories of two computers and a page`, async () => {
  const failed: string[] = []
  await bySeed(HISTORIES, async seed => {
    let limit: ReturnType<typeof setTimeout> | undefined
    const stuck = new Promise<string[]>(resolve => {
      limit = setTimeout(() => resolve(['waits for something that never comes']), 60_000)
    })
    const failures = await Promise.race([history(seed), stuck])
    clearTimeout(limit)
    if (failures.length > 0) failed.push(`seed ${seed}: ${failures.join('\n  ')}`)
  }, FIRST)
  const all = failed.map(each => each.split('\n')[0]?.slice(0, 200)).join('\n')
  expect(failed.length, `${failed.length} failed:\n${all}\nthe shortest is\n${failed.toSorted((a, b) => a.length - b.length)[0]}`).toBe(0)
}, 600_000)
