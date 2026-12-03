/**
 * Read RIS and normalize to CSL-JSON without I/O.
 *
 * Source: Python implementation in RIS Citation Tool, MIT License (2026).
 * No DOM, storage, fetch, or filesystem calls are made by this module.
 * Source fields remain in records; record/line positions are one-based.
 */

const RIS_TYPES = new Map(Object.entries({
  JOUR: 'article-journal', JFULL: 'article-journal', EJOUR: 'article-journal',
  BOOK: 'book', EBOOK: 'book', CHAP: 'chapter', ECHAP: 'chapter',
  CONF: 'paper-conference', CPAPER: 'paper-conference', THES: 'thesis',
  RPRT: 'report', ELEC: 'webpage', WEB: 'webpage', NEWS: 'article-newspaper',
  MGZN: 'article-magazine', UNPB: 'manuscript', DATA: 'dataset', COMP: 'software',
  PAT: 'patent', MAP: 'map', GEN: 'article',
}));
const JOURNAL_TYPES = new Set(['article-journal', 'article-magazine', 'article-newspaper']);
const FIELD = /^[ \t]*([A-Za-z0-9]{2})([ \t]+)-[ \t]?(.*)$/;
const DOI = /^10\.\p{Decimal_Number}{4,9}\/\S+$/iu;
const DOI_URL = /^https?:\/\/(?:dx\.)?doi\.org\//i;
const ET_AL = /(?:^|[^\p{L}\p{N}_])et\s+al\.?\s*$/iu;
const PAGE_RANGE = /^([A-Za-z]*\p{Decimal_Number}+)\s*[-–—]\s*([A-Za-z]*\p{Decimal_Number}+)$/u;
const SUFFIX = /^(?:Jr\.?|Sr\.?|I{1,3}|IV|V|VI)$/i;
const SPACE_SOURCE = '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const SPACES = new RegExp(SPACE_SOURCE + '+', 'g');
const TRIM_SPACES = new RegExp('^' + SPACE_SOURCE + '+|' + SPACE_SOURCE + '+$', 'g');
const FIRST_SPACE = new RegExp('^' + SPACE_SOURCE);
const DIGIT_ZEROES = [48,1632,1776,1984,2406,2534,2662,2790,2918,3046,3174,3302,3430,3558,3664,3792,3872,4160,4240,6112,6160,6470,6608,6784,6800,6992,7088,7232,7248,42528,43216,43264,43472,43504,43600,44016,65296,66720,68912,69734,69872,69942,70096,70384,70736,70864,71248,71360,71472,71904,72016,72784,73040,73120,73552,92768,92864,93008,120782,120792,120802,120812,120822,123200,123632,124144,125264,130032];
// The case-fold additions below are inserted from Python's Unicode tables.
const CASE_FOLD = new Map(Object.entries({"µ":"μ","ß":"ss","ŉ":"ʼn","ſ":"s","ǰ":"ǰ","ͅ":"ι","ΐ":"ΐ","ΰ":"ΰ","ς":"σ","ϐ":"β","ϑ":"θ","ϕ":"φ","ϖ":"π","ϰ":"κ","ϱ":"ρ","ϵ":"ε","և":"եւ","Ꭰ":"Ꭰ","Ꭱ":"Ꭱ","Ꭲ":"Ꭲ","Ꭳ":"Ꭳ","Ꭴ":"Ꭴ","Ꭵ":"Ꭵ","Ꭶ":"Ꭶ","Ꭷ":"Ꭷ","Ꭸ":"Ꭸ","Ꭹ":"Ꭹ","Ꭺ":"Ꭺ","Ꭻ":"Ꭻ","Ꭼ":"Ꭼ","Ꭽ":"Ꭽ","Ꭾ":"Ꭾ","Ꭿ":"Ꭿ","Ꮀ":"Ꮀ","Ꮁ":"Ꮁ","Ꮂ":"Ꮂ","Ꮃ":"Ꮃ","Ꮄ":"Ꮄ","Ꮅ":"Ꮅ","Ꮆ":"Ꮆ","Ꮇ":"Ꮇ","Ꮈ":"Ꮈ","Ꮉ":"Ꮉ","Ꮊ":"Ꮊ","Ꮋ":"Ꮋ","Ꮌ":"Ꮌ","Ꮍ":"Ꮍ","Ꮎ":"Ꮎ","Ꮏ":"Ꮏ","Ꮐ":"Ꮐ","Ꮑ":"Ꮑ","Ꮒ":"Ꮒ","Ꮓ":"Ꮓ","Ꮔ":"Ꮔ","Ꮕ":"Ꮕ","Ꮖ":"Ꮖ","Ꮗ":"Ꮗ","Ꮘ":"Ꮘ","Ꮙ":"Ꮙ","Ꮚ":"Ꮚ","Ꮛ":"Ꮛ","Ꮜ":"Ꮜ","Ꮝ":"Ꮝ","Ꮞ":"Ꮞ","Ꮟ":"Ꮟ","Ꮠ":"Ꮠ","Ꮡ":"Ꮡ","Ꮢ":"Ꮢ","Ꮣ":"Ꮣ","Ꮤ":"Ꮤ","Ꮥ":"Ꮥ","Ꮦ":"Ꮦ","Ꮧ":"Ꮧ","Ꮨ":"Ꮨ","Ꮩ":"Ꮩ","Ꮪ":"Ꮪ","Ꮫ":"Ꮫ","Ꮬ":"Ꮬ","Ꮭ":"Ꮭ","Ꮮ":"Ꮮ","Ꮯ":"Ꮯ","Ꮰ":"Ꮰ","Ꮱ":"Ꮱ","Ꮲ":"Ꮲ","Ꮳ":"Ꮳ","Ꮴ":"Ꮴ","Ꮵ":"Ꮵ","Ꮶ":"Ꮶ","Ꮷ":"Ꮷ","Ꮸ":"Ꮸ","Ꮹ":"Ꮹ","Ꮺ":"Ꮺ","Ꮻ":"Ꮻ","Ꮼ":"Ꮼ","Ꮽ":"Ꮽ","Ꮾ":"Ꮾ","Ꮿ":"Ꮿ","Ᏸ":"Ᏸ","Ᏹ":"Ᏹ","Ᏺ":"Ᏺ","Ᏻ":"Ᏻ","Ᏼ":"Ᏼ","Ᏽ":"Ᏽ","ᏸ":"Ᏸ","ᏹ":"Ᏹ","ᏺ":"Ᏺ","ᏻ":"Ᏻ","ᏼ":"Ᏼ","ᏽ":"Ᏽ","ᲀ":"в","ᲁ":"д","ᲂ":"о","ᲃ":"с","ᲄ":"т","ᲅ":"т","ᲆ":"ъ","ᲇ":"ѣ","ᲈ":"ꙋ","ẖ":"ẖ","ẗ":"ẗ","ẘ":"ẘ","ẙ":"ẙ","ẚ":"aʾ","ẛ":"ṡ","ẞ":"ss","ὐ":"ὐ","ὒ":"ὒ","ὔ":"ὔ","ὖ":"ὖ","ᾀ":"ἀι","ᾁ":"ἁι","ᾂ":"ἂι","ᾃ":"ἃι","ᾄ":"ἄι","ᾅ":"ἅι","ᾆ":"ἆι","ᾇ":"ἇι","ᾈ":"ἀι","ᾉ":"ἁι","ᾊ":"ἂι","ᾋ":"ἃι","ᾌ":"ἄι","ᾍ":"ἅι","ᾎ":"ἆι","ᾏ":"ἇι","ᾐ":"ἠι","ᾑ":"ἡι","ᾒ":"ἢι","ᾓ":"ἣι","ᾔ":"ἤι","ᾕ":"ἥι","ᾖ":"ἦι","ᾗ":"ἧι","ᾘ":"ἠι","ᾙ":"ἡι","ᾚ":"ἢι","ᾛ":"ἣι","ᾜ":"ἤι","ᾝ":"ἥι","ᾞ":"ἦι","ᾟ":"ἧι","ᾠ":"ὠι","ᾡ":"ὡι","ᾢ":"ὢι","ᾣ":"ὣι","ᾤ":"ὤι","ᾥ":"ὥι","ᾦ":"ὦι","ᾧ":"ὧι","ᾨ":"ὠι","ᾩ":"ὡι","ᾪ":"ὢι","ᾫ":"ὣι","ᾬ":"ὤι","ᾭ":"ὥι","ᾮ":"ὦι","ᾯ":"ὧι","ᾲ":"ὰι","ᾳ":"αι","ᾴ":"άι","ᾶ":"ᾶ","ᾷ":"ᾶι","ᾼ":"αι","ι":"ι","ῂ":"ὴι","ῃ":"ηι","ῄ":"ήι","ῆ":"ῆ","ῇ":"ῆι","ῌ":"ηι","ῒ":"ῒ","ΐ":"ΐ","ῖ":"ῖ","ῗ":"ῗ","ῢ":"ῢ","ΰ":"ΰ","ῤ":"ῤ","ῦ":"ῦ","ῧ":"ῧ","ῲ":"ὼι","ῳ":"ωι","ῴ":"ώι","ῶ":"ῶ","ῷ":"ῶι","ῼ":"ωι","ꭰ":"Ꭰ","ꭱ":"Ꭱ","ꭲ":"Ꭲ","ꭳ":"Ꭳ","ꭴ":"Ꭴ","ꭵ":"Ꭵ","ꭶ":"Ꭶ","ꭷ":"Ꭷ","ꭸ":"Ꭸ","ꭹ":"Ꭹ","ꭺ":"Ꭺ","ꭻ":"Ꭻ","ꭼ":"Ꭼ","ꭽ":"Ꭽ","ꭾ":"Ꭾ","ꭿ":"Ꭿ","ꮀ":"Ꮀ","ꮁ":"Ꮁ","ꮂ":"Ꮂ","ꮃ":"Ꮃ","ꮄ":"Ꮄ","ꮅ":"Ꮅ","ꮆ":"Ꮆ","ꮇ":"Ꮇ","ꮈ":"Ꮈ","ꮉ":"Ꮉ","ꮊ":"Ꮊ","ꮋ":"Ꮋ","ꮌ":"Ꮌ","ꮍ":"Ꮍ","ꮎ":"Ꮎ","ꮏ":"Ꮏ","ꮐ":"Ꮐ","ꮑ":"Ꮑ","ꮒ":"Ꮒ","ꮓ":"Ꮓ","ꮔ":"Ꮔ","ꮕ":"Ꮕ","ꮖ":"Ꮖ","ꮗ":"Ꮗ","ꮘ":"Ꮘ","ꮙ":"Ꮙ","ꮚ":"Ꮚ","ꮛ":"Ꮛ","ꮜ":"Ꮜ","ꮝ":"Ꮝ","ꮞ":"Ꮞ","ꮟ":"Ꮟ","ꮠ":"Ꮠ","ꮡ":"Ꮡ","ꮢ":"Ꮢ","ꮣ":"Ꮣ","ꮤ":"Ꮤ","ꮥ":"Ꮥ","ꮦ":"Ꮦ","ꮧ":"Ꮧ","ꮨ":"Ꮨ","ꮩ":"Ꮩ","ꮪ":"Ꮪ","ꮫ":"Ꮫ","ꮬ":"Ꮬ","ꮭ":"Ꮭ","ꮮ":"Ꮮ","ꮯ":"Ꮯ","ꮰ":"Ꮰ","ꮱ":"Ꮱ","ꮲ":"Ꮲ","ꮳ":"Ꮳ","ꮴ":"Ꮴ","ꮵ":"Ꮵ","ꮶ":"Ꮶ","ꮷ":"Ꮷ","ꮸ":"Ꮸ","ꮹ":"Ꮹ","ꮺ":"Ꮺ","ꮻ":"Ꮻ","ꮼ":"Ꮼ","ꮽ":"Ꮽ","ꮾ":"Ꮾ","ꮿ":"Ꮿ","ﬀ":"ff","ﬁ":"fi","ﬂ":"fl","ﬃ":"ffi","ﬄ":"ffl","ﬅ":"st","ﬆ":"st","ﬓ":"մն","ﬔ":"մե","ﬕ":"մի","ﬖ":"վն","ﬗ":"մխ"}));

