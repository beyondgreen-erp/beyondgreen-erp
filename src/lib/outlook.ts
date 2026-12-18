// Microsoft 365 / Outlook (Microsoft Graph) helper.
// Sends outreach through the user's own mailbox (so it lands in their Sent folder)
// and supports reading the inbox to auto-detect replies.
//
// Env required (set in Vercel): AZURE_CLIENT_ID, AZURE_TENANT_ID, AZURE_CLIENT_SECRET.
// Optional: AZURE_REDIRECT_URI (defaults to the production callback URL).
import { createClient } from '@supabase/supabase-js'

const TENANT = process.env.AZURE_TENANT_ID || ''
const CLIENT_ID = process.env.AZURE_CLIENT_ID || ''
const CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET || ''
// Sign-in authority. "organizations" lets mailboxes from ANY Microsoft 365 org connect
// (so byndgrn.com works alongside beyondgreenbiotech.com). Requires the Azure app
// registration to be set to "Accounts in any organizational directory (multitenant)".
// Override with AZURE_AUTHORITY if you ever need to pin it back to a single tenant.
const AUTHORITY = process.env.AZURE_AUTHORITY || 'organizations'
export const OUTLOOK_REDIRECT_URI =
  process.env.AZURE_REDIRECT_URI || 'https://beyondgreen-erp.vercel.app/api/outlook/callback'
export const OUTLOOK_SCOPES = 'openid profile offline_access User.Read Mail.Send Mail.Read'
// Scopes requested when a mailbox is (re)connected. Adds calendar access for client-portal call
// booking. Token refreshes keep using OUTLOOK_SCOPES, so mailboxes connected before this change
// keep sending mail exactly as before; reconnecting grants the calendar permission.
export const OUTLOOK_CONNECT_SCOPES = OUTLOOK_SCOPES + ' Calendars.ReadWrite Mail.ReadWrite'

export function outlookConfigured(): boolean {
  return Boolean(TENANT && CLIENT_ID && CLIENT_SECRET)
}

function tokenEndpoint(): string {
  return `https://login.microsoftonline.com/${AUTHORITY}/oauth2/v2.0/token`
}

export function authorizeUrl(state: string, loginHint?: string): string {
  const p = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: OUTLOOK_REDIRECT_URI,
    response_mode: 'query',
    scope: OUTLOOK_CONNECT_SCOPES,
    state,
    // Always show the account chooser so the user connects the exact mailbox they intend.
    prompt: 'select_account',
  })
  // When a specific address is being connected, pin Microsoft to that identity so it
  // can't fall back to another signed-in session (e.g. picking byndgrn but getting the
  // primary mailbox's token). login_hint pre-selects and locks the account.
  if (loginHint) p.set('login_hint', loginHint)
  return `https://login.microsoftonline.com/${AUTHORITY}/oauth2/v2.0/authorize?${p.toString()}`
}

function admin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}

export async function exchangeCodeForTokens(code: string): Promise<any> {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    code,
    redirect_uri: OUTLOOK_REDIRECT_URI,
    grant_type: 'authorization_code',
    scope: OUTLOOK_CONNECT_SCOPES,
  })
  const r = await fetch(tokenEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  return r.json()
}

async function refreshTokens(refresh_token: string, scope: string = OUTLOOK_SCOPES): Promise<any> {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token,
    grant_type: 'refresh_token',
    scope,
  })
  const r = await fetch(tokenEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  return r.json()
}

// Returns a valid Graph access token for the given ERP user's connected mailbox, or null.
export async function getOutlookAccessToken(userEmail: string): Promise<string | null> {
  if (!outlookConfigured() || !userEmail) return null
  const sb = admin()
  const { data: conn } = await sb
    .from('user_email_connections')
    .select('*')
    .eq('provider', 'microsoft')
    .ilike('email', userEmail)
    .limit(1)
    .maybeSingle()
  if (!conn) return null

  const exp = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0
  if (conn.access_token && exp - Date.now() > 120000) return conn.access_token
  if (!conn.refresh_token) return null

  const t = await refreshTokens(conn.refresh_token)
  if (!t.access_token) return null
  await sb
    .from('user_email_connections')
    .update({
      access_token: t.access_token,
      refresh_token: t.refresh_token || conn.refresh_token,
      token_expires_at: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(),
    })
    .eq('id', conn.id)
  return t.access_token
}

// Reads the scopes and expiry out of a stored access token (no signature check: only used to decide whether to reuse it).
function tokenInfo(token: string | null | undefined): { scopes: string[]; exp: number; nbf: number } | null {
  try {
    const part = String(token || '').split('.')[1]
    if (!part) return null
    const j = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
    return { scopes: String(j.scp || '').split(/\s+/).filter(Boolean), exp: Number(j.exp || 0) * 1000, nbf: Number(j.nbf || j.iat || 0) * 1000 }
  } catch { return null }
}

