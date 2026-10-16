import { notFound } from 'next/navigation'
import { headers } from 'next/headers'
import { getTranslations, getLocale } from 'next-intl/server'
import { routing, INDEXABLE_LOCALES } from '@/i18n/routing'
import { i18nCols, i18nMerge } from '@/lib/i18nFields'
import Header from '@/components/Header'
import AnswerForm from '@/components/AnswerForm'
import { AcceptButton, GiveUpButton, RematchButton, EscalateHardButton } from '@/components/QuestionActions'
import OwnerReviewTracker from '@/components/OwnerReviewTracker'
import TranslatedQuestionBody from '@/components/TranslatedQuestionBody'
import TranslatedAnswerBody from '@/components/TranslatedAnswerBody'
import AnswerEditButton from '@/components/AnswerEditButton'
import { Link } from '@/i18n/navigation'
import { getTenantId } from '@/lib/tenant'
import { getTenantDisplayName } from '@/lib/tenantNames'
import { OG_LOCALE_MAP } from '@/lib/ogLocale'
import { createClient } from '@/lib/supabase/server'
import LocalDate from '@/components/LocalDate'
import type { Metadata } from 'next'

// 閲覧数はこの数に届くまで表示しない（「0 views」が並ぶと誰も見ていないサイトに見える・2026-10-07）
const MIN_VISIBLE_VIEWS = 10

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ result?: string }> }