const strip = value => value.replace(TRIM_SPACES, '');
const clean = value => value.replace(SPACES, ' ').replace(/^ | $/g, '');
const fold = value => Array.from(value, char => CASE_FOLD.get(char) ?? char.toLowerCase()).join('');
const comparison = value => fold(clean(value).replace(/\s*,\s*/g, ','));

function decimalASCII(value) {
  if (!value) return null;
  let result = '';
  for (const char of value) {
    const code = char.codePointAt(0);
    const zero = DIGIT_ZEROES.find(start => code >= start && code < start + 10);
    if (zero === undefined) return null;
    result += String(code - zero);
  }
  return result;
}

function decodePercent(value) {
  // Like urllib.parse.unquote: invalid UTF-8 is replaced, not silently dropped.
  return value.replace(/(?:%[0-9a-f]{2})+/ig, run => {
    const bytes = Uint8Array.from(run.match(/%[0-9a-f]{2}/ig), hex => parseInt(hex.slice(1), 16));
    return new TextDecoder('utf-8').decode(bytes);
  });
}

function normalizeDOI(value) {
  let doi = strip(value);
  for (let i = 0; i < 3; i++) {
    if (/^doi\s*:/i.test(doi)) doi = doi.replace(/^doi\s*:\s*/i, '');
    else if (DOI_URL.test(doi)) {
      // Split URL query/fragment before decoding, preserving %3F/%23 in DOI.
      doi = decodePercent(doi.replace(DOI_URL, '').split(/[?#]/, 1)[0]);
    } else break;
  }
  return DOI.test(doi) ? doi : null;
}

function diagnostic(code, message, record = null, line = null, severity = 'warning') {
  return {code, message, record, line, severity};
}

class RecordReader {
  constructor(result, index, record) { this.result = result; this.index = index; this.record = record; }
  warn(code, message, severity = 'warning') {
    this.result.diagnostics.push(diagnostic(code, message, this.index, null, severity));
  }
  values(tag) { return (this.record[tag] ?? []).map(clean).filter(Boolean); }
  first(...tags) {
    const values = tags.flatMap(tag => this.values(tag).map(value => [tag, value]));
    if (!values.length) return '';
    const [tag, selected] = values[0];
    if (values.slice(1).some(([, value]) => comparison(value) !== comparison(selected))) {
      this.warn('conflicting_fields', `${tags.join(', ')}に異なる値があります。${tag}の最初の値を使用しました。元データを確認してください。`);
    }
    return selected;
  }
  people(...tags) {
    const available = tags.map(tag => [tag, this.values(tag)]).filter(([, values]) => values.length);
    if (!available.length) return [];
    const [tag, names] = available[0];
    const canonical = names.map(comparison);
    if (available.slice(1).some(([, values]) => values.length !== canonical.length || values.some((name, i) => comparison(name) !== canonical[i]))) {
      this.warn('conflicting_author_aliases', `${tags.join(', ')}の人物一覧が一致しません。${tag}を使用しました。人物を自動で追加・削除していません。`);
    }
    return names.map(name => this.person(name));
  }
  person(raw) {
    if (ET_AL.test(raw)) {
      this.warn('truncated_author_list', `省略済みの著者表記「${raw}」があります。完全な著者一覧を取得してください。`);
      return {literal: raw};
    }
    if (raw.length >= 2 && raw.startsWith('{') && raw.endsWith('}')) return {literal: strip(raw.slice(1, -1))};
    if (raw.endsWith(',') && raw.split(',').length === 2) return {literal: strip(raw.slice(0, -1))};
    if (!raw.includes(',')) {
      this.warn('ambiguous_author_name', `人物名「${raw}」の姓と名を判別できないため、そのまま保持しました。個人名は「姓, 名」、団体名は「{団体名}」としてください。`);
      return {literal: raw};
    }
    const parts = raw.split(',').map(strip);
    if (!parts[0] || parts.length > 3) {
      this.warn('ambiguous_author_name', `人物名「${raw}」を分解できないため、そのまま保持しました。`);
      return {literal: raw};
    }
    const family = parts[0];
    let given = parts[1], suffix = '';
    if (parts.length === 3) {
      if (SUFFIX.test(parts[1]) && !SUFFIX.test(parts[2])) { suffix = parts[1]; given = parts[2]; }
      else if (SUFFIX.test(parts[2])) suffix = parts[2];
      else {
        this.warn('ambiguous_author_name', `人物名「${raw}」の3番目の要素を解釈できないため、そのまま保持しました。`);
        return {literal: raw};
      }
    }
    return {family, ...(given ? {given} : {}), ...(suffix ? {suffix} : {})};
  }
  date(...tags) {
    const candidates = [];
    for (const tag of tags) for (const raw of this.values(tag)) {
      const match = raw.match(/^(\p{Decimal_Number}{4})(?:[/-](\p{Decimal_Number}{0,2}))?(?:[/-](\p{Decimal_Number}{0,2}))?\/?$/u);
      if (!match || Number(decimalASCII(match[1])) === 0) {
        this.warn('invalid_date', `${tag}の日時「${raw}」を解釈できません。年を推測していません。`);
        continue;
      }
      const year = Number(decimalASCII(match[1]));
      const month = Number(decimalASCII(match[2] ?? '') || 0), day = Number(decimalASCII(match[3] ?? '') || 0);
      const parts = [year];
      if (month) {
        if (month >= 1 && month <= 12) {
          parts.push(month);
          if (day) {
            const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
            const maxDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
            if (day >= 1 && day <= maxDay) parts.push(day);
            else this.warn('invalid_date_component', `${tag}の日時「${raw}」の日が不正です。有効な年月のみ使用しました。`);
          }
        } else this.warn('invalid_date_component', `${tag}の日時「${raw}」の月が不正です。年のみ使用しました。`);
      } else if (day) this.warn('invalid_date_component', `${tag}の日時「${raw}」に月がありません。年のみ使用しました。`);
      candidates.push([tag, parts]);
    }
    if (!candidates.length) return null;
    let [selectedTag, selected] = candidates[0];
    for (const [tag, parts] of candidates.slice(1)) {
      const common = Math.min(parts.length, selected.length);
      if (parts.slice(0, common).some((value, i) => value !== selected[i])) {
        this.warn('conflicting_dates', `${tags.join(', ')}の日時が一致しません。${selectedTag}を優先しました。`);
      } else if (parts.length > selected.length) { selectedTag = tag; selected = parts; }
    }
    return {'date-parts': [selected]};
  }
  journal(abbreviations, mode) {
    let short = this.first('JA', 'J2');
    const fullValues = ['JF', 'T2', 'JO'].flatMap(tag => this.values(tag).map(value => [tag, value]));
    let fullCandidates = fullValues.filter(([, value]) => !short || comparison(value) !== comparison(short));
    if (!fullCandidates.length) fullCandidates = fullValues;
    const full = fullCandidates[0]?.[1] ?? '';
    if (full && fullCandidates.slice(1).some(([, value]) => comparison(value) !== comparison(full))) {
      this.warn('conflicting_journal_titles', `JF・T2・JOの雑誌名が一致しません。${fullCandidates[0][0]}を優先しました。`);
    }
    const mapped = full ? abbreviations.get(comparison(full)) ?? '' : '';
    if (mapped && short && comparison(mapped) !== comparison(short)) {
      this.warn('conflicting_journal_abbreviation', 'RIS内の雑誌略称と指定辞書の略称が一致しません。RIS内の略称を優先しました。');
    }
    short = short || mapped;
    if (!full && !short) return {};
    if (mode === 'full') {
      if (!full) this.warn('journal_full_title_missing', '雑誌の正式名称がないため、明記された略称を使用しました。');
      return {'container-title': full || short, 'container-title-short': full || short};
    }
    if (!short) this.warn('journal_abbreviation_missing', '雑誌略称（JA/J2または指定辞書）がないため、正式名称を使用しました。略称を推測していません。');
    if (mode === 'short' && short) return {'container-title': short, 'container-title-short': short};
    return {'container-title': full || short, ...(short ? {'container-title-short': short} : {})};
  }
  page(mode) {
    const start = this.first('SP'), end = this.first('EP'), article = this.first('C7');
    if (article && start && comparison(article) !== comparison(start)) {
      this.warn('page_article_number_conflict', 'SPと拡張フィールドC7の記事番号が異なります。SPを使用しました。');
    }
    if (article && (!start || comparison(article) === comparison(start))) {
      if (end && end !== article && end !== start) this.warn('article_number_end_page_conflict', 'C7の記事番号に対して異なるEPがあります。EPを終了ページとして連結せず、記事番号を保持しました。');
      return start || article;
    }
    if (!start) {
      if (end) this.warn('missing_start_page', 'EPがありますがSPがありません。終了ページを開始ページとして使用していません。');
      return article;
    }
    const match = start.match(PAGE_RANGE);
    if (match) {
      const [, first, last] = match;
      if (end && end !== last && !samePageEnd(first, last, end)) this.warn('page_range_conflict', 'SP内のページ範囲とEPが一致しません。SP内の範囲を優先しました。');
      return mode === 'first' ? first : `${first}-${last}`;
    }
    if (mode === 'first') return start.match(/^([A-Za-z]*\p{Decimal_Number}+)(?:\s*[,;–—-]|$)/u)?.[1] ?? start;
    if (end && end !== start) {
      if (/[-–—,;]/.test(start)) {
        this.warn('ambiguous_page_range', 'SPが複合的なページ表記です。二重の範囲を作らないため、EPを追加していません。');
        return start;
      }
      const startDigits = decimalASCII(start), endDigits = decimalASCII(end);
      if (startDigits !== null && endDigits !== null && Array.from(end).length >= Array.from(start).length && BigInt(endDigits) < BigInt(startDigits)) {
        this.warn('reversed_page_range', 'EPがSPより小さい値です。元データを確認してください。');
      }
      return `${start}-${end}`;
    }
    return start;
  }
  doiAndURL() {
    const doiValues = [], usableURLs = [], urlDOIs = [];
    for (const raw of this.values('DO')) {
      const value = normalizeDOI(raw);
      if (value) doiValues.push(value);
      else this.warn('invalid_doi', `DOの値「${raw}」はDOIとして解釈できないため、DOI欄には出力していません。`);
    }
    for (const raw of this.values('UR')) {
      // Parse without normalizing URL path segments or making a request.
      const parts = raw.match(/^(https?):\/\/([^/?#]+)(?:[/?#]|$)/i);
      const authority = parts?.[2] ?? '';
      if (authority.includes('[') !== authority.includes(']')) {
        this.warn('invalid_url', `URの値「${raw}」をURLとして解釈できません。`);
      } else if (parts && authority) {
        usableURLs.push(raw);
        if (DOI_URL.test(raw)) {
          const found = normalizeDOI(raw);
          if (found) urlDOIs.push(found);
        }
      } else this.warn('invalid_url', `URの値「${raw}」はHTTP(S)のURLではないため、URL欄には出力していません。`);
    }
    const allDOIs = doiValues.concat(urlDOIs);
    if (allDOIs.length && allDOIs.slice(1).some(doi => fold(doi) !== fold(allDOIs[0]))) {
      this.warn('conflicting_dois', 'DO/URに異なるDOIがあります。DOの最初の有効な値を優先しました。');
    }
    return {...(allDOIs.length ? {DOI: allDOIs[0]} : {}), ...(usableURLs.length ? {URL: usableURLs[0]} : {})};
  }
}

function samePageEnd(start, lhs, rhs) {
  const startChars = Array.from(start);
  const expanded = value => decimalASCII(start) !== null && decimalASCII(value) !== null && Array.from(value).length < startChars.length
    ? startChars.slice(0, startChars.length - Array.from(value).length).join('') + value : value;
  return expanded(lhs) === expanded(rhs);
}

function convertRecord(result, index, record, abbreviations, journalMode, pages) {
  const r = new RecordReader(result, index, record);
  if (!Object.entries(record).some(([tag, values]) => !['TY', 'ER', 'ID'].includes(tag) && values.some(value => clean(value)))) {
    r.warn('empty_record', '文献情報のない空のレコードを除外しました。', 'error');
    return null;
  }
  let risType = r.first('TY').toUpperCase();
  if (!risType) {
    risType = ['JF', 'JO', 'JA', 'J2', 'VL'].some(tag => r.values(tag).length) ? 'JOUR' : 'GEN';
    r.warn('missing_type', `TYがありません。${risType === 'JOUR' ? '雑誌に関連するフィールドからJOURとして' : '汎用文献GENとして'}処理しました。`);
  }
  if (!RIS_TYPES.has(risType)) {
    r.warn('unsupported_type', `RISの資料種別「${risType}」には未対応です。このレコードの引用生成を停止しました。`, 'error');
    return null;
  }
  const type = RIS_TYPES.get(risType), item = {id: `ris-${index}`, type};
  const title = type === 'book' ? r.first('TI', 'T1', 'BT') : r.first('TI', 'T1');
  if (title) item.title = title;
  const authors = r.people('AU', 'A1'), editors = r.people('ED', 'A2');
  if (authors.length) item.author = authors;
  if (editors.length) item.editor = editors;
  const issued = r.date('PY', 'Y1', 'DA'), accessed = r.date('Y2');
  if (issued) item.issued = issued;
  if (accessed) item.accessed = accessed;
  if (JOURNAL_TYPES.has(type)) Object.assign(item, r.journal(abbreviations, journalMode));
  else if (['chapter', 'paper-conference', 'webpage'].includes(type)) {
    const container = type === 'webpage' ? r.first('T2', 'JF', 'JO') : r.first('T2', 'BT', 'JF', 'JO');
    if (container) item['container-title'] = container;
  }
  for (const [key, tags] of Object.entries({volume: ['VL'], issue: ['IS'], publisher: ['PB'], 'publisher-place': ['CY'], edition: ['ET'], 'collection-title': ['T3'], language: ['LA'], abstract: ['AB', 'N2'], genre: ['M3']})) {
    const value = r.first(...tags);
    if (value) item[key] = value;
  }
  const serial = r.first('SN');
  if (serial) item[JOURNAL_TYPES.has(type) ? 'ISSN' : 'ISBN'] = serial;
  const page = r.page(pages);
  if (page) item.page = page;
  Object.assign(item, r.doiAndURL());
  if (type === 'patent') { const number = r.first('M1'); if (number) item.number = number; }
  if (r.values('KW').length) item.keyword = r.values('KW').join(', ');
  for (const [name, missing] of [['title', 'タイトル（TI/T1）'], ['author', '著者（AU/A1）'], ['issued', '出版年（PY/Y1/DA）']]) {
    if (!(name in item) && !(name === 'author' && editors.length && type === 'book')) r.warn(`missing_${name}`, `${missing}がありません。値を補完していません。`);
  }
  if (JOURNAL_TYPES.has(type) && !('container-title' in item)) r.warn('missing_journal', '雑誌名（JF/T2/JO/JA/J2）がありません。');
  if (type === 'article-journal' && !item.page && !item.DOI) r.warn('missing_locator', 'ページ範囲・記事番号・DOIがなく、文献の所在を特定する情報が不足しています。AN（アクセッション番号）はページとして扱っていません。');
  if (type === 'webpage' && !item.URL) r.warn('missing_url', 'ウェブ資料のURL（UR）がありません。');
  return item;
}

/**
 * Normalize RIS text. No mutation of supplied options or external state.
 * Error diagnostics may coexist with valid items: callers should reject the
 * whole bibliography when any error is present, rather than hide lost items.
 */
export function parseRIS(text, {journalMode = 'auto', pages = 'full', journalAbbreviations = {}} = {}) {
  if (typeof text !== 'string') throw new TypeError('RIS input must be decoded text (string).');
  if (!['auto', 'full', 'short'].includes(journalMode)) throw new RangeError("journalMode must be 'auto', 'full', or 'short'.");
  if (!['full', 'first'].includes(pages)) throw new RangeError("pages must be 'full' or 'first'.");
  if (journalAbbreviations !== null && (typeof journalAbbreviations !== 'object' || Array.isArray(journalAbbreviations))) throw new TypeError('journalAbbreviations must be an object.');
  const abbreviations = new Map();
  for (const [key, value] of Object.entries(journalAbbreviations ?? {})) {
    if (typeof value !== 'string' || !clean(key) || !clean(value)) throw new TypeError('Journal abbreviation keys and values must be nonempty strings.');
    abbreviations.set(comparison(key), clean(value));
  }
  const result = {items: [], diagnostics: [], records: []};
  let current = {}, fieldCount = 0, lastTag = null;
  const close = () => { if (fieldCount) result.records.push(current); current = {}; fieldCount = 0; lastTag = null; };
  const lines = text.replace(/^\uFEFF+/, '').split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], lineNumber = i + 1;
    if (!strip(line)) continue;
    const match = line.match(FIELD);
    if (match) {
      const [, originalTag, spacing, value] = match, tag = originalTag.toUpperCase();
      if (tag === 'TY' && fieldCount) {
        result.diagnostics.push(diagnostic('missing_end_record', '次のTYの前にERがありません。別レコードとして分離しました。', result.records.length + 1, lineNumber));
        close();
      }
      const recordNumber = result.records.length + 1;
      if (originalTag !== tag || spacing !== '  ') result.diagnostics.push(diagnostic('noncanonical_tag', `タグ「${originalTag}」の大文字・空白をRIS標準形式として解釈しました。`, recordNumber, lineNumber));
      if (tag === 'ER') {
        if (fieldCount) { (current.ER ??= []).push(value); close(); }
        else result.diagnostics.push(diagnostic('stray_end_record', '対応する文献のないERを無視しました。', null, lineNumber));
        continue;
      }
      if (!Object.hasOwn(current, tag)) { current[tag] = []; fieldCount++; }
      current[tag].push(value);
      lastTag = tag;
    } else if (fieldCount && lastTag) {
      if (/^[ \t]*(?:TY|ER)(?![\p{L}\p{N}_])/iu.test(line)) {
        result.diagnostics.push(diagnostic('malformed_boundary', 'TY/ERと思われる不正な行でレコードを分離しました。区切りを修正してください。', result.records.length + 1, lineNumber, 'error'));
        close();
        continue;
      }
      if (/^[ \t]*[A-Z0-9]{2}[ \t]*[-:]/.test(line)) {
        result.diagnostics.push(diagnostic('malformed_field', 'RISタグと思われる不正な行を無視しました。元データを確認してください。', result.records.length + 1, lineNumber));
        lastTag = null;
        continue;
      }
      if (!FIRST_SPACE.test(line)) result.diagnostics.push(diagnostic('unindented_continuation', 'タグも字下げもない行を直前のフィールドの継続として保持しました。', result.records.length + 1, lineNumber));
      current[lastTag][current[lastTag].length - 1] += '\n' + strip(line);
    } else result.diagnostics.push(diagnostic('unparsed_line', 'RISフィールドとして読めない行を無視しました。', null, lineNumber));
  }
  if (fieldCount) {
    result.diagnostics.push(diagnostic('missing_end_record', 'ファイル末尾にERがありません。最後のレコードを保持しました。', result.records.length + 1));
    close();
  }
  if (!result.records.length) result.diagnostics.push(diagnostic('no_records', 'RIS文献レコードが見つかりません。', null, null, 'error'));
  result.records.forEach((record, index) => {
    const item = convertRecord(result, index + 1, record, abbreviations, journalMode, pages);
    if (item !== null) result.items.push(item);
  });
  return result;
}
