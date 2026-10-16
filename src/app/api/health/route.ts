/* 【2026-10-16】見張り（GitHub Actions の post-deploy-check）用の確認口。
   DB（Supabase）に1回だけ軽く問い合わせ、8秒以内に返らなければ 503 を返す。
   10/8にDBの窓口（PostgREST）が無応答になったとき、ページは「ずっと待たされる」だけで、
   見張りは「サイトの不調（再ビルドで直る）」と「DBの停止（Supabaseの再起動が要る）」を区別できなかった。 */
export const dynamic = 'force-dynamic'

const DB_TIMEOUT_MS = 8000

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS)
  const headers = { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' }
  try {
    const res = await fetch(`${url}/rest/v1/tenants?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: controller.signal,
      cache: 'no-store',
    })
    return new Response(res.ok ? 'ok' : `db error ${res.status}`, { status: res.ok ? 200 : 503, headers })
  } catch {
    return new Response('db timeout', { status: 503, headers })
  } finally {
    clearTimeout(timer)
  }
}
