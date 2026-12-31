import { jest } from '@jest/globals'
import express from 'express'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'
import Parse from 'parse/node.js'
import processHttp from '../../src/register/route/process/http.js'
import processFunction from '../../src/register/route/verbs/function/processFunction.js'
import { opennessOfRoute, reportTheRouteThatStaysClosed } from '../../src/register/route/limitedSessions/index.js'
import { enforcementOfTheEngine, installTheRefusalOfLimitedSessions, refuseLimitedSessionsIn } from '../../src/patches/refuseLimitedSessions.js'

// A limited session is handed to no route, unless the route opened itself and answers within the session's scope (cross-domain sign-in, Q940 a). Both
// kinds of route over a real Express app on a loopback port, then every route backend/main declares, then Parse's own way of finding who a token is.

const SCOPE = { kind: 'reader', publicationId: 'pub1' }
const limitedUser = () => ({ id: 'user1', _authSessionScope: { ...SCOPE } })
const fullUser = () => ({ id: 'user1', _authSessionScope: null })

const WAYS = [['processHttp', processHttp], ['the function verb', processFunction]]

/** Runs one route definition for one user, and says what its handler was handed. */
const answerOf = async ({ processRoute, options, user, query = {} }) => {
  const handed = { isCalled: false }
  const answer = {}
  const response = {
    locals: {},
    status: (status) => { answer.status = status; return response },
    send: (body) => { answer.body = body; return response },
    json: (body) => { answer.body = body; return response },
  }
  await processRoute({
    servableArguments: async () => ({ userResolver: async () => user }),
    options: {
      ...options,
      handler: async (props) => {
        Object.assign(handed, { isCalled: true, user: props.user, sessionScope: props.sessionScope, resolvedByTheHandler: await props.userResolver() })
        return { isAnswered: true }
      },
    },
    request: { method: 'GET', headers: {}, query, params: {}, body: undefined },
    response,
    next: () => {},
  })
  return { handed, answer }
}

let warn
let error
beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  error = jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
})

describe.each(WAYS)('through %s', (_name, processRoute) => {
  const scopeOfRequest = async ({ params }) => ({ publicationId: params.publicationId })

  test('a full session and a visitor are handed over as before, and the scope of the request is never asked', async () => {
    const asked = jest.fn(scopeOfRequest)
    const full = await answerOf({ processRoute, options: { isOpenToLimitedSessions: true, scopeOfRequest: asked }, user: fullUser() })
    expect(full.handed).toMatchObject({ user: { id: 'user1' }, sessionScope: null, resolvedByTheHandler: { id: 'user1' } })
    const closed = await answerOf({ processRoute, options: { requireUser: true }, user: fullUser() })
    expect(closed.handed.user.id).toBe('user1')
    const visitor = await answerOf({ processRoute, options: {}, user: null })
    expect(visitor.handed).toMatchObject({ isCalled: true, user: null, sessionScope: null })
    expect(asked).not.toHaveBeenCalled()
  })

  test('a closed route answers a limited session as a visitor, even when its handler asks for the user itself', async () => {
    const { handed, answer } = await answerOf({ processRoute, options: {}, user: limitedUser() })
    expect(handed).toEqual({ isCalled: true, user: null, sessionScope: null, resolvedByTheHandler: null })
    expect(answer.status).toBe(200)
  })

  test('a closed route that requires a user refuses it, and says why; a visitor gets the same refusal as before', async () => {
    const limited = await answerOf({ processRoute, options: { requireUser: true }, user: limitedUser() })
    expect(limited.handed.isCalled).toBe(false)
    expect(limited.answer).toEqual({ status: 209, body: { error: 'invalid session token', code: 209, refusalCode: 'limitedSession' } })
    const visitor = await answerOf({ processRoute, options: { requireUser: true }, user: null })
    expect(visitor.answer).toEqual({ status: 209, body: { error: 'invalid session token', code: 209 } })
  })

  test('an open route hands the user over for the session\'s own publication', async () => {
    const { handed } = await answerOf({ processRoute, options: { requireUser: true, isOpenToLimitedSessions: true, scopeOfRequest }, user: limitedUser(), query: { publicationId: 'pub1' } })
    expect(handed).toMatchObject({ user: { id: 'user1' }, sessionScope: SCOPE, resolvedByTheHandler: { id: 'user1' } })
  })

  test.each([
    ['another publication', scopeOfRequest, { publicationId: 'pub2' }],
    ['no publication', scopeOfRequest, {}],
    ['a list of them', scopeOfRequest, { publicationId: ['pub1'] }],
    ['nothing answered', async () => null, {}],
    ['no field', async () => ({}), {}],
    ['a field the session does not have', async () => ({ publicationId: 'pub1', pieceKey: 'article/1' }), {}],
    ['a name every object has', async () => ({ toString: 'pub1' }), {}],
    ['an error', async () => { throw new Error('database down') }, {}],
  ])('an open route hands nobody over for %s', async (_case, scope, query) => {
    const options = { isOpenToLimitedSessions: true, scopeOfRequest: scope }
    expect((await answerOf({ processRoute, options, user: limitedUser(), query })).handed).toMatchObject({ user: null, sessionScope: null, resolvedByTheHandler: null })
    expect((await answerOf({ processRoute, options: { ...options, requireUser: true }, user: limitedUser(), query })).answer.status).toBe(209)
  })

  test('a route about the session itself hands the person over', async () => {
    const { handed } = await answerOf({ processRoute, options: { requireUser: true, isOpenToLimitedSessions: true, isAboutTheSessionItself: true }, user: limitedUser() })
    expect(handed).toMatchObject({ user: { id: 'user1' }, sessionScope: SCOPE })
  })
})