// Access token carrying an extra Graph permission (e.g. Mail.ReadWrite to save drafts). Returns null when the
// mailbox was connected before that permission was added, so the caller can ask the user to reconnect.
//
// Reuses the stored access token while it has the permission and more than 5 minutes left. Microsoft issues
// tokens whose "not before" time is the exact second they were made, and Exchange often refuses one that is
// used within a second or two of being issued ("Invalid token lifetime."). Refreshing on every call made the
// first Graph call of each run fail; a reused token is minutes old, and a freshly refreshed one is held back
// until it is a few seconds old.
export async function getOutlookAccessTokenWithScope(userEmail: string, extraScope: string, opts: { forceRefresh?: boolean } = {}): Promise<string | null> {
  if (!outlookConfigured() || !userEmail) return null
  const sb = admin()
  const { data: conn } = await sb.from('user_email_connections').select('*').eq('provider', 'microsoft').ilike('email', userEmail).limit(1).maybeSingle()
  if (!conn) return null
  const want = extraScope.split(/\s+/).filter(Boolean).map((s) => s.toLowerCase())
  if (!opts.forceRefresh && conn.access_token) {
    const info = tokenInfo(conn.access_token)
    const exp = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : info?.exp || 0
    const has = info ? want.every((w) => info.scopes.some((s) => s.toLowerCase() === w)) : false
    if (has && exp - Date.now() > 5 * 60000) {
      await waitUntilValid(info?.nbf || 0)
      return conn.access_token
    }
  }
  if (!conn.refresh_token) return null
  const t = await refreshTokens(conn.refresh_token, `${OUTLOOK_SCOPES} ${extraScope}`)
  if (!t.access_token) return null
  await sb
    .from('user_email_connections')
    .update({
      access_token: t.access_token,
      refresh_token: t.refresh_token || conn.refresh_token,
      token_expires_at: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(),
    })
    .eq('id', conn.id)
  await waitUntilValid(tokenInfo(t.access_token)?.nbf || Date.now())
  return t.access_token
}

// Waits until a token is at least a few seconds past its "not before" time (at most ~6 seconds).
async function waitUntilValid(nbfMs: number) {
  const wait = Math.min(6000, nbfMs + 5000 - Date.now())
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
}

export async function getMe(accessToken: string): Promise<any> {
  const r = await fetch('https://graph.microsoft.com/v1.0/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  return r.json()
}

// Send an HTML email via Graph as the signed-in user. saveToSentItems => appears in Sent.
export async function sendViaGraph(
  accessToken: string,
  opts: { to: string; subject: string; html: string }
): Promise<boolean> {
  const payload = {
    message: {
      subject: opts.subject,
      body: { contentType: 'HTML', content: opts.html },
      toRecipients: [{ emailAddress: { address: opts.to } }],
    },
    saveToSentItems: true,
  }
  const r = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (r.status !== 202 && !r.ok) {
    const txt = await r.text()
    throw new Error(`Graph sendMail failed: ${r.status} ${txt}`)
  }
  return true
}

// Subjects that indicate an automated message, NOT a real human reply.
const AUTO_REPLY_RE = /^(automatic reply|auto:|auto reply|autoreply|out of office|out-of-office|undeliverable|delivery status notification|mail delivery|returned mail|read:|delivery receipt|read receipt|does not accept|address not found)/i

export interface ReplyHit { subject: string; preview: string; receivedDateTime: string }

// Find a GENUINE reply from `fromAddress` after `sinceIso` (skips auto-replies / OOO / bounces).
// Returns the reply's subject + preview so it can be shown in the ERP, or null.
export async function findReplyFrom(
  accessToken: string,
  fromAddress: string,
  sinceIso: string
): Promise<ReplyHit | null> {
  const filter = `receivedDateTime ge ${sinceIso} and from/emailAddress/address eq '${fromAddress.replace(/'/g, "''")}'`
  const url =
    `https://graph.microsoft.com/v1.0/me/messages?$select=id,subject,bodyPreview,receivedDateTime&$top=5&$filter=` +
    encodeURIComponent(filter)
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, ConsistencyLevel: 'eventual' },
  })
  if (!r.ok) return null
  const j = await r.json()
  const msgs = Array.isArray(j.value) ? j.value : []
  for (const m of msgs) {
    const subject = (m.subject || '').trim()
    if (AUTO_REPLY_RE.test(subject)) continue
    return { subject: subject || '(no subject)', preview: (m.bodyPreview || '').replace(/\s+/g, ' ').slice(0, 300), receivedDateTime: m.receivedDateTime || new Date().toISOString() }
  }
  return null
}

// Boolean wrapper (used by the campaign runner). Excludes auto-replies/OOO/bounces.
export async function inboxHasReplyFrom(
  accessToken: string,
  fromAddress: string,
  sinceIso: string
): Promise<boolean> {
  return (await findReplyFrom(accessToken, fromAddress, sinceIso)) !== null
}
