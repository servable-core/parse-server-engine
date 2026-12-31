// Which routes a limited session reaches, and as whom (cross-domain sign-in, owner's Q940 a, 2026-12-31).
//
// A session may carry a scope (@servable/server, src/lib/auth/sessionScope.js, stamped on the user as `_authSessionScope`): it was opened without its
// person proving who they are here, for one purpose. **Closed by default**: such a session is handed to no route. The route then answers as to a visitor,
// and one with `requireUser` refuses (209, with the refusal code `limitedSession`, so a client knows a real sign-in would do).
//
// A route opens itself in its definition, in one of two ways:
//   isOpenToLimitedSessions: true,
//   scopeOfRequest: async ({ request, params, sessionScope }) => ({ publicationId })
//       What this request is about, found from what the handler itself acts on, never from a field the client adds for the purpose. Every field answered is
//       compared with the session's own: one that differs, no field at all, nothing answered or an error means no user. Only called for a limited session.
//   isOpenToLimitedSessions: true,
//   isAboutTheSessionItself: true
//       The route is about the session or its person alone (who am I, sign me out) and answers no more than such a session may know.
// Neither, or both: the route stays closed, and the log says why when it is defined.
//
// The handler reads the limit as `sessionScope` (null for a full session or a visitor), and the `userResolver` it is handed goes through the same door.

export const LIMITED_SESSION_REFUSAL_CODE = 'limitedSession'

const LOG_PREFIX = '[ENGINE] [limited sessions]'

/**
 * @param {Record<string, any>} options - a route's definition.
 * @returns {{ isOpen: boolean, reason?: string }}
 */
export const opennessOfRoute = (options) => {
  if (options?.isOpenToLimitedSessions !== true) {
    return { isOpen: false }
  }
  const doesSayItsScope = typeof options.scopeOfRequest === 'function'
  const isAboutTheSessionItself = options.isAboutTheSessionItself === true
  if (doesSayItsScope === isAboutTheSessionItself) {
    return { isOpen: false, reason: doesSayItsScope ? 'it declares both scopeOfRequest and isAboutTheSessionItself' : 'it declares neither scopeOfRequest nor isAboutTheSessionItself' }
  }
  return { isOpen: true }
}

/**
 * Whether every field the request is about is the session's own.
 * @param {{ sessionScope: Record<string, string>, requestScope: unknown }} props
 * @returns {boolean}
 */
export const isWithinTheScope = ({ sessionScope, requestScope }) => {
  if (!requestScope || typeof requestScope !== 'object' || Array.isArray(requestScope)) {
    return false
  }
  const fields = Object.entries(requestScope)
  return fields.length > 0 && fields.every(([name, value]) => typeof value === 'string' && value.length > 0
    && Object.prototype.hasOwnProperty.call(sessionScope, name) && sessionScope[name] === value)
}

/**
 * The user a route is handed: the one found, or nobody when their session is limited and the route is not theirs.
 * @param {{ options: Record<string, any>, user: any, request: Record<string, any>, params: Record<string, any> }} props
 * @returns {Promise<{ user: any, sessionScope: Record<string, string> | null, isWithheld: boolean }>}
 */
export const userHandedToTheRoute = async ({ options, user, request, params }) => {
  const sessionScope = user?._authSessionScope
  if (!sessionScope) {
    return { user, sessionScope: null, isWithheld: false }
  }
  const withheld = { user: null, sessionScope: null, isWithheld: true }
  if (!opennessOfRoute(options).isOpen) {
    return withheld
  }
  if (options.isAboutTheSessionItself === true) {
    return { user, sessionScope, isWithheld: false }
  }
  try {
    const requestScope = await options.scopeOfRequest({ request, params, sessionScope })
    return isWithinTheScope({ sessionScope, requestScope }) ? { user, sessionScope, isWithheld: false } : withheld
  } catch (error) {
    console.warn(LOG_PREFIX, 'no user handed: what the request is about could not be read', { path: options.path, message: error?.message })
    return withheld
  }
}

/**
 * What both kinds of route (process/http.js, verbs/function/processFunction.js) do to find their user: the door is one.
 * Throws the refusal of a route that requires a user and gets none.
 * @param {{ options: Record<string, any>, userResolver: ((props: any) => Promise<any>) | undefined, nativeRequest: any, request: Record<string, any>, params: Record<string, any> }} props
 * @returns {Promise<{ user: any, sessionScope: Record<string, string> | null, gatedUserResolver: ((props?: any) => Promise<any>) | undefined }>}
 */
export const findTheUserOfTheRoute = async ({ options, userResolver, nativeRequest, request, params }) => {
  const resolved = userResolver ? await userResolver({ request: nativeRequest }) : undefined
  const { user, sessionScope, isWithheld } = await userHandedToTheRoute({ options, user: resolved, request, params })
  if (options.requireUser && !user) {
    throw { code: 209, message: 'invalid session token', ...(isWithheld ? { refusalCode: LIMITED_SESSION_REFUSAL_CODE } : {}) }
  }
  return {
    user,
    sessionScope,
    gatedUserResolver: userResolver
      ? async (...resolverArguments) => (await userHandedToTheRoute({ options, user: await userResolver(...resolverArguments), request, params })).user
      : undefined,
  }
}

/**
 * Said once when a route is defined: one that asked to open and stays closed.
 * @param {{ options: Record<string, any>, routeName: string }} props
 */
export const reportTheRouteThatStaysClosed = ({ options, routeName }) => {
  const { isOpen, reason } = opennessOfRoute(options)
  if (!isOpen && reason) {
    console.error(LOG_PREFIX, `${routeName} stays closed: ${reason}`)
  }
}
