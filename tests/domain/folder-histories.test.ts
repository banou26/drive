// Two computers keep a folder like Drive while people change files in both folders and at Drive's own page, in random order
// and each step cut into the others. In the end all three hold the same, and no version is lost that nobody replaced or
// deleted while they saw it.
import type { Step } from '../../src/domain/folder-agreed'
import type { Held } from '../../src/transfer/folder-drafts'

import { expect, test } from 'vite-plus/test'

import { isFile } from '../../src/domain/types'
import { drawing } from '../transfer/random'
import { createPeople } from './folder-people'
import { createWorld } from './folder-rig'

const HISTORIES = Number(process.env.HISTORIES ?? 300)
const FIRST = Number(process.env.SEED ?? 1)
const STEPS = 90

type Task = { step: Step, held?: Held, isStored: boolean }

const history = async (seed: number): Promise<string[]> => {
  const { next, pick } = drawing(seed)
  const world = createWorld({ next })
  const web = world.web()
  // Some computers cannot open a folder like `trip/old`, as Windows cannot where the path of it is too long.
  const longest = next() < 0.5 ? { file: 99, dir: 7 } : undefined
  const computers = [world.computer('mac00000'), world.computer('pc000000', { knowsCase: next() < 0.4, longest })]
  const people = createPeople({ web, computers, textOf: id => world.stored.get(id), next, pick })
  const { log } = people
  const tasks = new Map(computers.map(each => [each.name, [] as Task[]]))

  /** The next thing that the engine of a computer does: a look, storing the bytes for a step, or the step itself. */
  const engine = (computer: typeof computers[number], isHasty = false) => {
    const waiting = tasks.get(computer.name) ?? []
    if (waiting.length === 0) {
      const { steps, isEmptied } = computer.plan(isHasty)
      if (isEmptied) {
        log.push(`${computer.name} takes the folder as a new one`)
        computer.agreed.rows.clear()
        computer.agreed.dirs.clear()
        return 1
      }
      for (const step of steps) waiting.splice(Math.floor(next() * (waiting.length + 1)), 0, { step, isStored: false })
      return steps.length
    }
    const [task] = waiting
    if (!task) return 0
    const { step } = task
    if (!task.isStored && (step.do === 'take' || step.do === 'replace')) {
      task.held = computer.stores(step)
      task.isStored = true
      return 1
    }
    waiting.shift()
    const isDone = computer.run(step, task.held)
    log.push(`${computer.name} ${isDone ? 'does' : 'skips'} ${JSON.stringify(step)}`)
    return 1
  }

  for (let step = 0; step < STEPS; step++) {
    const turn = next()
    if (turn < 0.2) await people.atWeb()
    else if (turn < 0.45) people.atComputer(pick(computers))
    else engine(pick(computers), next() < 0.3)
    people.noteChanges()
  }
  log.push('--- everybody goes home')
  let still = 0
  for (let round = 0; still < 6; round++) {
    if (round === 3000) {
      const folders = [...web.view().nodes.values()].filter(node => !isFile(node)).map(({ id, name, parentId, trashedAt }) => `${id} ${name} in ${parentId ?? '/'}${trashedAt === null ? '' : ' (trash)'}`)
      const states = computers.map(each => `${each.name} has ${[...each.dirs(), ...each.disk().keys()].join(', ')}, agreed on ${JSON.stringify([...each.agreed.dirs])} and ${JSON.stringify([...each.agreed.rows.values()])}`)
      return ['never comes to an end', ...log.slice(-4), ...states, ...folders]
    }
    still = computers.map(each => {
      const did = engine(each)
      people.noteChanges()
      return did
    }).every(did => did === 0) ? still + 1 : 0
  }
  await web.sync()
  const failures = people.failures(web.view())
  return failures.length > 0 ? [...failures, ...log] : []
}

test(`${HISTORIES} random histories of two computers and a page`, async () => {
  const failed: string[] = []
  for (let seed = FIRST; seed < FIRST + HISTORIES; seed++) {
    const failures = await history(seed)
    if (failures.length > 0) failed.push(`seed ${seed}: ${failures.join('\n  ')}`)
  }
  expect(failed.length, `${failed.length} failed, the shortest is\n${failed.toSorted((a, b) => a.length - b.length)[0]}`).toBe(0)
}, 600_000)
