// Parse's own doors (its REST API, GraphQL, live queries, `Parse.User.become`) know nothing of a session's scope: with the token of a limited session
// they would answer as to its whole person. They all find who a token is through one function, `getAuthForSessionToken` (parse-server lib/Auth.js), read
// off the module at each call: middlewares.js handleParseSession, ParseServerRESTController.js and LiveQuery/ParseLiveQueryServer.js. It is replaced here
// by one that refuses a limited session before anything is loaded, with Parse's own answer to a wrong token (cross-domain sign-in, Q940 a, 2026-12-31).
//
// `/sessions/me` and `/logout` do not go through it: the first answers the session's row alone, the second ends it.
//
// Always installed, with no switch: `Servable.App.LimitedSessions` answers that limits are enforced only when it is, and an app then opens no limited session.

/** @type {{ isInstalled: boolean, reason?: string }} */
let installation = { isInstalled: false, reason: 'the engine has not been launched' }

/** Whether this process can hold a limited session to its limit. */
export const enforcementOfTheEngine = () => (installation.isInstalled ? { isEnforced: true } : { isEnforced: false, reason: installation.reason })

/**
 * Whether the session of this token carries a scope, readable or not.
 * @param {{ config?: any, sessionToken: string }} props
 * @returns {Promise<boolean>}
 */
const isTheSessionLimited = async ({ config, sessionToken }) => {
  if (typeof config?.database?.find === 'function') {
    const sessions = await config.database.find('_Session', { sessionToken }, { limit: 1 })
    return sessions.some((session) => session?.scope !== undefined && session?.scope !== null)
  }
  // The live query server passes no configuration.
  const session = await new Parse.Query('_Session').equalTo('sessionToken', sessionToken).exists('scope').first({ useMasterKey: true })
  return Boolean(session)
}

/**
 * @param {object} props
 * @param {any} props.Auth - parse-server's lib/Auth.js.
 * @param {any} props.ParseError - `Parse.Error`.
 * @param {(props: { config?: any, sessionToken: string }) => Promise<boolean>} [props.isLimited]
 * @returns {() => void} restores Parse's own function.
 */
export const refuseLimitedSessionsIn = ({ Auth, ParseError, isLimited = isTheSessionLimited }) => {
  const getAuthOfParse = Auth.getAuthForSessionToken
  /** @type {any} */
  const getAuthUnlessLimited = async function (props) {
    if (props?.sessionToken && await isLimited({ config: props.config, sessionToken: props.sessionToken })) {
      throw new ParseError(ParseError.INVALID_SESSION_TOKEN, 'Invalid session token')
    }
    return getAuthOfParse.call(this, props)
  }
  getAuthUnlessLimited.isRefusingLimitedSessions = true
  Auth.getAuthForSessionToken = getAuthUnlessLimited
  return () => { Auth.getAuthForSessionToken = getAuthOfParse }
}

/**
 * Never throws: a Parse Server it does not recognise is left as it is, and limits are then said not to be enforced.
 * @param {{ loadAuth?: () => Promise<any>, ParseError?: any }} [props]
 * @returns {Promise<{ isInstalled: boolean, reason?: string }>}
 */
export const installTheRefusalOfLimitedSessions = async ({
  loadAuth = async () => {
    // @ts-ignore - parse-server ships no declarations for its compiled lib/ files.
    const loaded = await import('parse-server/lib/Auth.js')
    return [loaded?.default, loaded?.default?.default].find((candidate) => typeof candidate?.getAuthForSessionToken === 'function')
  },
  ParseError = /** @type {any} */ (globalThis).Parse?.Error,
} = {}) => {
  try {
    const Auth = await loadAuth()
    if (typeof Auth?.getAuthForSessionToken !== 'function' || !ParseError) {
      installation = { isInstalled: false, reason: ParseError ? 'no getAuthForSessionToken' : 'no Parse.Error' }
    } else {
      !Auth.getAuthForSessionToken.isRefusingLimitedSessions && refuseLimitedSessionsIn({ Auth, ParseError })
      installation = { isInstalled: Auth.getAuthForSessionToken.isRefusingLimitedSessions === true }
    }
  } catch (error) {
    installation = { isInstalled: false, reason: error?.message }
  }
  if (!installation.isInstalled) {
    console.error('[ENGINE] limited sessions are not refused by Parse: none may be opened', { reason: installation.reason })
  }
  return installation
}

export default installTheRefusalOfLimitedSessions
