import type { PackLang } from '../src/packs/schema'
import { spoilerContains } from '../src/packs/spoilers'
import { isDeniedGlossToken, loadDenylist, nfcUpper } from './lemma-denylist'
import { listedNameRejected } from './lemma-names'
import { isStockName, stockNameInText } from './tatoeba-stock-names'

export function capitalizedNameRejected(lang: PackLang, word: string): boolean {
  return /^\p{Lu}/u.test(word) && listedNameRejected(lang, word)
}

/**
 * Lemma AUN's gloss is todavía ("still"). Unaccented "aun" is the other word
 * ("even", including "aun así").
 */
export function aunAsiMismatch(sentence: string, word: string): boolean {
  return nfcUpper(word) === 'AUN' && /(?<![\p{L}])aun(?![\p{L}])/iu.test(sentence)
}

/**
 * Guards every candidate must pass (ADR 0048): whole-word lemma match, denylist
 * (profanity/slur) tokens, no capitalized person names, and no Tatoeba stock
 * persona names at any position (#247 reopen, #279). A capitalised stock-name
 * token is rejected even when it is the lemma, except in German, where the
 * lemma's own spelling stays allowed. A lowercase use stays allowed.
 * The lemma stays exempt from the denylist (isDeniedGlossToken skips it).
 */
export function sentenceAllowed(sentence: string, lang: PackLang, word: string): boolean {
  return spoilerContains(sentence, word) && sentenceContentAllowed(sentence, lang, word)
}

export function sentenceContentAllowed(sentence: string, lang: PackLang, word: string): boolean {
  if (aunAsiMismatch(sentence, word)) return false
  if (stockNameInText(sentence, word, lang)) return false
  const DENY = loadDenylist()
  const re = /[\p{L}\p{M}]+/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(sentence)) !== null) {
    const tok = m[0]!
    if (isDeniedGlossToken(tok, lang, word, DENY)) return false
    const ownGermanStockLemma =
      lang === 'de' && nfcUpper(tok) === nfcUpper(word) && isStockName(tok)
    if (!ownGermanStockLemma && capitalizedNameRejected(lang, tok)) {
      return false
    }
  }
  return true
}