// Google推奨のQAPage構造化データ(schema.org)を生成する。
// XSS対策として`<`をエスケープし、ユーザー投稿文に`</script>`等が
// 含まれていてもタグを閉じてしまわないようにする。
// pageUrl: この質問ページの絶対URL。GSCが「urlがありません」と指摘する
// Question/Answer/author の url を埋めるために使う（回答は #answer-<id> で該当箇所を指す）。
// upvoteCount は投票機能が無いため 0 固定（Googleは項目自体の存在を推奨するため明示する）。
function buildQAPageJsonLd(question: any, answers: any[], locale: string, poster: any, displayNameByUser: Record<string, string>, pageUrl: string): string {
  const answerAuthorName = (a: any) => displayNameByUser[a.user_id] ?? a.profiles?.username ?? 'Anonymous'
  // 【2026-10-07】AIの回答は人ではないので Organization として出す（以前は Person "Anonymous" になっていた）
  const answerAuthor = (a: any) => a.is_ai
    ? { '@type': 'Organization', name: 'Wisdom Assemble AI', url: pageUrl }
    : { '@type': 'Person', name: answerAuthorName(a), url: pageUrl }
  const toAnswer = (a: any) => ({
    '@type': 'Answer',
    text: a.body_i18n?.[locale] ?? a.body,
    dateCreated: a.created_at,
    url: `${pageUrl}#answer-${a.id}`,
    upvoteCount: 0,
    author: answerAuthor(a),
  })
  const accepted = answers.find((a) => a.is_accepted)
  const others = answers.filter((a) => !a.is_accepted)

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'QAPage',
    mainEntity: {
      '@type': 'Question',
      name: question.title_i18n?.[locale] ?? question.title,
      text: question.body_i18n?.[locale] ?? question.body,
      answerCount: answers.length,
      dateCreated: question.created_at,
      url: pageUrl,
      author: { '@type': 'Person', name: displayNameByUser[question.user_id] ?? poster?.username ?? 'Anonymous', url: pageUrl },
      ...(accepted ? { acceptedAnswer: toAnswer(accepted) } : {}),
      ...(others.length > 0 ? { suggestedAnswer: others.map(toAnswer) } : {}),
    },
  }
  return JSON.stringify(schema).replace(/</g, '\\u003c')
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug: rawSlug } = await params
  const slug = decodeURIComponent(rawSlug)
  const tenantId = await getTenantId()
  const supabase = await createClient()

  const locale = await getLocale()
  // 翻訳は表示中の言語と、hreflang の判定に使うインデックス対象の言語（en/ja）だけ読む（2026-10-16）
  const metaLocales = [locale, ...INDEXABLE_LOCALES]
  const { data: q } = await supabase
    .from('questions')
    .select(`title, body, source_locale, ${i18nCols('title_i18n', metaLocales)}, ${i18nCols('body_i18n', [locale])}`)
    .eq('tenant_id', tenantId)
    .eq('slug', slug)
    .single()
    .then((r) => ({ ...r, data: i18nMerge(i18nMerge(r.data as any, 'title_i18n', metaLocales), 'body_i18n', [locale]) }))

  if (!q) return {}

  const titleI18n = (q.title_i18n ?? {}) as Record<string, string>
  const bodyI18n = (q.body_i18n ?? {}) as Record<string, string>
  const title = titleI18n[locale] ?? q.title
  const description = (bodyI18n[locale] ?? q.body).slice(0, 160)

  // hreflang / canonical: 各言語版のURLを相互リンクし、重複コンテンツ判定を防ぐ。
  // 対象は「翻訳が存在する」かつ「インデックス対象(en/ja)」のロケールだけ。
  // ⚠️2026-09-05修正（E0b）：以前は routing.locales(8言語) で絞っていたため、
  //   sitemap と robots meta は INDEXABLE_LOCALES(en/ja) に絞ってあるのに
  //   hreflang だけ8言語ぶん出ており、noindex のページを指していた。
  //   （Googleは noindex を指す hreflang を無視するだけでペナルティは無いが、
  //     シグナルとして矛盾しているので揃える。実害はほぼゼロ＝低優先だった）
  //   ⭐将来6言語を解禁するときは INDEXABLE_LOCALES を足すだけで
  //     sitemap・robots・hreflang が揃って追従する。
  const host = (await headers()).get('host') ?? 'bug.wisdomassemble.com'
  const path = `/questions/${encodeURIComponent(slug)}`
  const availableLocales = [...new Set([q.source_locale ?? 'ja', ...Object.keys(titleI18n)])]
    .filter((loc) => INDEXABLE_LOCALES.includes(loc))
  const languages: Record<string, string> = {}
  for (const loc of availableLocales) languages[loc] = `https://${host}/${loc}${path}`
  // x-default はデフォルトロケール(en)があればそれ、無ければ元言語を指す
  languages['x-default'] = languages['en'] ?? `https://${host}/${q.source_locale ?? 'ja'}${path}`

  // 翻訳が存在するロケールなら自ページを、無い(=原文フォールバック表示)なら
  // 元言語ページをcanonicalにして、中身が原文のままの薄い言語ページを正規化しない。
  const canonicalLocale = availableLocales.includes(locale) ? locale : (q.source_locale ?? 'ja')

  // 【2026-10-07】SNSで共有したときのカードを、サイトトップではなくこの質問にする。
  // それまでは og:title・og:url などを layout（サイトトップ）から引き継いでおり、質問を共有してもトップのカードが出ていた。
  // ⚠️openGraph は子で指定すると丸ごと置き換わるので、画像（layout と同じテナント画像）もここで指定する。
  const tenantIdForOg = await getTenantId()
  const siteName = getTenantDisplayName(tenantIdForOg, 'Wisdom Assemble')
  const ogImage = `https://${host}/og/${tenantIdForOg}.png`
  const canonicalUrl = `https://${host}/${canonicalLocale}${path}`
  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
      languages,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName,
      locale: OG_LOCALE_MAP[locale] ?? 'en_US',
      type: 'article',
      images: [{ url: ogImage, width: 1200, height: 630, alt: siteName }],
    },
    twitter: { card: 'summary_large_image', title, description, images: [ogImage] },
  }
}

