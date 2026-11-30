// Junk filter for public website forms (contact / inquiry).
// Scores a submission on signals seen in real junk (expo pitches, look-alike
// domains, fake "RFQ" phishing, SEO pitches). A score at or above SPAM_THRESHOLD
// is treated as junk: stored for audit, but no lead, no team email, no auto-reply.
import { promises as dns } from 'dns'

export const SPAM_THRESHOLD = 4

type Input = { name: string; email: string; company: string; message: string; phone?: string }

const PHRASES: [RegExp, string][] = [
  // Event / expo / list sellers
  [/\b(expo|trade ?show|exhibitor|exhibit(ion)?|booth|summit 20\d\d)\b/i, 'event pitch'],
  [/\b(attendees?|decision[- ]makers?|advisory board)\b/i, 'audience pitch'],
  [/\b(attendee|contact|email|buyer'?s?) list\b/i, 'list seller'],
  // SEO / marketing agencies
  [/\b(seo|backlinks?|guest post|search ranking|first page of google|lead generation|appointment setting|web(site)? redesign)\b/i, 'marketing pitch'],
  // Fake RFQ / phishing scripts
  [/dear (sir|madam|sir\/madam)/i, 'generic greeting'],
  [/appropriate (contact )?person/i, 'phishing script'],
  [/company profile and brochure|reviewing your (company )?(profile|website) online/i, 'phishing script'],
  [/commercial project|qualified company|required services|design concept|site photos/i, 'fake project'],
  [/\b(bitcoin|crypto|investment opportunity|loan offer|wire transfer)\b/i, 'scam'],
]

const PRODUCT_WORDS = /(cutlery|fork|spoon|knife|knives|straw|bag|cup|lid|compost|pla\b|kit|packag|print|container|clamshell|bowl|film|waste|wholesale|sample|order|case|pallet|quote)/i

// Tokens that use a capital I in place of a lowercase l (e.g. "hba-Iaw", "Itd").
const CONFUSABLE = /(^|[^A-Za-z])(I(aw|td|lc|ogistics|imited|ink)|[a-z]+I(aw|td|lc)\b)/

const STRIP = /\b(inc|llc|ltd|corp|corporation|co|company|companies|group|international|intl|the|enterprises?|holdings?|usa|us)\b/g

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

function slug(s: string) {
  return s.toLowerCase().replace(STRIP, ' ').replace(/[^a-z0-9]/g, '')
}

const FREE_MAIL = /^(gmail|yahoo|outlook|hotmail|aol|icloud|proton|protonmail|live|msn|me|mail|gmx|zoho|yandex)\./

async function domainHasMail(domain: string): Promise<boolean | null> {
  // false only when the domain clearly does not exist or has no MX and no A record.
  const missing = (e: any) => e?.code === 'ENOTFOUND' || e?.code === 'ENODATA'
  const timeout = new Promise<null>(r => setTimeout(() => r(null), 2500))
  const check = (async () => {
    try { const mx = await dns.resolveMx(domain); if (mx.length) return true } catch (e) { if (!missing(e)) return null }
    try { const a = await dns.resolve4(domain); return a.length > 0 } catch (e) { return missing(e) ? false : null }
  })()
  try { return await Promise.race([check, timeout]) } catch { return null }
}

export async function scoreSubmission(f: Input, opts: { skipDns?: boolean } = {}): Promise<{ score: number; reasons: string[] }> {
  const reasons: string[] = []
  let score = 0
  const add = (n: number, why: string) => { score += n; reasons.push(why) }
  const domain = (f.email.split('@')[1] || '').toLowerCase()
  const text = `${f.message}`

  // Fictional US phone numbers (555-01xx) and obviously fake ones
  const digits = (f.phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')
  if (/^\d{3}55501\d\d$/.test(digits)) add(3, 'fictional 555 phone')
  else if (digits && /^(\d)\1{6,}/.test(digits)) add(2, 'fake phone')

  if (CONFUSABLE.test(`${f.company} ${f.name}`)) add(3, 'look-alike letters in name/company')

  // Email domain that is a near-miss of the company name (tksysteems vs TK Systems)
  if (domain && f.company && !FREE_MAIL.test(domain)) {
    const root = domain.split('.').slice(0, -1).join('').replace(/[^a-z0-9]/g, '')
    const rootNoSuffix = root.replace(/(inc|llc|ltd|corp|co|group|intl)$/, '')
    const c = slug(f.company)
    if (c.length >= 5) {
      const dist = Math.min(lev(root, c), lev(rootNoSuffix, c))
      if (dist >= 1 && dist <= 2) add(3, 'look-alike email domain')
    }
  }

  // Phrase signals: +2 each distinct category, capped at 6
  const cats = new Set<string>()
  for (const [re, cat] of PHRASES) if (re.test(text)) cats.add(cat)
  if (cats.size) { score += Math.min(6, cats.size * 2); reasons.push(...Array.from(cats)) }
  if (/\bkindly\b/i.test(text)) add(1, '"kindly"')

  const links = (text.match(/https?:\/\/|www\./gi) || []).length
  if (links >= 2) add(2, 'many links')
  else if (links === 1) add(1, 'link in message')

  if (text.length > 40 && !PRODUCT_WORDS.test(text)) add(1, 'no product mentioned')
  if (/[Ѐ-ӿ]/.test(text)) add(2, 'cyrillic text')

  if (domain && !FREE_MAIL.test(domain) && !opts.skipDns) {
    const ok = await domainHasMail(domain)
    if (ok === false) add(3, 'email domain does not exist')
  }
  return { score, reasons }
}
