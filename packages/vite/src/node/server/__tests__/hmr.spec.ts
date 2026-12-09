import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { handleHMRUpdate } from '../hmr'
import { type ServerOptions, createServer } from '../index'

async function testRestartDuringHotUpdate(serverOptions: ServerOptions = {}) {
  let hookCalls = 0
  const server = await createServer({
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'silent',
    server: {
      middlewareMode: true,
      ws: false,
      ...serverOptions,
    },
    plugins: [
      {
        name: 'restart-during-hot-update',
        async hotUpdate() {
          if (hookCalls++ === 0) {
            await server.restart()
            throw new Error('hot update interrupted by restart')
          }
        },
      },
    ],
  })
  onTestFinished(async () => {
    await server.close()
  })

  await expect(
    handleHMRUpdate(
      'update',
      path.join(import.meta.dirname, 'fixture.js'),
      server,
    ),
  ).resolves.toBeUndefined()
}

test('cancels HMR when the server restarts during a hot update', async () => {
  await testRestartDuringHotUpdate()
})

test('does not schedule stale HMR with a custom environment handler', async () => {
  let hotUpdateEnvironmentsCalls = 0
  await testRestartDuringHotUpdate({
    async hotUpdateEnvironments(server, hmr) {
      hotUpdateEnvironmentsCalls++
      await Promise.all(Object.values(server.environments).map(hmr))
    },
  })
  expect(hotUpdateEnvironmentsCalls).toBe(0)
})

test('prunes orphaned file-only asset nodes when a CSS watch dependency is removed', async () => {
  const watchedFile = path.join(import.meta.dirname, 'watched-dep.js')
  const otherWatchedFile = path.join(import.meta.dirname, 'other-dep.js')
  const cssFile = '/virtual-style.css'
  let watchDep = true

  const server = await createServer({
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'silent',
    server: {
      middlewareMode: true,
      ws: false,
    },
    plugins: [
      {
        name: 'css-watch-dep',
        enforce: 'pre',
        resolveId(id) {
          if (id === cssFile) return cssFile
        },
        load(id) {
          if (id === cssFile) return '.a { color: red; }'
        },
        transform(_code, id) {
          if (id === cssFile) {
            this.addWatchFile(otherWatchedFile)
            if (watchDep) {
              this.addWatchFile(watchedFile)
            }
          }
        },
      },
    ],
  })
  onTestFinished(async () => {
    await server.close()
  })

  await server.environments.client.transformRequest(cssFile)
  expect(
    server.environments.client.moduleGraph.getModulesByFile(watchedFile)?.size,
  ).toBe(1)

  // Re-transform CSS without watching watchedFile; the file-only asset node must be pruned
  watchDep = false
  const cssMod = server.environments.client.moduleGraph.getModuleById(cssFile)
  if (cssMod) {
    server.environments.client.moduleGraph.invalidateModule(cssMod)
  }
  await server.environments.client.transformRequest(cssFile)
  expect(
    server.environments.client.moduleGraph.getModulesByFile(watchedFile),
  ).toBeUndefined()
  expect(
    server.environments.client.moduleGraph.getModulesByFile(otherWatchedFile)
      ?.size,
  ).toBe(1)
})