describe('a route that opens itself badly stays closed', () => {
  test.each([
    ['nothing said', { isOpenToLimitedSessions: true }],
    ['both said', { isOpenToLimitedSessions: true, isAboutTheSessionItself: true, scopeOfRequest: async () => ({}) }],
  ])('%s, and the log says so', (_case, options) => {
    expect(opennessOfRoute(options).isOpen).toBe(false)
    reportTheRouteThatStaysClosed({ options, routeName: 'GET a' })
    expect(error).toHaveBeenCalledTimes(1)
  })

  test.each([['a text', 'true'], ['a number', 1], ['absent', undefined]])('the flag as %s does not open it', (_case, isOpenToLimitedSessions) => {
    expect(opennessOfRoute({ isOpenToLimitedSessions, isAboutTheSessionItself: true }).isOpen).toBe(false)
  })
})

// Every route of a real app, read from its files: the flags as they are written, through both ways in. Skipped when the app is not on this machine.
const appFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../backend/main')
const describeIfTheAppIsHere = fs.existsSync(path.join(appFolder, 'app/routes')) ? describe : describe.skip

const routeFilesIn = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
  const entryPath = path.join(folder, entry.name)
  if (entry.isDirectory()) {
    return ['lib', 'node_modules'].includes(entry.name) ? [] : routeFilesIn(entryPath)
  }
  return entry.name.endsWith('.js') && !/\.(spec|test)\.js$/.test(entry.name) ? [entryPath] : []
})
const nameOf = (property) => property.key?.name ?? property.key?.value
const propertyOf = (object, name) => object.properties.find((property) => nameOf(property) === name)
const definitionsIn = (file) => {
  const definitions = []
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') {
      return
    }
    if (node.type === 'ObjectExpression' && propertyOf(node, 'method') && propertyOf(node, 'handler')) {
      const isTrue = (name) => propertyOf(node, name)?.value?.value === true
      definitions.push({
        file: path.relative(appFolder, file),
        path: propertyOf(node, 'path')?.value?.value,
        requireUser: isTrue('requireUser'),
        isOpenToLimitedSessions: isTrue('isOpenToLimitedSessions'),
      })
    }
    for (const value of Object.values(node)) {
      Array.isArray(value) ? value.forEach(visit) : (value && typeof value === 'object' && visit(value))
    }
  }
  visit(parse(fs.readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['importAttributes', 'topLevelAwait'] }).program)
  return definitions
}

