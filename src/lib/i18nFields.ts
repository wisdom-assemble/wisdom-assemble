import { routing } from '@/i18n/routing'

/* 【2026-10-16】翻訳の列（title_i18n・body_i18n・tags_i18n＝8言語ぶん）を丸ごと読まず、表示に要る言語だけをDBから取り出す。
   10/8の本番停止（Supabase無料プランのメモリが1日じゅう上限超え→窓口のPostgRESTが固まった）の対策で、
   1ページあたりにDBから読むデータ量を減らす。質問ページは質問と全回答の8言語ぶんを毎回読んでいた。
   取り出した値は { [locale]: 値 } の形に戻すので、呼び出し側の `x_i18n?.[locale]` はそのまま動く。
   値が無い言語はキーを作らない（＝翻訳の有無の判定は今までと同じ）。 */

const KNOWN_LOCALES = routing.locales as readonly string[]

function usable(locales: readonly string[]): string[] {
  // localeは select 句にそのまま埋まるので、既知のロケール以外は絶対に通さない
  return [...new Set(locales)].filter((l) => KNOWN_LOCALES.includes(l))
}

/** select句の一部。`title_i18n__ja:title_i18n->>ja` の形で、指定した言語だけを別名で取る。
 *  json=true は値が配列など（tags_i18n）のとき。`->` で JSON のまま取る。 */
export function i18nCols(column: string, locales: readonly string[], json = false): string {
  const op = json ? '->' : '->>'
  return usable(locales).map((l) => `${column}__${l}:${column}${op}${l}`).join(',')
}

/** i18nCols で取った別名を { [locale]: 値 } にまとめ直して column に入れる（別名は消す） */
export function i18nMerge<T>(row: T, column: string, locales: readonly string[]): T {
  if (!row) return row
  const r = row as Record<string, unknown>
  const merged: Record<string, unknown> = {}
  for (const l of usable(locales)) {
    const key = `${column}__${l}`
    if (r[key] != null) merged[l] = r[key]
    delete r[key]
  }
  r[column] = merged
  return row
}