export default async function QuestionPage({ params, searchParams }: Props) {
  const { slug: rawSlug } = await params
  const { result: resultParam } = await searchParams
  const slug = decodeURIComponent(rawSlug)
  const t = await getTranslations('questionPage')
  const tTitles = await getTranslations('titles')
  const locale = await getLocale()
  const tenantId = await getTenantId()
  const supabase = await createClient()
  const pageHost = (await headers()).get('host') ?? 'bug.wisdomassemble.com'

  const { data: { user } } = await supabase.auth.getUser()

  const { data: question, error: qErr } = await supabase
    .from('questions')
    // 翻訳は表示中の言語だけ読む（以前は '*' で8言語ぶん丸ごと・2026-10-16）。ip_address は読まない
    .select(`id, tenant_id, user_id, title, body, slug, status, ai_answer, ai_answered_at, solved_at, solved_by, view_count, created_at, updated_at, ai_score, matched_b_id, matched_b_deadline, matched_c_id, matched_c_deadline, time_limit_hours, owner_reviewed_at, tags, source_locale, ${i18nCols('title_i18n', [locale])}, ${i18nCols('body_i18n', [locale])}, ${i18nCols('tags_i18n', [locale], true)}, profiles!questions_user_id_fkey(username, display_name)`)
    .eq('tenant_id', tenantId)
    .eq('slug', slug)
    .maybeSingle()
    .then((r) => ({ ...r, data: r.data && ['title_i18n', 'body_i18n', 'tags_i18n'].reduce((row, col) => i18nMerge(row, col, [locale]), r.data as any) }))

  if (qErr) {
    console.error('question fetch error:', JSON.stringify(qErr))
    // 【2026-10-16】DBの失敗を「ページが無い（404）」にしない。404だとGoogleに「消えた」と思われる。
    // エラー（5xx）なら一時的な不具合として、あとで読み直してもらえる（10/8の停止の後に見つかった）。
    throw new Error('question fetch failed')
  }
  if (!question) notFound()

  // 構造化データ(JSON-LD)のurl項目用。generateMetadata の canonical と同じ基準で言語を決める
  // （翻訳があるインデックス対象の言語なら表示中の言語、無ければ元の言語）。2026-10-07
  const hasLocaleVersion = (question.source_locale ?? 'ja') === locale || !!(question.title_i18n as Record<string, string> | null)?.[locale]
  const jsonLdLocale = hasLocaleVersion && INDEXABLE_LOCALES.includes(locale) ? locale : (question.source_locale ?? 'ja')
  const pageUrl = `https://${pageHost}/${jsonLdLocale}/questions/${encodeURIComponent(slug)}`

  const { data: answers } = await supabase
    .from('answers')
    // 翻訳は表示中の言語だけ読む（以前は '*' で全回答の8言語ぶん・2026-10-16）
    .select(`id, question_id, tenant_id, user_id, body, is_ai, is_accepted, created_at, updated_at, ai_score, source_locale, ${i18nCols('body_i18n', [locale])}, profiles(username, display_name)`)
    .eq('question_id', question.id)
    .order('created_at', { ascending: true })
    .then((r) => ({ ...r, data: r.data && (r.data as any[]).map((a) => i18nMerge(a, 'body_i18n', [locale])) }))

  // 質問者・回答者の表示名とアクティブ称号を取得（このテナントの tenant_profiles のみ）。
  // 表示名は profiles ではなく tenant_profiles を正とする（マイページの編集を反映するため）。
  const nameUserIds = [...new Set([question.user_id, ...(answers ?? []).map((a: any) => a.user_id)].filter(Boolean))]
  const activeTitleByUser: Record<string, string> = {}
  const displayNameByUser: Record<string, string> = {}
  const titleMap: Record<string, string> = {}
  if (nameUserIds.length > 0) {
    const { data: tenantProfileRows } = await supabase
      .from('tenant_profiles')
      .select('user_id, display_name, active_title_id')
      .eq('tenant_id', tenantId)
      .in('user_id', nameUserIds)
    for (const row of tenantProfileRows ?? []) {
      if (row.active_title_id) activeTitleByUser[row.user_id] = row.active_title_id
      if (row.display_name) displayNameByUser[row.user_id] = row.display_name
    }
    const activeTitleIds = [...new Set(Object.values(activeTitleByUser))]
    if (activeTitleIds.length > 0) {
      const { data: titleRows } = await supabase
        .from('titles')
        .select('id, name')
        .in('id', activeTitleIds)
      for (const row of titleRows ?? []) titleMap[row.id] = tTitles.has(row.id) ? tTitles(row.id) : row.name
    }
  }

  // ビュー数インクリメント（fire and forget）。
  // questions_update RLS が auth.uid()=user_id に絞られているため直接UPDATEだと
  // 所有者以外・匿名の閲覧で増えない。RLS迂回のsecurity definer RPCで加算する。
  // 【2026-10-07】await する。postgrest は then されるまでリクエストを送らないので、await 無しでは
  // 7/21以降一度も加算されていなかった（「0 views」の正体）。失敗しても表示は止めない。
  await supabase.rpc('increment_view_count', { p_question_id: question.id }).then(() => {}, () => {})

  const poster = question.profiles as any
  const isOwner = user?.id === question.user_id
  const isSolved = question.status === 'solved'
  const isHard = question.status === 'hard'
  const isOpen = question.status === 'open'
  const isMatchedC = question.status === 'matched_c'
  const hasAnswers = (answers?.length ?? 0) > 0
  // Cが実際に回答したかどうか
  const hasCAnswer = isMatchedC && question.matched_c_id
    ? (answers ?? []).some((a: any) => a.user_id === question.matched_c_id)
    : false
  // 期限切れチェック
  const bExpired = question.matched_b_deadline && new Date(question.matched_b_deadline) < new Date()
  const cExpired = question.matched_c_deadline && new Date(question.matched_c_deadline) < new Date()

  // Bが回答済み or 期限切れ → 次の専門家に依頼 or 高難度昇格が選べる
  const canRematch = isOwner && !isSolved && isOpen && question.matched_b_id && (hasAnswers || !!bExpired)
  // Cが回答済みの場合のみ高難度移行ボタンを表示（絶対ルール）
  const canEscalateHard = isOwner && !isSolved && !isHard && isMatchedC && hasCAnswer

  // マッチングされた本人かどうか
  const isMatchedB = user?.id === question.matched_b_id && isOpen && !bExpired
  const isMatchedCUser = user?.id === question.matched_c_id && isMatchedC && !cExpired

  // 期限切れ専門家かどうか（UI表示用）
  const isExpiredMatchedB = user?.id === question.matched_b_id && isOpen && !!bExpired
  const isExpiredMatchedCUser = user?.id === question.matched_c_id && isMatchedC && !!cExpired

  // 自分がすでに回答済みか
  const alreadyAnswered = user
    ? (answers ?? []).some((a: any) => a.user_id === user.id && !a.is_ai)
    : false

  // 回答フォームを表示すべきか（マッチングされた本人 かつ 未回答）
  const showAnswerForm = (isMatchedB || isMatchedCUser) && !isSolved && !alreadyAnswered

  // 投稿直後のみ：類似の解決済み質問を取得
  let similarQuestions: { id: string; title: string; slug: string }[] = []
  if (resultParam) {
    // QuestionForm側と同じ区切り文字にする。()%\ を落とさないと PostgREST の .or() が
    // 壊れ、タイトルに括弧が入っているだけで無言で0件になる（サーバ側だけ抜けていた）。
    const keywords = question.title
      .split(/[\s　、。？！,.!?()（）*%\\]+/)
      .filter((w: string) => w.length >= 2)
      .slice(0, 5)
    if (keywords.length > 0) {
      // 閲覧中の言語の翻訳も対象にする（元言語だけだと、別の言語で投稿された
      // 解決済み質問が候補に出てこない）。localeは既知のものだけ埋め込む。
      const useI18n = (routing.locales as readonly string[]).includes(locale)
      const orFilter = keywords
        .flatMap((k: string) =>
          useI18n
            ? [`title.ilike.%${k}%`, `title_i18n->>${locale}.ilike.%${k}%`]
            : [`title.ilike.%${k}%`]
        )
        .join(',')
      const { data: similar } = await supabase
        .from('questions')
        .select(`id, title, ${i18nCols('title_i18n', [locale])}, slug`)
        .eq('tenant_id', tenantId)
        .eq('status', 'solved')
        .neq('id', question.id)
        .or(orFilter)
        .limit(4)
      // 表示言語のタイトルで出す（以前は英語画面でも原文タイトルだった・2026-10-07）
      similarQuestions = ((similar ?? []) as any[]).map((sq) => i18nMerge(sq, 'title_i18n', [locale])).map((sq: any) => ({
        id: sq.id,
        slug: sq.slug,
        title: (sq.title_i18n as Record<string, string> | null)?.[locale] ?? sq.title,
      }))
    }
  }

  return (
    <>
      {hasAnswers && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: buildQAPageJsonLd(question, answers ?? [], locale, poster, displayNameByUser, pageUrl) }}
        />
      )}
      <Header />
      <main className="max-w-3xl mx-auto px-4 py-8 w-full">

        {/* パンくずリスト */}
        <nav aria-label="breadcrumb" className="mb-4 text-xs text-gray-400 truncate">
          <Link prefetch={false} href="/" className="hover:text-gray-600 hover:underline">
            {t('breadcrumbHome')}
          </Link>
          <span className="mx-1.5">/</span>
          <span className="text-gray-500">{question.title_i18n?.[locale] ?? question.title}</span>
        </nav>

        {/* オーナーが訪問したら既読マーク */}
        {isOwner && hasAnswers && <OwnerReviewTracker questionId={question.id} />}

        {/* 投稿直後バナー */}
        {resultParam === 'ai' && (
          <div className="mb-5 p-4 bg-purple-50 border border-purple-200 rounded-lg flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-500">
            <span className="text-lg font-bold text-purple-700">{t('aiLabel')}</span>
            <div>
              <p className="text-sm font-semibold text-purple-800">{t('aiAnsweredTitle')}</p>
              <p className="text-xs text-purple-600 mt-0.5">{t('aiAnsweredBody')}</p>
            </div>
          </div>
        )}
        {resultParam === 'matched' && (
          <div className="mb-5 p-4 bg-green-50 border border-green-200 rounded-lg flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-500">
            <span className="text-lg font-bold text-green-700">●</span>
            <div>
              <p className="text-sm font-semibold text-green-800">{t('matchedTitle')}</p>
              <p className="text-xs text-green-600 mt-0.5">{t('matchedBody')}</p>
            </div>
          </div>
        )}
        {resultParam === 'pending' && (
          <div className="mb-5 p-4 bg-blue-50 border border-blue-200 rounded-lg flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-500">
            <span className="text-lg font-bold text-blue-700">●</span>
            <div>
              <p className="text-sm font-semibold text-blue-800">{t('pendingTitle')}</p>
              <p className="text-xs text-blue-600 mt-0.5">{t('pendingBody')}</p>
            </div>
          </div>
        )}

        {/* 類似の解決済み質問 */}
        {similarQuestions.length > 0 && (
          <div className="mb-5 p-4 bg-gray-50 border border-gray-200 rounded-lg">
            <p className="text-xs font-semibold text-gray-500 mb-2">{t('similarSolved')}</p>
            <ul className="space-y-1">
              {similarQuestions.map(q => (
                <li key={q.id}>
                  <a
                    href={`/questions/${q.slug}`}
                    className="text-sm text-blue-600 hover:underline"
                  >
                    {q.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 質問 */}
        <article className="mb-8">
          <div className="flex items-center gap-2 mb-3">
            <StatusBadge status={question.status} matchedBId={question.matched_b_id} ownerWaiting={isOwner && hasAnswers && !isSolved} t={t} />
          </div>
          <TranslatedQuestionBody
            title={question.title}
            translatedTitle={question.title_i18n?.[locale] ?? null}
            body={question.body}
            translatedBody={question.body_i18n?.[locale] ?? null}
            meta={
              <p className="text-xs text-gray-400 mb-4">
                {displayNameByUser[question.user_id] ?? poster?.username} ·{' '}
                <LocalDate iso={question.created_at} locale={locale} />
                {/* 【2026-10-07】閲覧数は少ないうちは出さない（「0 views」が並ぶと誰も見ていないサイトに見える） */}
                {question.view_count >= MIN_VISIBLE_VIEWS && <> · {question.view_count} {t('views')}</>}
              </p>
            }
            notice={t('translationNotice')}
            showOriginalLabel={t('showOriginal')}
            showTranslationLabel={t('showTranslation')}
          />
        </article>

        {/* 高難度クエストバナー */}
        {isHard && (
          <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm font-medium text-red-800">{t('hardBannerTitle')}</p>
            <p className="text-xs text-red-700 mt-1">
              {t('hardBannerBody')}
            </p>
          </div>
        )}

        {/* 回答一覧 */}
        {answers && answers.length > 0 && (
          <section className="mb-8">
            <h2 className="text-base font-semibold mb-4 border-b pb-2">
              {t('answersHeading', { count: answers.length })}
            </h2>
            <ul className="space-y-6">
              {answers.map((a) => {
                const responder = a.profiles as any
                return (
                  <li
                    key={a.id}
                    id={`answer-${a.id}`}
                    className={`p-4 rounded-lg border ${
                      a.is_accepted
                        ? 'border-green-300 bg-green-50'
                        : a.is_ai
                        ? 'border-purple-200 bg-purple-50'
                        : 'border-gray-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-2 text-xs text-gray-500">
                      {a.is_ai ? (
                        <span className="font-medium text-purple-700">{t('aiLabel')}</span>
                      ) : (
                        <>
                          <span className="font-medium text-gray-700">
                            {displayNameByUser[a.user_id] ?? responder?.username}
                          </span>
                          {activeTitleByUser[a.user_id] && titleMap[activeTitleByUser[a.user_id]] && (
                            <span className="text-xs px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">
                              {titleMap[activeTitleByUser[a.user_id]]}
                            </span>
                          )}
                        </>
                      )}
                      {a.is_accepted && (
                        <span className="text-green-700 font-medium">{t('bestAnswer')}</span>
                      )}
                      <span><LocalDate iso={a.created_at} locale={locale} /></span>
                    </div>
                    <TranslatedAnswerBody
                      body={a.body}
                      translatedBody={a.body_i18n?.[locale] ?? null}
                      notice={t('translationNotice')}
                      showOriginalLabel={t('showOriginal')}
                      showTranslationLabel={t('showTranslation')}
                    />

                    {/* 回答者本人：自分の回答を編集（2026-10-07） */}
                    {user && !a.is_ai && a.user_id === user.id && (
                      <AnswerEditButton answerId={a.id} initialBody={a.body} />
                    )}

                    {/* 質問者：ベストアンサーボタン */}
                    {isOwner && !isSolved && !a.is_accepted && (
                      <AcceptButton questionId={question.id} answerId={a.id} />
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {/* 期限切れ専門家向けメッセージ */}
        {(isExpiredMatchedB || isExpiredMatchedCUser) && !isSolved && (
          <div className="border-t pt-6 p-4 bg-gray-100 rounded text-sm text-gray-500 text-center">
            {t('expiredMessage')}
          </div>
        )}

        {/* マッチング待ち（自分はBでもCでもない場合） */}
        {isOpen && question.matched_b_id && !isSolved && user && !isOwner && !showAnswerForm && !isExpiredMatchedB && (alreadyAnswered || !bExpired) && (
          <div className="border-t pt-6 p-4 bg-gray-50 rounded text-sm text-gray-500 text-center">
            {alreadyAnswered ? t('alreadyAnswered') : t('waitingForMatch')}
          </div>
        )}
        {isMatchedC && question.matched_c_id && !isSolved && user && !isOwner && !showAnswerForm && !isExpiredMatchedCUser && (alreadyAnswered || !cExpired) && (
          <div className="border-t pt-6 p-4 bg-gray-50 rounded text-sm text-gray-500 text-center">
            {alreadyAnswered ? t('alreadyAnswered') : t('waitingForMatch')}
          </div>
        )}
        {/* matched_b_id/c_id がnull = 候補者なしで止まっている → hardと同じ扱いで全員に開放 */}
        {((isOpen && !question.matched_b_id) || (isMatchedC && !question.matched_c_id)) && !isSolved && (
          <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm font-medium text-red-800">{t('noExpertBannerTitle')}</p>
            <p className="text-xs text-red-700 mt-1">
              {t('noExpertBannerBody')}
            </p>
          </div>
        )}
        {((isOpen && !question.matched_b_id) || (isMatchedC && !question.matched_c_id)) && user && !isOwner && !isSolved && !alreadyAnswered && (
          <section className="border-t pt-6">
            <AnswerForm questionId={question.id} />
          </section>
        )}

        {/* 回答フォーム（マッチングされた本人のみ） */}
        {showAnswerForm && (
          <section className="border-t pt-6">
            <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded text-sm text-amber-800">
              {t('askToAnswer')}
            </div>
            <AnswerForm questionId={question.id} />
            <GiveUpButton questionId={question.id} />
          </section>
        )}

        {/* 【2026-10-07】AI回答済みの質問にも人間が回答を足せる（AIの回答へのセカンドオピニオン）。
            それまでは回答欄が出ず、AIの回答しか無いページに人間の知見を足す手段が無かった。 */}
        {question.status === 'ai_answered' && user && !isOwner && !alreadyAnswered && (
          <section className="border-t pt-6">
            <AnswerForm questionId={question.id} />
          </section>
        )}

        {/* 高難度クエストの回答フォーム（全員オープン） */}
        {isHard && user && !isOwner && !alreadyAnswered && (
          <section className="border-t pt-6">
            <AnswerForm questionId={question.id} />
          </section>
        )}

        {/* 【2026-10-07】誰でも回答できる質問（高難度・AI回答済み・担当者なし）に回答済みの人には、欄の代わりに「回答しました」を出す
            （以前は欄が出たままで、送ると「回答済み」エラーになっていた） */}
        {user && !isOwner && !isSolved && alreadyAnswered &&
          (isHard || question.status === 'ai_answered' || (isOpen && !question.matched_b_id) || (isMatchedC && !question.matched_c_id)) && (
          <p className="border-t pt-6 text-center text-sm text-green-600">{t('alreadyAnswered')}</p>
        )}

        {/* 質問者向けアクション（回答が届いているか期限切れで未解決の場合） */}
        {isOwner && !isSolved && (canRematch || canEscalateHard || isMatchedC) && (
          <div className="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-lg">
            {canRematch && (
              <>
                {hasAnswers ? (
                  <>
                    <p className="text-sm font-medium text-amber-800 mb-1">{t('ownerRematchHasAnswerTitle')}</p>
                    <p className="text-xs text-amber-600 mb-3">{t('ownerRematchHasAnswerBody')}</p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-medium text-amber-800 mb-1">{t('ownerRematchNoAnswerTitle')}</p>
                    <p className="text-xs text-amber-600 mb-3">{t('ownerRematchNoAnswerBody')}</p>
                  </>
                )}
                <RematchButton questionId={question.id} />
                <EscalateHardButton questionId={question.id} />
              </>
            )}
            {canEscalateHard && (
              <>
                <p className="text-sm font-medium text-amber-800 mb-1">{t('ownerEscalateTitle')}</p>
                <p className="text-xs text-amber-600 mb-3">{t('ownerEscalateBody')}</p>
                <EscalateHardButton questionId={question.id} />
              </>
            )}
            {!canRematch && !canEscalateHard && isMatchedC && (
              <p className="text-sm text-amber-700">{t('ownerMatchedCWaiting')}<br /><span className="text-xs text-amber-600">{t('ownerMatchedCWaitingNote')}</span></p>
            )}
            {!canRematch && !canEscalateHard && !isMatchedC && (
              <p className="text-sm text-amber-700">{t('ownerHasAnswers')}</p>
            )}
          </div>
        )}


        {isSolved && (
          <p className="text-center text-sm text-green-600 py-4">{t('solved')}</p>
        )}

        {/* ログインしていない場合 */}
        {/* 【2026-10-07】誰でも回答できる質問のときだけ出す（担当の専門家が対応中の質問では、ログインしても回答できない） */}
        {!user && (isHard || question.status === 'ai_answered' || (isOpen && !question.matched_b_id) || (isMatchedC && !question.matched_c_id)) && (
          <div className="border-t pt-6 text-center text-sm text-gray-500">
            {t('loginRequired')} <a href={`/auth/login?next=/questions/${slug}`} className="underline">{t('loginLink')}</a> {t('loginRequiredSuffix')}
          </div>
        )}
      </main>
    </>
  )
}

function StatusBadge({ status, matchedBId, ownerWaiting, t }: { status: string; matchedBId?: string | null; ownerWaiting?: boolean; t: Awaited<ReturnType<typeof getTranslations>> }) {
  if (ownerWaiting) {
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-100 text-amber-700">
        {t('youAreWaitingReview')}
      </span>
    )
  }
  const map: Record<string, { label: string; className: string }> = {
    open:         { label: t('statusOpen'),          className: 'bg-blue-50 text-blue-700' },
    open_matched: { label: t('statusOpenMatched'),    className: 'bg-yellow-50 text-yellow-700' },
    ai_answered:  { label: t('statusAiAnswered'),     className: 'bg-purple-50 text-purple-700' },
    matched:      { label: t('statusMatched'),        className: 'bg-yellow-50 text-yellow-700' },
    matched_c:    { label: t('statusMatchedC'),       className: 'bg-orange-50 text-orange-700' },
    solved:       { label: t('statusSolved'),         className: 'bg-green-50 text-green-700' },
    hard:         { label: t('statusHard'),           className: 'bg-red-50 text-red-700' },
  }
  const key = status === 'open' && matchedBId ? 'open_matched' : status
  const { label, className } = map[key] ?? map.open
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${className}`}>
      {label}
    </span>
  )
}