describeIfTheAppIsHere('every route backend/main declares', () => {
  const definitions = fs.existsSync(appFolder) ? routeFilesIn(path.join(appFolder, 'app/routes')).flatMap(definitionsIn) : []

  test('they are found', () => {
    expect(definitions.length).toBeGreaterThan(700)
  })

  test.each(WAYS)('without the flag, a limited session gets no user, through %s', async (_name, processRoute) => {
    const reached = []
    for (const { file, isOpenToLimitedSessions, ...options } of definitions.filter((definition) => !definition.isOpenToLimitedSessions)) {
      const { handed, answer } = await answerOf({ processRoute, options, user: limitedUser(), query: { publicationId: 'pub1' } })
      if (handed.user || handed.resolvedByTheHandler || handed.sessionScope || (options.requireUser && answer.status !== 209)) {
        reached.push(file)
      }
    }
    expect(reached).toEqual([])
  })
})

describe('Parse\'s own doors', () => {
  const userJSON = { className: '_User', objectId: 'user1' }
  const configWith = (session) => ({
    database: { find: jest.fn(async () => (session ? [session] : [])) },
    cacheController: { user: { get: async () => userJSON, put: async () => {} } },
  })
  let Auth
  let restore
  beforeAll(async () => {
    globalThis.Parse = globalThis.Parse || Parse
    // @ts-ignore - parse-server ships no declarations for its compiled lib/ files.
    Auth = (await import('parse-server/lib/Auth.js')).default
  })
  afterEach(() => { restore?.(); restore = null })

  test('are said not to be closed until the refusal is installed', async () => {
    expect(enforcementOfTheEngine().isEnforced).toBe(false)
    expect((await installTheRefusalOfLimitedSessions({ loadAuth: async () => ({}), ParseError: Parse.Error })).isInstalled).toBe(false)
    expect(enforcementOfTheEngine().isEnforced).toBe(false)
  })

  test('refuse the token of a limited session, readable or not, before anything is loaded, even one Parse remembers', async () => {
    restore = refuseLimitedSessionsIn({ Auth, ParseError: Parse.Error })
    for (const scope of [SCOPE, 'reader', {}]) {
      await expect(Auth.getAuthForSessionToken({ config: configWith({ objectId: 's1', scope }), sessionToken: 'r:limited' }))
        .rejects.toMatchObject({ code: Parse.Error.INVALID_SESSION_TOKEN })
    }
  })

  test('answer a full session as before', async () => {
    restore = refuseLimitedSessionsIn({ Auth, ParseError: Parse.Error })
    const auth = await Auth.getAuthForSessionToken({ config: configWith({ objectId: 's1' }), sessionToken: 'r:full' })
    expect(auth.user.id).toBe('user1')
  })

  test('the real Parse module takes the refusal, where its own callers read it', async () => {
    const original = Auth.getAuthForSessionToken
    const installed = await installTheRefusalOfLimitedSessions({ ParseError: Parse.Error })
    expect(installed.isInstalled).toBe(true)
    expect(enforcementOfTheEngine()).toEqual({ isEnforced: true })
    expect(Auth.getAuthForSessionToken.isRefusingLimitedSessions).toBe(true)
    // @ts-ignore - as above. The REST door of Parse, with a request as its middlewares prepare it.
    const middlewares = (await import('parse-server/lib/middlewares.js')).default
    const next = jest.fn()
    await middlewares.handleParseSession({ url: '/classes/Article', info: { sessionToken: 'r:limited' }, config: configWith({ objectId: 's1', scope: SCOPE }) }, {}, next)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: Parse.Error.INVALID_SESSION_TOKEN }))
    Auth.getAuthForSessionToken = original
  })
})

describe('over HTTP', () => {
  test('the refusal reaches the client with its code', async () => {
    const app = express()
    app.get('/a', (request, response, next) => processHttp({
      servableArguments: async () => ({ userResolver: async () => limitedUser() }),
      options: { requireUser: true, handler: async () => ({}) },
      request,
      response,
      next,
    }))
    const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
    const answer = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/a' }, (response) => {
        let text = ''
        response.on('data', (chunk) => { text += chunk })
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }))
      }).on('error', reject)
    })
    server.close()
    expect(answer).toEqual({ status: 209, body: { error: 'invalid session token', code: 209, refusalCode: 'limitedSession' } })
  })
})
