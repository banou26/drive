// Preact before 11.3.0 kept the last rows a list had replaced in memory, through a component that still held one of them.
import { expect, fake, grid, shell, test } from './fixture'

const FILES = 120

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium says what is in its memory')

test('a list keeps none of the rows it has replaced in memory', async ({ page }) => {
  await shell(page)
  await fake(page, 'seed', FILES)
  await shell(page)
  const shows = (files: number) => expect(grid(page)).toHaveAttribute('aria-rowcount', String(files + 1))
  await shows(FILES)

  const devtools = await page.context().newCDPSession(page)
  await devtools.send('Performance.enable')
  const nodesInMemory = async () => {
    await devtools.send('HeapProfiler.collectGarbage')
    const { metrics } = await devtools.send('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'Nodes')?.value ?? NaN
  }

  const before = await nodesInMemory()
  for (const [query, files] of [['file-0000', 9], ['file-001', 21], ['file-000', 99], ['', FILES]] as const) {
    await page.getByRole('searchbox', { name: 'Search' }).fill(query)
    await shows(files)
  }
  await expect.poll(async () => await nodesInMemory() - before).toBeLessThan(100)
})
