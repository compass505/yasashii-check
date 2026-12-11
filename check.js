// やさしい日本語の点検: 判定の部分（DOM を使わない。ブラウザでも Node でも読める）
(function (root) {
  'use strict';

  var SOURCE_GUIDE = {
    title: '出入国在留管理庁・文化庁「在留支援のためのやさしい日本語ガイドライン」',
    url: 'https://www.moj.go.jp/isa/content/930006072.pdf'
  };
  var NOTE = '言い換えは例です。条件・数字・日付が消えていないか確かめてください。';
  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];

  // 全角数字を半角に（文字数は変わらないので位置はそのまま使える）
  function normalizeDigits(s) {
    return s.replace(/[０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
  }

  // ---- 文に区切る ----
  // 「。！？」で区切る。ただし、かっこの中（「マイナンバーカード（顔写真付きのカード。…）」）では区切らない（#237）。
  // かっこは種類を問わず深さを数える。閉じ忘れがあっても、改行か文章の終わりで深さを0に戻して区切る
  var OPEN_PAREN = '（(「『＜<〈【';
  var CLOSE_PAREN = '）)」』＞>〉】';
  var END_MARK = '。！？!?';
  function splitSentences(text) {
    var out = [];
    var start = 0, depth = 0, i = 0;
    function push(end) {
      var raw = text.slice(start, end);
      if (raw.trim() !== '') out.push({ text: raw, start: start });
    }
    while (i < text.length) {
      var c = text.charAt(i);
      if (c === '\n') { push(i); start = i + 1; depth = 0; i++; continue; }
      if (OPEN_PAREN.indexOf(c) >= 0) depth++;
      else if (CLOSE_PAREN.indexOf(c) >= 0) { if (depth > 0) depth--; }
      else if (depth === 0 && END_MARK.indexOf(c) >= 0) {
        while (i < text.length && END_MARK.indexOf(text.charAt(i)) >= 0) i++;
        push(i); start = i;
        continue;
      }
      i++;
    }
    push(text.length);
    return out;
  }

  // ---- 日付の計算 ----
  // 実在する日なら {y,m,d,dow}、無い日なら null
  function makeDate(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    var t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return { y: y, m: m, d: d, dow: t.getUTCDay() };
  }

  function ymdNum(y, m, d) { return y * 10000 + m * 100 + d; }

  var ERAS = {
    '令和': { base: 2018, from: 20190501, to: null },
    '平成': { base: 1988, from: 19890108, to: 20190430 }
  };

  // 和暦→西暦。m・d は省略可。
  // 戻り値: { ok:true, y, m, d, dow } / { ok:false, reason:'range'|'invalid' }
  function warekiToSeireki(era, ey, m, d) {
    var e = ERAS[era];
    if (!e || !(ey >= 1)) return { ok: false, reason: 'range' };
    var y = e.base + ey;
    var lo, hi;
    if (m == null) { lo = ymdNum(y, 1, 1); hi = ymdNum(y, 12, 31); }
    else if (d == null) {
      if (m < 1 || m > 12) return { ok: false, reason: 'invalid' };
      lo = ymdNum(y, m, 1); hi = ymdNum(y, m, 31);
    } else {
      var dt = makeDate(y, m, d);
      if (!dt) return { ok: false, reason: 'invalid' };
      lo = hi = ymdNum(y, m, d);
    }
    // 元号の期間と1日も重ならなければ範囲外
    if (hi < e.from || (e.to !== null && lo > e.to)) return { ok: false, reason: 'range' };
    // 日まであるなら、その日が期間内であること
    if (d != null && (lo < e.from || (e.to !== null && lo > e.to))) return { ok: false, reason: 'range' };
    var r = { ok: true, y: y, m: m == null ? null : m, d: d == null ? null : d, dow: null };
    if (d != null) r.dow = makeDate(y, m, d).dow;
    return r;
  }

  function fmtSeireki(y, m, d, dow) {
    var s = y + '年';
    if (m != null) s += m + '月';
    if (d != null) s += d + '日';
    if (dow != null) s += '（' + WEEK[dow] + '）';
    return s;
  }

  // 日付の直後にある曜日。（金）（金曜日）金曜日 など。括弧も「曜」も無い1字は取らない
  var WEEKDAY_AFTER = /^\s*(?:[（(]\s*([日月火水木金土])(?:曜日?)?\s*[）)]|([日月火水木金土])曜日?)/;

  // ---- 規則 ----
  // 「ご」「お」に続く語の幹。漢字（＋送りがな）のくり返し
  // 送りがなに助詞（を・が・は 等）や次の「お」「ご」は入れない（「お金をお支払い」を1語にしない）
  // ただし「過ごし」「召し上がり」のように、送りがなの中の「ご」「が」は、動詞の活用の字が続くときだけ入れる（#247）
  var KANA = '(?:(?![をがはのにでともへおご])[ぁ-ゖ]|ご(?=[さしすせそ])|が(?=[らりるれろっ]))';
  var STEM = '[一-龯々]+(?:' + KANA + '{1,2}[一-龯々]+)*' + KANA + '{0,2}';

  // ふつうの語に付く「ご」「お」を外す: ご は漢字2字以上（ご覧は例外）、お は送りがながあるか漢字2字以上
  function honorificStemOk(prefix, stem) {
    var kanji = (stem.match(/[一-龯々]/g) || []).length;
    var hasKana = /[ぁ-ゖ]/.test(stem);
    if (prefix === 'ご') return kanji >= 2 || /^覧/.test(stem);
    return kanji >= 2 || hasKana;
  }

  // 「お＋動詞の連用形」と、その「〜てください」の形（#192）。表に無い「お〜」は今までの例のまま
  var ONEGAI_RENYOU = [
    ['支払い', '支払って'], ['支払', '支払って'],
    ['申し込み', '申し込んで'], ['申込み', '申し込んで'], ['申込', '申し込んで'],
    ['手続き', '手続きして'],
    ['振り込み', '振り込んで'], ['振込み', '振り込んで'], ['振込', '振り込んで'],
    ['問い合わせ', '問い合わせて'], ['問合せ', '問い合わせて'],
    ['返事', '返事して']
  ];

  // お知らせで文の前によく付く、例から落とすもの（#212・#239）。一覧に無いものは落ちずに例に残る。印・番号は1つ、つなぎの言葉は読点まで。
  // 足すときはここだけを直す
  var SKIP_MARKS = '[・※＊*●○〇■◆★☆◎\\-－]|[①-⑩]|[0-9０-９]{1,2}[.．)）]|[（(][0-9０-９]{1,2}[)）]';
  var SKIP_WORDS = 'なお|尚|また|ただし|おって|さらに|つきましては|そのため|そこで';
  var ONEGAI_SKIP_HEAD = new RegExp('^[\\s　]*(?:(?:' + SKIP_MARKS + ')[\\s　]*)?(?:(?:' + SKIP_WORDS + ')[、，,][\\s　]*)?');

  // 「〇〇の」の〇〇が、払うもの・申し込むものでなく「だれ」「どんなとき」のこともある（#245・#251）
  // 「希望される方のお申し込みは」を「希望される方を申し込んで」、「小学生のお支払いは」を「小学生を支払って」にすると
  // 意味が変わるので、上から順に決める。obj（〇〇を）は、もの・ことだと分かる証拠があるときだけにする
  // who: 人・場合の語で終わる → 「〇〇は、…〜してください」
  //   人は一覧でなく語の終わりの形で見る（〜生・〜児・〜員・お子さん・ご家族・〜以上・〜歳 など）。一覧に1つずつ足しても次の言い方で同じことが起きるため（#251）
  // none: 用言の形（される・した・ご希望 など）を含み、何を指すか決められない → 〇〇を例に入れない
  // obj: 払うもの（〜費・〜料・〜金・〜代・〜税・〜分・〜額）、申し込む・手続きすること（参加・入会・予約 など）、
  //   問い合わせること（〜点・〜件・内容 など）で終わる → 「〇〇を〜してください」
  // none: どれの証拠も無い → 〇〇を例に入れない
  //   迷ったら入れない。意味の変わる例を見せるより、短い例のほうが害が小さい
  var ONEGAI_WHO = /(?:方|方々|人|者|皆様|皆さま|皆さん|世帯|家庭|児童|生徒|場合|とき|時|際|生|児|員|様|さま|さん|子|子ども|子供|こども|家族|親|以上|以下|未満|歳|才)$/;
  var ONEGAI_VERBISH = /(?:され|する|した|れる|れた|ご希望|ない|たい)/;
  var ONEGAI_OBJ = /(?:費|費用|料|金|代|税|分|額|参加|入会|入学|入園|入所|利用|購入|予約|受講|受験|受検|登録|出場|出店|出展|見学|転入|転出|変更|解約|更新|点|件|内容|詳細|事項|こと)$/;

  // 表の語＋は の前の部分を、例に残す形にする（#239）。頭の印・つなぎの言葉は落とす
  // obj: 「給食費の」→ 給食費（を）／adv: 「4月から、」「ご家庭での」→ 4月から・ご家庭で／none: 何も残さない／who: 「希望される方の」→ 希望される方（は）（#245）
  function onegaiPre(raw) {
    var text = raw, prev;
    do { prev = text; text = text.replace(ONEGAI_SKIP_HEAD, ''); } while (text !== prev && text);
    text = text.replace(/[\s　、，,]+$/, '');
    if (!text) return { kind: 'none', text: '', word: '' };
    var adv = text.match(/^(.*(?:で|から|へ|と))の$/);
    if (adv) return { kind: 'adv', text: text, word: adv[1] };
    if (/の$/.test(text)) {
      var word = text.slice(0, -1);
      if (ONEGAI_WHO.test(word)) return { kind: 'who', text: text, word: word };
      if (ONEGAI_VERBISH.test(word)) return { kind: 'none', text: text, word: '' };
      if (ONEGAI_OBJ.test(word)) return { kind: 'obj', text: text, word: word };
      return { kind: 'none', text: text, word: '' };
    }
    return { kind: 'adv', text: text, word: text };
  }

  // 「いたします」「申し上げます」の直し方の例を、当たった所の前の言葉に合わせて作る（#184）
  // 「検温をお願いいたします」なら「検温してください」。前の「ご」「お」は落とす
  function onegaiExample(m, s, fallbackWord) {
    var head = '「〜します」にする。お願いの文なら、何をしてほしいかを書く';
    var before = s.slice(0, m.index);
    if (/よろしくお願い$/.test(before)) {
      return '「〜します」にする（例: よろしくお願い' + m[0] + ' → よろしくお願いします）。';
    }
    // 「お支払いをお願いいたします」なら「支払ってください」（#192）。送りがなのある「お〜」は決まった表で見る。「お支払をお願い」も「支払してください」にしないよう、漢語より先に見る
    // 「お」の無い「振込をお願い」「支払いをお願い」も同じ表で見る（#205）。つなぎは「を」「のほど」「無し」（#204）
    for (var i = 0; i < ONEGAI_RENYOU.length; i++) {
      var r = ONEGAI_RENYOU[i];
      var rm = before.match(new RegExp('(お?)' + r[0] + '(を|のほど|)お願い$'));
      if (rm) {
        return head + '（例: ' + rm[0] + m[0] + ' → ' + r[1] + 'ください）。';
      }
    }
    // 漢語は「〜を」「〜のほど」。「を」の無い形は「ご協力お願い」のように「ご」「お」が付くときだけ（「本日お願い」を拾わない）
    var w = before.match(/([ごお]?)([一-龯々]{2,})(を|のほど)お願い$/) || before.match(/([ごお])([一-龯々]{2,})()お願い$/);
    if (w) {
      return head + '（例: ' + w[0] + m[0] + ' → ' + w[2] + 'してください）。';
    }
    // 「お支払いは、4月20日までにお願いいたします」のように、表の語＋は／については（#204）
    // 文の頭に限らず、「お願い」より前で一番後ろのものを探す（#239）。「給食費のお支払いは」「つきましては、お申し込みは」も同じに扱う
    var best = null;
    for (var j = 0; j < ONEGAI_RENYOU.length; j++) {
      var h = before.match(new RegExp('^(.*)(お?' + ONEGAI_RENYOU[j][0] + '(?:については|は))[、，,]?[\\s　]*(.*)お願い$'));
      if (!h) continue;
      // 前の (.*) が「お」まで取るので、語の側へ戻す
      if (/お$/.test(h[1]) && h[2].charAt(0) !== 'お') { h[1] = h[1].slice(0, -1); h[2] = 'お' + h[2]; }
      if (!best || h[1].length > best.h[1].length) best = { h: h, verb: ONEGAI_RENYOU[j][1] };
    }
    if (best) {
      var h2 = best.h;
      var mid = h2[3].length <= 15 ? h2[3] : '〜';
      var pre = onegaiPre(h2[1]);
      var preShown = pre.text.length <= 15 ? pre.text : '〜';
      if (pre.text && !/の$/.test(pre.text)) preShown += '、';
      var shown = preShown + h2[2] + '、' + mid + 'お願い' + m[0];
      var to;
      if (pre.kind === 'obj') {
        // 「給食費の」は「給食費を」にして動詞の前に置く
        to = (mid ? mid + '、' : '') + (pre.word.length <= 15 ? pre.word : '〜') + 'を' + best.verb;
      } else if (pre.kind === 'who') {
        // 「希望される方の」は「希望される方は、」として前に置く（#245）
        to = (pre.word.length <= 15 ? pre.word : '〜') + 'は、' + mid + best.verb;
      } else if (pre.kind === 'adv') {
        // 「4月から、」「ご家庭での」は「4月から、」「ご家庭で、」として前に置く
        to = (pre.word.length <= 15 ? pre.word : '〜') + '、' + mid + best.verb;
      } else {
        to = mid + best.verb;
      }
      return head + '（例: ' + shown + ' → ' + to + 'ください）。';
    }
    // 「皆様にお願いいたします」「お早めにお願いいたします」のように、何をしてほしいかが前に無いお願い（#192）
    if (/お願い$/.test(before) && !/をお願い$/.test(before)) {
      return head + '（例: 〇〇してください）。';
    }
    return head + '（例: ' + fallbackWord + m[0] + ' → ' + fallbackWord + 'します）。';
  }

  // 表に無い「お＋漢字＋送りがな」は、連用形の最後の字から て形を作る（#225）
  // い段で終わる語は五段として扱う（お知らせに出る「お〜ください」は、ほぼ五段）。
  // 一段だと分かっている語と、行き→行って だけは別に持つ。最後の字がどれでもなければ作らない（固定の例に戻す）
  var RENYOU_TE_ICHIDAN = ['降り', '下り', '借り', '起き', '浴び'];
  var RENYOU_TE_END = [
    [/[りちい]$/, 'って'], [/[びみに]$/, 'んで'], [/き$/, 'いて'], [/ぎ$/, 'いで'], [/し$/, 'して']
  ];
  function renyouTe(stem) {
    if (!/^[一-龯々].*[ぁ-ゖ]$/.test(stem)) return null;
    if (/行き$/.test(stem)) return stem.slice(0, -1) + 'って';
    for (var i = 0; i < RENYOU_TE_ICHIDAN.length; i++) {
      if (new RegExp(RENYOU_TE_ICHIDAN[i] + '$').test(stem)) return stem + 'て';
    }
    if (/[えけげせぜてでねべぺめれ]$/.test(stem)) return stem + 'て';
    for (var j = 0; j < RENYOU_TE_END.length; j++) {
      if (RENYOU_TE_END[j][0].test(stem)) return stem.slice(0, -1) + RENYOU_TE_END[j][1];
    }
    return null;
  }

  // 五段の連用形（い段）の最後の字を、ほかの段へ移す
  var GODAN_ROW = { 'い': 'わえう', 'き': 'かけく', 'ぎ': 'がげぐ', 'し': 'させす', 'ち': 'たてつ', 'に': 'なねぬ', 'び': 'ばべぶ', 'み': 'まめむ', 'り': 'られる' };

  // 動詞の形をそろえて持つ。dict: 言い切り, ren: ます形の幹, pot: できる形の幹, te: て形, nai: ない形の幹, hyp: 「〜ば」の幹
  function ichidanForms(ren) {
    return { dict: ren + 'る', ren: ren, pot: ren + 'られ', te: ren + 'て', nai: ren, hyp: ren + 'れ' };
  }
  function godanForms(ren) {
    var row = GODAN_ROW[ren.slice(-1)], body = ren.slice(0, -1), te = renyouTe(ren);
    if (!row) return { dict: null, ren: ren, pot: null, te: te, nai: null, hyp: null };
    return { dict: body + row[2], ren: ren, pot: body + row[1], te: te, nai: body + row[0], hyp: body + row[1] };
  }
  function suruForms(w) {
    return { dict: w + 'する', ren: w + 'し', pot: w + 'でき', te: w + 'して', nai: w + 'し', hyp: w + 'すれ' };
  }
  var V = {
    '使う': godanForms('使い'), '見る': ichidanForms('見'), '買う': godanForms('買い'), '言う': godanForms('言い'),
    '来る': { dict: '来る', ren: '来', pot: '来られ', te: '来て', nai: '来', hyp: '来れ' },
    '持ってくる': { dict: '持ってくる', ren: '持ってき', pot: '持ってこられ', te: '持ってきて', nai: '持ってこ', hyp: '持ってくれ' },
    '連れてくる': { dict: '連れてくる', ren: '連れてき', pot: '連れてこられ', te: '連れてきて', nai: '連れてこ', hyp: '連れてくれ' },
    '食べる': ichidanForms('食べ'), '書く': godanForms('書き'), '読む': godanForms('読み'), '出す': godanForms('出し'),
    '聞く': godanForms('聞き'), '待つ': godanForms('待ち'), '入る': godanForms('入り'), '受け取る': godanForms('受け取り'),
    '申し込む': godanForms('申し込み'), '知らせる': ichidanForms('知らせ'), '気をつける': ichidanForms('気をつけ'),
    '届ける': ichidanForms('届け'), '着る': ichidanForms('着'), '乗る': godanForms('乗り'),
    'ひく': godanForms('ひき'), '求める': ichidanForms('求め'),
    // 「ご遠慮ください」「お控えください」は「〜しないでください」。「〜になる」の側では使わない
    'しない': { te: 'しないで', kudasaiOnly: true }
  };

  // 「お＋語」「ご＋語」の言い換えの表。「お〜ください」と「お〜になる」の両方が引く（#217, #226, #274）
  // 値は V の動詞。[動詞, 'kudasai'] は「お〜ください」の側だけで使う（ご参加になれます は「参加できます」のままにする）
  // 尊敬語の動詞（召し上がり）や、「お〜になる」の形で別の意味になる語（お見えになる＝来る）は、ここに入れる
  var O_WORDS = {
    '持参': '持ってくる', '連絡': suruForms('連絡'), '記入': '書く', '記載': '書く', '提出': '出す',
    '確認': '見る', '覧': '見る', '一読': '読む',
    '参加': ['来る', 'kudasai'], '出席': ['来る', 'kudasai'], '来場': '来る', '来校': '来る', '来庁': '来る',
    '注意': '気をつける', '利用': '使う', '使用': '使う', '遠慮': 'しない',
    '申し込み': '申し込む', '申込み': '申し込む', '申込': '申し込む',
    '問い合わせ': '聞く', '問合せ': '聞く',
    '待ち': '待つ', '越し': '来る', '持ち': ['持ってくる', 'kudasai'], '知らせ': '知らせる',
    '入り': '入る', '使い': '使う', '受け取り': '受け取る', '申し出': '言う',
    '控え': 'しない', '召し上がり': '食べる', '立ち寄り': '来る',
    '書き': '書く', '読み': '読む',
    '買い求め': '買う',
    '見え': '来る', 'いで': '来る', '届け出': '届ける',
    '連れ': '連れてくる',
    // 意味が1つに決まらない語は { by: [[前の「〇〇を」の〇〇に合う形, 動詞], ...], hint: [候補の動詞] }（#283）
    // 同じ文で語のすぐ前の「〇〇を」で意味を決める。決まらなければ、候補を並べるだけの決めつけない文にする
    '召し': {
      by: [[/服|制服|着物|はかま|袴|スーツ|上着|コート|和服|浴衣|ゆかた|セーター|ジャケット|帽子|体操着|運動着/, '着る'],
        [/風邪|かぜ/, 'ひく'], [/車|タクシー|電車|バス|列車|新幹線|船|飛行機/, '乗る']],
      hint: ['着る', '乗る']
    },
    '求め': {
      by: [[/チケット|券|品|商品|弁当|本|グッズ|切符|パンフレット|冊子/, '買う'],
        [/意見|声|考え|協力|理解|説明|回答|返事|助言|相談/, '求める']],
      hint: ['買う', '求める']
    }
  };
  // 語の前の「〇〇を」の〇〇（同じ文・同じ句の中だけ）。無ければ null（#283）
  function objectBefore(s, at) {
    if (typeof s !== 'string' || typeof at !== 'number') return null;
    var m = s.slice(0, at).match(/([^、。！？!?\sはがにでともへや「」]+)を(?:どうぞ|ぜひ)?$/);
    return m ? m[1] : null;
  }
  // 表の語の動詞の形。side は 'kudasai' か 'ninaru'。表に無い・その側で使わない語は null
  // 意味が1つに決まらない語は、s（文）と at（語の位置）から前の「〇〇を」で決める。決まらなければ { ambiguous: 候補の動詞 }（#283）
  function oWord(stem, side, s, at) {
    if (!Object.prototype.hasOwnProperty.call(O_WORDS, stem)) return null;
    var e = O_WORDS[stem], only = null;
    if (e.by) {
      var obj = objectBefore(s, at), hit = null;
      if (obj) e.by.some(function (b) { if (b[0].test(obj)) { hit = b[1]; return true; } return false; });
      if (!hit) return { ambiguous: e.hint };
      e = hit;
    }
    if (Array.isArray(e)) { only = e[1]; e = e[0]; }
    var v = typeof e === 'string' ? V[e] : e;
    if (only && only !== side) return null;
    if (v.kudasaiOnly && side !== 'kudasai') return null;
    return v;
  }

  // 「ご〜ください」「お〜ください」の直し方の例を、当たった語から作る（#217）
  // 決まった言い換えに、元の語に近い形を添える（例が一つの言い方だけに見えないように）
  var KUDASAI_ALSO = { '確認': '確かめてください', '参加': '参加してください', '問い合わせ': '問い合わせてください', '問合せ': '問い合わせてください' };
  var KUDASAI_FIXED = '「〜てください」にする（例: ご確認ください → 見てください／お申し込みください → 申し込んでください）。';

  function kudasaiExample(m, s) {
    var stem = m[2];
    var w = oWord(stem, 'kudasai', s, m.index);
    if (w && w.ambiguous) {
      return '「' + m[1] + stem + '」は、何をしてほしいかをふつうの言葉で書く（例: ' +
        w.ambiguous.map(function (x) { return V[x].te + 'ください'; }).join('・') + '）。';
    }
    var to = w ? w.te : null;
    if (!to) {
      for (var i = 0; i < ONEGAI_RENYOU.length; i++) {
        if (ONEGAI_RENYOU[i][0] === stem) { to = ONEGAI_RENYOU[i][1]; break; }
      }
    }
    // 表に無い漢語だけの語（ご協力・お電話）は「〜してください」
    if (!to && /^[一-龯々]{2,}$/.test(stem)) to = stem + 'して';
    if (!to && m[1] === 'お') to = renyouTe(stem);
    if (!to) return KUDASAI_FIXED;
    var also = KUDASAI_ALSO[stem] ? '／' + KUDASAI_ALSO[stem] : '';
    return '「〜てください」にする（例: ' + m[0] + ' → ' + to + 'ください' + also + '）。';
  }

  // 「ご〜になる」「お〜になる」の直し方の例（#226, #264, #274）。表の語は O_WORDS から引く
  // 「ご迷惑になる」「お休みになります（休みです）」のように、「〜になる」がふつうの「なる」の語は当てない
  var NINARU_NOT = ['迷惑', '負担', '参考', '心配', '面倒', '世話', '無理', '不便', '厄介', '苦労', '休み', '楽しみ', '知らせ'];
  var NINARU_FIXED = '「〜ます」「〜できます」にする（例: ご利用になれます → 使えます／ご覧になります → 見ます）。';
  // 「なる」の後ろの語尾。活用の字（ら・り・る・れ・っ）ごとに、続く語尾まで取る（#264）
  var NINARU_MASU = 'ま(?:した(?:ら|か)?|せん(?:でした)?か?|すか?)';
  var NINARU_TAIL = 'ら(?:なかった|ない)|り(?:' + NINARU_MASU + '|たい)|る|れ(?:' + NINARU_MASU + '|る|ない|なかった|ば)?|っ(?:てください|て|たら|た)';
  // 「お」と「になる」を取っても、まだ尊敬語が残る例は出さない（お召しになる → 召します など。#274）
  var HONORIFIC_LEFT = /召|いらっしゃ|おっしゃ|ご覧|なさ|お見え|おいで/;

  // 「お」の後ろの連用形から、動詞の形をそろえる。決まらない形は null（#264）
  // useTable が false なら表を引かず、「お」と「になる」を取っただけの形を作る（#277）
  function ninaruVerb(prefix, stem, useTable, s, at) {
    var w = useTable === false ? null : oWord(stem, 'ninaru', s, at);
    if (w) return w;
    if (/^[一-龯々]{2,}$/.test(stem)) return suruForms(stem);
    if (prefix !== 'お' || !/^[一-龯々].*[ぁ-ゖ]$/.test(stem)) return null;
    // え段で終わる語は一段と決まる。い段で一段の語（借り・降り）は、五段とも読めるので決めつけない
    if (/[えけげせぜてでねべぺめれ]$/.test(stem)) return ichidanForms(stem);
    if (RENYOU_TE_ICHIDAN.some(function (x) { return new RegExp(x + '$').test(stem); })) {
      var g = ichidanForms(stem);
      g.guess = true;
      return g;
    }
    return godanForms(stem);
  }

  // 動詞の形 v に、「なる」の後ろの語尾 tail を付けた形。作れなければ null
  function ninaruForm(v, tail) {
    if (!v) return null;
    var c = tail.charAt(0), rest = tail.slice(1);
    if (c === 'り' && v.ren) return v.ren + rest;
    if (c === 'る' && v.dict) return v.dict;
    // 「〜になれば」は できる形でなく 仮定（〜すれば）。見れば・参加すれば・考えれば・読めば
    if (tail === 'れば') return v.hyp ? v.hyp + 'ば' : null;
    if (c === 'れ' && v.pot) return v.pot + rest;
    if (c === 'ら' && v.nai) return v.nai + rest;
    if (c === 'っ' && v.te) {
      // て・てください はて形のまま、た・たら はて形の最後を た／だ にする
      if (/^て/.test(rest)) return v.te + rest.slice(1);
      return v.te.slice(0, -1) + (/で$/.test(v.te) ? 'だ' : 'た') + rest.slice(1);
    }
    return null;
  }

  function ninaruOk(m) {
    var prefix = m[1], stem = m[2];
    if (NINARU_NOT.indexOf(stem) >= 0) return false;
    // 表の語（申し出・届け出・いで）は、送りがなで終わらなくても当てる（#274）
    if (oWord(stem, 'ninaru')) return true;
    // お は動詞の連用形（送りがなで終わる）だけ。「お正月になる」「お手本になる」は当てない
    if (prefix === 'お') return /^[一-龯々].*[ぁ-ゖ]$/.test(stem);
    return honorificStemOk(prefix, stem);
  }

  function ninaruExample(m, s) {
    var stem = m[2], tail = m[3];
    var amb = oWord(stem, 'ninaru', s, m.index);
    // 意味が1つに決まらない語（お召し・お求め）は、候補を並べるだけにする（#283）
    if (amb && amb.ambiguous) {
      var forms = amb.ambiguous.map(function (x) { return ninaruForm(V[x], tail); }).filter(Boolean);
      if (!forms.length) forms = amb.ambiguous.map(function (x) { return V[x].ren + 'ます'; });
      return '「' + m[1] + stem + 'になる」は、何をするかをふつうの言葉で書く（例: ' + forms.join('・') + '）。';
    }
    var v = ninaruVerb(m[1], stem, true, s, m.index);
    if (!v) return NINARU_FIXED;
    var to = ninaruForm(v, tail);
    // 表で別の言葉に言い換える語（お見え → 来ます）は、「取って」と書かない（#277）
    // 「お」と「になる」を取っただけの形が表の言い換えと違えば、取ると意味が変わるか尊敬語が残る
    // 漢字2字以上の語（ご利用・ご来場）は、取っても「利用できます」と意味が同じなので、今どおり「取って」
    if (oWord(stem, 'ninaru', s, m.index) && !/^[一-龯々]{2,}$/.test(stem)) {
      var taken = ninaruForm(ninaruVerb(m[1], stem, false), tail);
      if (taken !== to) {
        if (!to) { to = v.ren + 'ます'; return '「' + m[1] + stem + 'になる」は、別の言葉に言い換える（例: ' + m[1] + stem + 'になります → ' + to + '）。'; }
        return '「' + m[1] + stem + 'になる」は、別の言葉に言い換える（例: ' + m[0] + ' → ' + to + '）。';
      }
    }
    // 取っただけでは尊敬語が残る語は、例を出さない（安全側。#274）
    if (to && HONORIFIC_LEFT.test(to)) return '「' + m[1] + '」と「になる」を取って、ふつうの言い方にする。';
    // 一段か五段か決まらない語（お借り・お降り）は、語を使った決めつけない文にする
    if (to && v.guess) {
      return '「お」と「になる」を取って、「' + stem + '」を使った形にする（例の一つ: ' + m[0] + ' → ' + to + '）。';
    }
    if (!to) return '「' + m[1] + '」と「になる」を取って、「' + stem + '」を使った形にする。';
    return '「' + m[1] + '」と「になる」を取って、ふつうの形にする（例: ' + m[0] + ' → ' + to + '）。';
  }

  // 「お〜のうえ」「お〜の方」「お〜の際」など、「お＋動詞の連用形＋の＋うえ・方・際・とき・ところ」（#288）
  // 語を並べず形で受ける。動詞の形は「お〜になる」と同じ作り（O_WORDS → 連用形から戻す）で決める
  // お は、表の語か、送りがなで終わる語（動詞の連用形）だけ（お茶の方・お弁当のうえ は当てない）
  // ご は、漢字2字以上なら当てるのを既定にする（#295。判断の向きは #249: 見逃しの害の方が大きい）
  //   「ご＋漢語＋の＋うえ・方・かた・際・とき・時」は、ほぼ「〜して」「〜する人」「〜するとき」と言い換えられる（ご了承のうえ・ご希望の方・ご予約の際）
  //   当てないのは、人・間柄・状態を指す漢語だけ（GO_NO_NOT。ご家族の方・ご高齢の方・ご担当の方）と、末尾で場所・人と分かる語（GO_NO_NOT_END）
  //   例の作りは語の種類で分ける（#309）: 状態の語は「〜の人」（goNoState。ご不要の際 → 不要のとき）、
  //   決まった言い換えの語はその言い換え（GO_NO_FIXED。ご存知の方 → 知っている人）、どれでもない語は「〜する」を例の一つとして出す
  //   「ご〜のところ」は、表の語だけ（ご多忙のところ は状態で、「〜する」にできない）
  // 「お〜の」の形でも、ふつうの名詞として使う語は当てない（お知らせの方法・お祝いの際）
  // 年寄り・手洗い・祭り・知り合い・釣り は、送りがなで終わっても名詞として定着した語（お年寄りの方・お手洗いの方）
  // 昼休み・参り（お参り＝寺や神社に行くこと）・返し（お返し＝お礼の品）も名詞として使う（お昼休みのとき・お参りの方）
  var NO_NOT = ['知らせ', '祝い', '願い', '楽しみ', '見舞い', '礼', '手伝い', '年寄り', '手洗い', '祭り', '知り合い', '釣り',
    '昼休み', '参り', '返し'];
  // 「ご〜の方」などで当てない漢語: 人・間柄・状態を指す名詞（「〜する人」にできず、直す例が作れない）
  var GO_NO_NOT = ['家族', '高齢', '年配', '近所', '両親', '兄弟', '親族', '遺族', '本人', '友人', '夫婦', '親戚', '担当',
    '自身', '夫妻', '一家', '親子', '子息', '令嬢', '主人',
    // 場所・人を指す名詞（ご家庭の方で・ご自宅の方に の「方（ほう）」は向き。ご来賓の方 は人。#307 の指摘）
    '家庭', '自宅', '実家', '住所', '来賓', '父兄', '婦人', '親類', '知人', '同僚', '病人', '令息', '先祖', '親御'];
  // 語の終わりで場所・人と分かる名詞も当てない（ご勤務先の方・ご参加者の方・ご友人宅の方・ご当家の方・ご役員の方）
  var GO_NO_NOT_END = /(?:先|者|宅|家|人|員)$/;
  // ただし、末尾が 宅・家 でも、先頭の字が動作（帰・在・来・入・出・退）の2字の語は、家に「帰る・いる・来る」ことで、場所ではない
  //   ご帰宅の際・ご在宅の方・ご来宅の際 は当てる（#308）。末尾が 先・者・人・員 の同じ形（出先）は場所・人なので、今どおり当てない
  var GO_NO_ACT_END = /^[帰在来入出退][宅家]$/;
  // 「する」が付かない漢語（状態・様子）は、「〜の人」「〜のとき」にする（ご不在の際 → 不在のとき。ご病気の方 → 病気の人）
  // 語を1つずつ並べるより先に、形で決める（#309）: 不・無・未・非 で始まる語（不要・無理・未定）、中 で終わる語（妊娠中）、在 で始まる語（在宅・在住）
  // 形で決まらない状態の語だけ、下に並べる
  var GO_NO_NOSURU = ['病気', '出身', '留守', '遠方', '入用', '多忙', '無事', '健在', '高熱', '空腹'];
  function goNoState(stem) {
    return /^[不無未非在]/.test(stem) || /中$/.test(stem) || GO_NO_NOSURU.indexOf(stem) >= 0;
  }
  // 決まった言い換えがある語（ご存知の方 → 知っている人。かな書きの ご存じ も同じ）
  var GO_NO_FIXED = { '存知': { dict: '知っている', te: '知っていて' }, '存じ': { dict: '知っている', te: '知っていて' } };
  // 「お〜の」の形でだけ、ふつうの動詞に置き換える語（お住まいの方 → 住んでいる人。「住まう」はやさしくない）
  var NO_VERB = { '住まい': godanForms('住み') };
  // 「お〜ください」の表（ONEGAI_RENYOU）で「〜して」になる語は、「〜する」の形にする（お手続きの際 → 手続きするとき）
  ONEGAI_RENYOU.forEach(function (r) {
    if (/して$/.test(r[1]) && !NO_VERB[r[0]]) NO_VERB[r[0]] = suruForms(r[1].slice(0, -2));
  });
  // 「の方」で「〜ている人」にする動詞（その状態にある人を指す。持っている人・住んでいる人・待っている人）
  var NO_TEIRU = ['持つ', '住む', '待つ', '勤める', '困る'];
  function onoHito(v) {
    if (!v.dict) return null;
    if (NO_TEIRU.indexOf(v.dict) >= 0 && v.te) return v.te + 'いる人';
    return v.dict + '人';
  }
  // 後ろの語ごとの、直し方の言い方と例の作り
  var NO_TAIL = {
    'うえ': { say: '「〜て」', form: function (v) { return v.te; } },
    '上': { say: '「〜て」', form: function (v) { return v.te; } },
    '方': { say: '「〜人」', form: onoHito },
    'かた': { say: '「〜人」', form: onoHito },
    '際': { say: '「〜とき」', form: function (v) { return v.dict && v.dict + 'とき'; } },
    'とき': { say: '「〜とき」', form: function (v) { return v.dict && v.dict + 'とき'; } },
    '時': { say: '「〜とき」', form: function (v) { return v.dict && v.dict + 'とき'; } },
    'ところ': { say: '「〜ているところ」', form: function (v) { return v.te && v.te + 'いるところ'; } }
  };
  function onoOk(m) {
    var prefix = m[1], stem = m[2], tail = m[3];
    if (NO_NOT.indexOf(stem) >= 0) return false;
    if (Object.prototype.hasOwnProperty.call(O_WORDS, stem)) return true;
    if (prefix === 'ご') {
      if (tail === 'ところ') return false;
      if (GO_NO_FIXED[stem]) return true;
      return GO_NO_NOT.indexOf(stem) < 0 && (GO_NO_ACT_END.test(stem) || !GO_NO_NOT_END.test(stem)) && /^[一-龯々]{2,}$/.test(stem);
    }
    return /^[一-龯々].*[ぁ-ゖ]$/.test(stem) && !!renyouTe(stem);
  }
  // 「ご〜の方」などで、表に無い漢語をそのまま「〜する」にした例（ご欠席の方 → 欠席する人）か
  function onoKeepsKango(f) {
    if (f.rule !== 'o-no') return false;
    var m = /^ご([一-龯々]{2,})の/.exec(f.match);
    return !!m && !Object.prototype.hasOwnProperty.call(O_WORDS, m[1]);
  }
  function onoExample(m, s) {
    var stem = m[2], tail = NO_TAIL[m[3]], word = m[1] + stem + 'の' + m[3];
    var amb = oWord(stem, 'ninaru', s, m.index);
    // 意味が1つに決まらない語（お召し・お求め）は、候補を並べるだけにする（#283）
    if (amb && amb.ambiguous) {
      var forms = amb.ambiguous.map(function (x) { return tail.form(V[x]); }).filter(Boolean);
      return '「' + word + '」は、何をするかをふつうの言葉で書く（例: ' + forms.join('・') + '）。';
    }
    var v = NO_VERB[stem] || (m[1] === 'ご' && (GO_NO_FIXED[stem] || (goNoState(stem) && { dict: stem + 'の' }))) ||
      ninaruVerb(m[1], stem, true, s, m.index);
    var to = v && tail.form(v);
    if (!to || HONORIFIC_LEFT.test(to)) return '「' + m[1] + '」を取って、' + tail.say + 'の形にする。';
    // 形でも表でも決まらない漢語は、「漢語＋する」を例の一つとして出す（言い切らない。#309: 状態の語だと「〜する」にならない）
    var unsure = m[1] === 'ご' && /^[一-龯々]{2,}$/.test(stem) && !GO_NO_FIXED[stem] && !goNoState(stem) &&
      !Object.prototype.hasOwnProperty.call(O_WORDS, stem);
    if (v.guess || unsure) return tail.say + 'の形にする（例の一つ: ' + word + ' → ' + to + '）。';
    return tail.say + 'の形にする（例: ' + word + ' → ' + to + '）。';
  }

  var KEIGO_RULES = [
    {
      id: 'itashimasu',
      item: '謙譲語（〜いたします）',
      re: /(?:いた|致)し(?:ます|ました|まして|ません)/g,
      reason: '「いたします」は謙譲語です。ガイドラインでは尊敬語・謙譲語を使わず、「〜します」で書くよう勧めています。',
      example: function (m, s) { return onegaiExample(m, s, 'お知らせ'); },
      source: '尊敬語・謙譲語を使わない／文末は「です」「ます」'
    },
    {
      id: 'go-kudasai',
      item: '尊敬語（ご〜ください／お〜ください）',
      re: new RegExp('([ごお])(' + STEM + ')(?<![てでをがはにの])ください', 'g'),
      filter: function (m) { return honorificStemOk(m[1], m[2]); },
      reason: '「ご〜ください」「お〜ください」は尊敬語の形です。ガイドラインでは尊敬語・謙譲語を使わないよう勧めています。',
      example: function (m, s) { return kudasaiExample(m, s); },
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'go-itadaku',
      item: '謙譲語（ご〜いただく／お〜いただく）',
      re: new RegExp('([ごお])(' + STEM + ')(?<![てでがはにの])を?(?:いただ|頂)', 'g'),
      filter: function (m) { return honorificStemOk(m[1], m[2]); },
      reason: '「ご〜いただく」「お〜いただく」は謙譲語の形です。誰が何をするのかが分かりにくくなります。',
      example: '「〜てください」「〜します」にする（例: お申し込みいただく → 申し込んでください）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'go-ninaru',
      item: '尊敬語（ご〜になる／お〜になる）',
      // 「おいでになる」の いで は、漢字で始まらないので別に取る（#274）
      re: new RegExp('([ごお])((?:' + STEM + ')(?<![てでをがはにの])|いで)にな(' + NINARU_TAIL + ')', 'g'),
      filter: ninaruOk,
      reason: '「ご〜になる」「お〜になる」は尊敬語の形です。ガイドラインでは尊敬語・謙譲語を使わないよう勧めています。',
      example: function (m, s) { return ninaruExample(m, s); },
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'o-no',
      item: '尊敬語（お〜のうえ／お〜の方／お〜の際）',
      re: new RegExp('([ごお])((?:' + STEM + ')(?<![てでをがはにの])|いで)の(うえ|上(?![一-龯々])|方(?![一-龯々])|かた(?!ち)|際|とき|時(?![一-龯々])|ところ)', 'g'),
      filter: onoOk,
      reason: '「お〜のうえ」「お〜の方」「お〜の際」は尊敬語の形です。ガイドラインでは尊敬語・謙譲語を使わないよう勧めています。',
      example: function (m, s) { return onoExample(m, s); },
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'saseteitadaku',
      item: '謙譲語（〜させていただく）',
      re: /させて(?:いただ|頂)/g,
      reason: '「〜させていただく」は謙譲語の形です。',
      example: '「〜します」にする（例: 休ませていただきます → 休みます）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'natteorimasu',
      item: '硬い文末（〜となっております／〜となります）',
      re: /となって(?:おり|い)(?:ます|まして)|となっており[、，,]|となります/g,
      reason: '「〜となっております」「〜となります」は丁寧すぎる、まわりくどい形です。',
      example: '「〜です」にする（例: 収集日は月曜日となっております → 収集日は月曜日です）。',
      source: '文末は「です」「ます」'
    },
    {
      id: 'dearu',
      item: '硬い文末（〜である）',
      re: /である(?=[。！？!?」』）)\s]*$)/g,
      reason: '文末の「〜である」は書き言葉の硬い形です。',
      example: '「〜です」にする（例: 必要である → 必要です）。',
      source: '文末は「です」「ます」'
    },
    // ---- 締めの敬語（お便り・お知らせの最後の1文によく出る形）----
    // 上の形と同じ範囲に重なるときは、上の形だけを出す（findKeigo の重なりの確かめ）
    {
      id: 'mooshiageru',
      item: '謙譲語（〜申し上げます）',
      re: /申し上げ(?:ます|ました|まして|ません|る)?/g,
      reason: '「申し上げます」は謙譲語です。「いたします」よりさらに硬く、ガイドラインでは尊敬語・謙譲語を使わないよう勧めています。',
      example: function (m, s) { return onegaiExample(m, s, 'お知らせ'); },
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'tamawaru',
      item: '謙譲語（賜る）',
      re: /(?:賜|たまわ)(?:りますよう|ります|りました|り|る)/g,
      reason: '「賜る」は硬い謙譲語です。誰が何をするのかが分かりにくくなります。',
      example: '「〜してください」にする（例: ご協力を賜りますようお願い申し上げます → 協力してください）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'niokaremashite',
      item: '尊敬語（〜におかれましては）',
      re: /におかれまして(?:は)?/g,
      reason: '「〜におかれましては」は硬い尊敬語の言い方です。',
      example: '「〜は」にする（例: 保護者の皆様におかれましては → 保護者の皆さんは）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'gozaimasu',
      item: '丁寧すぎる形（ございます）',
      // あいさつの決まった形（ありがとうございます・おはようございます・おめでとうございます）には出さない。言い換えようがないため
      re: /(?<!(?:ありがとう|有難う|有り難う|おはよう|おめでとう))ござい(?:ましたら|ました|まして|ません|ます)/g,
      reason: '「ございます」は丁寧すぎる形です。「あります」「です」のほうが分かりやすいです。',
      example: '「あります」「ありましたら（あれば）」「ありません」、または「です」にする（例: ご不明な点がございましたら → 分からないことがあれば）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'masuyou',
      item: '尊敬語・謙譲語（〜くださいますよう／〜いただきますよう）',
      re: /(?:ください|下さい|いただき|頂き)ます(?:よう|様)/g,
      reason: '「〜くださいますよう」「〜いただきますよう」は、お願いを遠回しにする硬い形です。',
      example: '「〜してください」にする（例: 提出してくださいますようお願いします → 提出してください）。',
      source: '尊敬語・謙譲語を使わない'
    },
    {
      id: 'teorimasu',
      item: '謙譲語（〜ております）',
      re: /[てで]おり(?:ます|ました|まして|ません|(?=[、，,]))/g,
      reason: '「〜ております」は謙譲語の形です。',
      example: '「〜ています」にする（例: 受け付けております → 受け付けています）。',
      source: '尊敬語・謙譲語を使わない'
    }
  ];

  function findKeigo(s) {
    var out = [];
    var used = [];
    KEIGO_RULES.forEach(function (rule) {
      rule.re.lastIndex = 0;
      var m;
      while ((m = rule.re.exec(s)) !== null) {
        if (rule.filter && !rule.filter(m)) { rule.re.lastIndex = m.index + 1; continue; }
        // 同じ語の範囲を2つの形で重ねて出さない（表の先の形を残す）
        if (overlaps(used, m.index, m.index + m[0].length)) continue;
        used.push([m.index, m.index + m[0].length]);
        out.push({
          category: 'keigo', rule: rule.id, item: rule.item,
          match: m[0], index: m.index, length: m[0].length,
          reason: rule.reason,
          example: typeof rule.example === 'function' ? rule.example(m, s) : rule.example,
          note: NOTE,
          source: { title: SOURCE_GUIDE.title, url: SOURCE_GUIDE.url, section: rule.source }
        });
      }
    });
    return out;
  }

  var DATE_SOURCE = '日付・時間は分かりやすく書く（西暦・曜日・午前／午後）';

  function dateFinding(rule, item, match, index, reason, example) {
    return {
      category: 'date', rule: rule, item: item, match: match, index: index, length: match.length,
      reason: reason, example: example, note: NOTE,
      source: { title: SOURCE_GUIDE.title, url: SOURCE_GUIDE.url, section: DATE_SOURCE }
    };
  }

  function overlaps(ranges, a, b) {
    return ranges.some(function (r) { return a < r[1] && b > r[0]; });
  }

  function findDates(orig) {
    var s = normalizeDigits(orig);
    var out = [];
    var used = [];
    var m;

    // 西暦の年月日: 暦に無い・曜日が無い・曜日が合わない
    function checkSeirekiDay(text2, index, y, mo2, d2, wk2) {
      var dt = makeDate(y, mo2, d2);
      if (!dt) {
        out.push(dateFinding('invalid-date', '暦に無い日付', text2, index,
          'この日付は暦にありません（' + y + '年' + mo2 + '月' + d2 + '日）。確かめてください。',
          '年・月・日を確かめる。'));
        return;
      }
      var given2 = wk2 ? (wk2[1] || wk2[2]) : null;
      if (!given2) {
        out.push(dateFinding('no-weekday', '曜日の無い日付', text2, index,
          '曜日があると、カレンダーで確かめやすくなります。',
          '曜日を書く（例: ' + fmtSeireki(y, mo2, d2, dt.dow) + '）。'));
      } else if (WEEK.indexOf(given2) !== dt.dow) {
        out.push(dateFinding('weekday-mismatch', '曜日が合わない', text2, index,
          '曜日が合いません。' + y + '年' + mo2 + '月' + d2 + '日は' + WEEK[dt.dow] + '曜日です。',
          '曜日を直す（例: ' + fmtSeireki(y, mo2, d2, dt.dow) + '）。'));
      }
    }

    // 西暦と和暦の併記（2025年（令和7年）1月10日／令和7年（2025年）1月10日）。1つの日付として見る
    var P = '\\s*[（(]\\s*', Q = '\\s*[）)]\\s*';
    var MD = '(?:(\\d{1,2})\\s*月(?:\\s*(\\d{1,2})\\s*日)?)?';
    var ERA = '(令和|平成)\\s*(元|\\d{1,2})\\s*年';
    var reBoth = [
      { re: new RegExp('(\\d{4})\\s*年' + P + ERA + Q + MD, 'g'), y: 1, era: 2, ey: 3, mo: 4, d: 5 },
      { re: new RegExp(ERA + P + '(\\d{4})\\s*年' + Q + MD, 'g'), y: 3, era: 1, ey: 2, mo: 4, d: 5 }
    ];
    reBoth.forEach(function (b) {
      var mm;
      while ((mm = b.re.exec(s)) !== null) {
        var full = mm[0].replace(/\s+$/, '');
        if (overlaps(used, mm.index, mm.index + full.length)) continue;
        var yy = parseInt(mm[b.y], 10);
        var eyy = mm[b.ey] === '元' ? 1 : parseInt(mm[b.ey], 10);
        var moo = mm[b.mo] ? parseInt(mm[b.mo], 10) : null;
        var dd = mm[b.d] ? parseInt(mm[b.d], 10) : null;
        var eraName = mm[b.era];
        var endB = mm.index + full.length;
        var wkB = dd != null ? WEEKDAY_AFTER.exec(s.slice(endB)) : null;
        var lenB = full.length + (wkB ? wkB[0].length : 0);
        var textB = orig.substr(mm.index, lenB);
        used.push([mm.index, mm.index + lenB]);
        if (ERAS[eraName].base + eyy !== yy) {
          out.push(dateFinding('wareki-mismatch', '和暦と西暦が合わない', textB, mm.index,
            '和暦と西暦が合いません。' + eraName + (eyy === 1 ? '元' : eyy) + '年は' + (ERAS[eraName].base + eyy) + '年、' +
              yy + '年は' + (yy - ERAS[eraName].base >= 1 ? eraName + (yy - ERAS[eraName].base === 1 ? '元' : yy - ERAS[eraName].base) + '年' : eraName + 'ではありません') + 'です。',
            '和暦と西暦のどちらが正しいか確かめて、そろえる。'));
          continue;
        }
        var rB = warekiToSeireki(eraName, eyy, moo, dd);
        if (!rB.ok && rB.reason === 'range') {
          out.push(dateFinding('wareki-range', '和暦の日付（この元号にない日付）', textB, mm.index,
            'この元号にない日付です。確かめてください。（令和は2019年5月1日から、平成は1989年1月8日〜2019年4月30日）',
            '元号と年・月・日を確かめる。'));
          continue;
        }
        if (dd != null) checkSeirekiDay(textB, mm.index, yy, moo, dd, wkB);
        else if (moo != null && (moo < 1 || moo > 12)) {
          out.push(dateFinding('invalid-date', '暦に無い日付', textB, mm.index,
            'この日付は暦にありません（' + moo + '月）。確かめてください。', '年・月・日を確かめる。'));
        }
      }
    });

    // 和暦
    var reW = /(令和|平成)\s*(元|\d{1,2})\s*年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?/g;
    while ((m = reW.exec(s)) !== null) {
      if (overlaps(used, m.index, m.index + m[0].length)) continue;
      var era = m[1];
      var ey = m[2] === '元' ? 1 : parseInt(m[2], 10);
      var mo = m[3] ? parseInt(m[3], 10) : null;
      var da = m[4] ? parseInt(m[4], 10) : null;
      var end = m.index + m[0].length;
      var wk = da != null ? WEEKDAY_AFTER.exec(s.slice(end)) : null;
      var matchLen = m[0].length + (wk ? wk[0].length : 0);
      var text = orig.substr(m.index, matchLen);
      used.push([m.index, m.index + matchLen]);
      var r = warekiToSeireki(era, ey, mo, da);
      if (!r.ok) {
        out.push(dateFinding('wareki-range', '和暦の日付（この元号にない日付）', text, m.index,
          r.reason === 'invalid'
            ? 'この日付は暦にありません。確かめてください。'
            : 'この元号にない日付です。確かめてください。（令和は2019年5月1日から、平成は1989年1月8日〜2019年4月30日）',
          '元号と年・月・日を確かめ、西暦も書く。'));
        continue;
      }
      var sei = fmtSeireki(r.y, r.m, r.d, r.dow);
      var given = wk ? (wk[1] || wk[2]) : null;
      if (given && r.dow != null && WEEK.indexOf(given) !== r.dow) {
        out.push(dateFinding('weekday-mismatch', '曜日が合わない', text, m.index,
          '曜日が合いません。' + m[0] + '（' + fmtSeireki(r.y, r.m, r.d) + '）は' + WEEK[r.dow] + '曜日です。',
          '曜日を直し、西暦も書く（例: ' + sei + '）。'));
        continue;
      }
      out.push(dateFinding('wareki', '和暦だけの日付', text, m.index,
        '和暦だけでは、外国の人には何年か分かりにくいです。西暦も書くよう勧めます。',
        '西暦' + (r.d != null && !given ? 'と曜日' : '') + 'を書く（例: ' + sei + '）。'));
    }

    // 西暦の日付
    var reS = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
    while ((m = reS.exec(s)) !== null) {
      if (overlaps(used, m.index, m.index + m[0].length)) continue;
      var y = parseInt(m[1], 10), mo2 = parseInt(m[2], 10), d2 = parseInt(m[3], 10);
      var end2 = m.index + m[0].length;
      var wk2 = WEEKDAY_AFTER.exec(s.slice(end2));
      var len2 = m[0].length + (wk2 ? wk2[0].length : 0);
      var text2 = orig.substr(m.index, len2);
      used.push([m.index, m.index + len2]);
      checkSeirekiDay(text2, m.index, y, mo2, d2, wk2);
    }

    // 年の無い日付（曜日は足さない）
    var reMD = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
    while ((m = reMD.exec(s)) !== null) {
      if (overlaps(used, m.index, m.index + m[0].length)) continue;
      if (m.index > 0 && /[\d年]/.test(s.charAt(m.index - 1))) continue;
      used.push([m.index, m.index + m[0].length]);
      out.push(dateFinding('no-year', '年の無い日付', orig.substr(m.index, m[0].length), m.index,
        '年も書くと確かです。',
        '年も書く。'));
    }

    // 午前・午後の無い時刻（1〜12時だけ。0時・24時間の表記と「〜時間」は見ない）
    // すぐ前に午前・午後や朝・夜を表す語があれば出さない（「朝8時」「朝の8時」）
    var TIME_OF_DAY = '(?:午前|午後|早朝|明け方|夕方|夜中|深夜|朝|昼|夜)';
    var reTOD = new RegExp(TIME_OF_DAY + '\\s*(?:の\\s*)?$');
    var reTODRange = new RegExp(TIME_OF_DAY + '\\s*(?:の\\s*)?\\d{1,2}\\s*時(?:\\s*\\d{1,2}\\s*分|半)?\\s*(?:から|〜|～|~|ー|－|-)\\s*$');
    // 「9時〜17時」「8時30分から17時15分まで」: 後ろが13〜24時なら、前の時刻も昼の側と分かる
    var reRangeTo24 = /^(?:\s*\d{1,2}\s*分|半)?\s*(?:から|〜|～|~|ー|－|-)\s*(\d{1,2})\s*時/;
    var reT = /(\d{1,2})\s*時(?!間)/g;
    while ((m = reT.exec(s)) !== null) {
      if (m.index > 0 && /\d/.test(s.charAt(m.index - 1))) continue;
      var h = parseInt(m[1], 10);
      if (h < 1 || h > 12) continue;
      var before = s.slice(0, m.index);
      if (reTOD.test(before)) continue;
      // 「午後3時から5時まで」「朝8時から10時まで」の後ろの方
      if (reTODRange.test(before)) continue;
      var rt = reRangeTo24.exec(s.slice(m.index + m[0].length));
      if (rt && +rt[1] >= 13 && +rt[1] <= 24) continue;
      var matched = orig.substr(m.index, m[0].length);
      if (h === 12) {
        out.push(dateFinding('no-ampm', '午前・午後の無い時刻', matched, m.index,
          '「12時」だけでは、昼か夜か分かりません。',
          '「昼の12時（正午）」「夜の12時（24時）」のように書く。'));
      } else {
        out.push(dateFinding('no-ampm', '午前・午後の無い時刻', matched, m.index,
          '「' + h + '時」だけでは、朝か夜か分かりません。',
          '「午前' + h + '時」「午後' + h + '時」のように書く。「朝' + h + '時」「夜' + h + '時」でもよい。'));
      }
    }
    return out;
  }

  // ---- 長すぎる文 ----
  var LONG_LIMIT = 50;
  // 分けられそうな所: 読点の付いた接続の形（読点だけの所は見ない）
  // 「で、」は「読んで、」のような「ん」の後だけ（「市役所で、」の助詞は見ない）
  var SPLIT_RE = /(?:ので|けれども|けれど|ため|から|のに|が|て|んで|し)[、，,]/g;
  var SPLIT_MAX = 3;

  // 文の中の丸かっこ（（…）・(…)）を見る。閉じたかっこだけを数える（#241）
  // inner: かっこの中の字数（空白とかっこ自身は数えない。入れ子は外側のかっこで数える）
  // sentences: かっこの中で「。！？」で終わる文の数（かっこの中の、ほかのかっこ「」の中は見ない）
  // stops: かっこの中の文の終わりのうち、後ろにまだかっこの中の文が続く所（分けられる所）
  var ROUND_OPEN = '（(';
  var ROUND_CLOSE = '）)';
  function parenParts(body) {
    var inner = 0, sentences = 0, stops = [];
    var stack = [];
    var cur = null; // 外側の丸かっこ1つ分 { chars, ends:[], tail }
    for (var i = 0; i < body.length; i++) {
      var c = body.charAt(i);
      var isOpen = OPEN_PAREN.indexOf(c) >= 0, isClose = CLOSE_PAREN.indexOf(c) >= 0;
      if (isOpen) {
        if (!stack.length && ROUND_OPEN.indexOf(c) >= 0) { cur = { chars: 0, ends: [], tail: false }; stack.push(c); continue; }
        stack.push(c);
      } else if (isClose && stack.length) {
        stack.pop();
        if (!stack.length && cur) {
          if (ROUND_CLOSE.indexOf(c) >= 0) {
            inner += cur.chars;
            var k = cur.ends.length + (cur.tail ? 1 : 0);
            if (cur.ends.length >= 1) sentences += k;
            // 最後の文の終わりがかっこの閉じる直前なら、そこには印を付けない
            stops = stops.concat(cur.tail ? cur.ends : cur.ends.slice(0, -1));
          }
          cur = null;
          continue;
        }
      }
      if (!cur || /\s/.test(c)) continue;
      cur.chars++;
      if (stack.length === 1 && END_MARK.indexOf(c) >= 0) {
        if (END_MARK.indexOf(body.charAt(i + 1)) < 0) { cur.ends.push(i); cur.tail = false; }
      } else if (stack.length >= 1) {
        cur.tail = true;
      }
    }
    return { inner: inner, sentences: sentences, stops: stops };
  }

  function findLong(s) {
    var lead = s.length - s.replace(/^\s+/, '').length;
    var body = s.trim();
    // 字数は文の中の空白（半角・全角）を除いて数える（分かち書きの文を損させない）
    var n = Array.from(body.replace(/\s/g, '')).length;
    if (n <= LONG_LIMIT) return [];
    var marks = [];
    var m;
    SPLIT_RE.lastIndex = 0;
    while ((m = SPLIT_RE.exec(body)) !== null && marks.length < SPLIT_MAX) {
      marks.push({ index: lead + m.index, length: m[0].length, match: m[0] });
    }
    var ex = '1つの文に1つのことを書く。';
    if (marks.length) {
      ex += marks.map(function (k) { return '「' + k.match + '」'; }).join('') +
        'の後で分けられるかもしれません（文の中の印の所）。';
    }
    // かっこの中の補足が長さの理由のときは、字数を分けて示す（#241）
    var pr = parenParts(body);
    var why = '';
    if (pr.inner > 0) {
      why = '（本文 ' + (n - pr.inner) + '字＋かっこの中 ' + pr.inner + '字）';
      if (pr.sentences >= 2) {
        pr.stops.forEach(function (k) { marks.push({ index: lead + k, length: 1, match: body.charAt(k) }); });
        marks.sort(function (a, b) { return a.index - b.index; });
        ex += 'かっこの中の文（' + pr.sentences + 'つ）は、かっこを外して本文のあとに別の文として書けます' +
          (pr.stops.length ? '（かっこの中の印の所）' : '') + '。';
      }
    }
    return [{
      category: 'long', rule: 'long-sentence', item: '長すぎる文',
      match: n + '字', index: lead, length: body.length, noMark: true, marks: marks,
      reason: 'この文は' + n + '字です' + why + '。' + LONG_LIMIT + '字を超える文は、読む人が途中で分からなくなりやすいです。',
      example: ex, note: '分けるときは、主語や条件が消えていないか確かめてください。',
      source: { title: SOURCE_GUIDE.title, url: SOURCE_GUIDE.url, section: '1文を短くする' }
    }];
  }

  // ---- 否定を重ねた言い方 ----
  // 語は残して説明を足す語（keep）のカードでは「言い換えは例です」を出さない。言い換えるなと言う本文と食い違うため（#219）
  var KEEP_NOTE = '説明の言葉は例です。語はそのまま残してください。';
  var NEG_NOTE = '言い換えは例です。意味が変わりうるので、条件が消えていないか確かめてください。';
  var NEG_SOURCE = '否定を重ねない（二重否定を使わない）／してほしいことを書く';
  var NEG_STOP = /[をはがにへもの、，,。]/;

  // 当たった形の前の語（動詞・形容詞の幹）まで印を広げる。「収集できない」「出さない」
  function extendBack(s, i) {
    for (var step = 0; step < 3; step++) {
      var j = i, k = 0;
      while (j > 0 && k < 4 && /[ぁ-ゖ]/.test(s.charAt(j - 1)) && !NEG_STOP.test(s.charAt(j - 1))) { j--; k++; }
      var j2 = j;
      while (j2 > 0 && /[一-龯々ァ-ヺー]/.test(s.charAt(j2 - 1))) j2--;
      if (j2 === j) { return step === 0 ? j : i; }
      i = j2;
    }
    return i;
  }

  // 「ない」で終わる形容詞の、「ない」の前の部分（#188）
  var ADJ_NAI = ['危', 'あぶ', '少', 'すく', 'きた', 'もったい', 'つまら', 'くだら', 'せわし', '情け', 'なさけ', '頼り', 'たより'].join('|');
  var NEG_RULES = [
    {
      id: 'nai-wake',
      item: '否定を重ねた言い方（〜ないわけではない）',
      re: /ない(?:わけ|訳)では(?:ありませんでした|ありません|なかった|ない)/g,
      reason: '「〜ないわけではない」は否定を2回重ねた言い方です。できるのか、できないのかが分かりにくくなります。',
      example: '「〜できます（ただし…）」のように、肯定の言い方で書く（例: 収集できないわけではありません → 収集できます。ただし、先に申し込んでください）。'
    },
    {
      id: 'naku-wa-nai',
      item: '否定を重ねた言い方（〜なくはない／〜なくもない）',
      re: /なく(?:は|も)(?:ありません|なかった|ない)/g,
      reason: '「〜なくはない」「〜なくもない」は否定を2回重ねた言い方です。',
      example: '「〜できます」のように、肯定の言い方で書く（例: 行けなくはない → 行けます）。'
    },
    {
      id: 'nai-koto-nai',
      item: '否定を重ねた言い方（〜ないことはない）',
      re: /ない(?:こと|事)(?:は|も)(?:ありません|なかった|ない)/g,
      reason: '「〜ないことはない」は否定を2回重ねた言い方です。',
      example: '「〜できます」のように、肯定の言い方で書く（例: 使えないことはありません → 使えます）。'
    },
    {
      id: 'must',
      item: '否定を重ねた言い方（〜なければならない）',
      re: /な(?:ければ|くては|くちゃ)(?:なりません|ならな[いかく]|いけません|いけな[いかく]|だめ|ダメ)|ないと(?:いけません|いけな[いかく]|だめ|ダメ)/g,
      reason: '「〜なければならない」は否定を重ねた形です。してほしいことをそのまま書くほうが分かりやすいです。',
      example: '「〜してください」にする（例: 出さなければなりません → 出してください）。'
    },
    {
      id: 'cond-neg',
      item: '否定を重ねた言い方（〜ないと〜ない）',
      // 「ないと」の後の「う・こ・き」（ないとう・ないところ・ないとき）は見ない
      // 後ろの「ない」が形容詞の一部（危ない・少ない・もったいない 等）なら否定と数えない（#188）
      re: new RegExp('(ないと(?![うこき])|なければ)[^、，,。！？!?]{0,30}?(?:ません|(?<!' + ADJ_NAI + ')ない)', 'g'),
      condOnly: true,
      reason: '「〜ないと〜ない」「〜なければ〜ない」は、条件と結果の両方が否定で、分かりにくくなります。',
      example: '「〜すると〜できます」「先に〜してください」のように、肯定の言い方で書く（例: 申し込まないと収集できません → 先に申し込んでください。申し込むと収集できます）。'
    }
  ];

  function findNegation(s) {
    var out = [];
    var used = [];
    NEG_RULES.forEach(function (rule) {
      rule.re.lastIndex = 0;
      var m;
      while ((m = rule.re.exec(s)) !== null) {
        var a = extendBack(s, m.index);
        var b = m.index + m[0].length;
        // 「〜ないと〜ない」は条件の所だけで重なりを見る（「〜ないといけない」は must に任せる）
        var chkB = rule.condOnly ? m.index + m[1].length : b;
        if (overlaps(used, rule.condOnly ? m.index : a, chkB)) { rule.re.lastIndex = m.index + 1; continue; }
        used.push([a, b]);
        out.push({
          category: 'negation', rule: rule.id, item: rule.item,
          match: s.slice(a, b), index: a, length: b - a,
          reason: rule.reason, example: rule.example, note: NEG_NOTE,
          source: { title: SOURCE_GUIDE.title, url: SOURCE_GUIDE.url, section: NEG_SOURCE }
        });
      }
    });
    return out;
  }

  // ---- カタカナ語・略語・難しい漢語（出典つきの言い換え表, #190）----
  // 出典の無い語は入れない。p. は PDF の何ページ目か（PDF の最初のページを1と数える）
  var VS = {
    osaka: { title: '大阪府「やさしい日本語」用語集', url: 'https://www.pref.osaka.lg.jp/documents/11368/5.pdf' },
    mie: { title: '三重県「やさしい日本語ガイドライン」（令和7年1月）', url: 'https://www.pref.mie.lg.jp/common/content/001173183.pdf' },
    fukuoka: { title: '福岡市「使ってみよう『やさしい日本語』」用語集（監修: 弘前大学 佐藤和之）', url: 'https://www.city.fukuoka.lg.jp/soki/kokusai/shisei/japanese/documents/sassi.pdf' },
    yokohama: { title: '横浜市「『やさしい日本語』で伝える」第4版', url: 'https://www.moj.go.jp/isa/content/930005564.pdf' },
    guide: { title: SOURCE_GUIDE.title, url: SOURCE_GUIDE.url },
    guideAll: { title: '出入国在留管理庁・文化庁「在留支援のためのやさしい日本語ガイドライン」（付録の語の一覧つき）', url: 'https://www.moj.go.jp/isa/content/001381623.pdf' },
    work: { title: '出入国在留管理庁「やさしい日本語研修教材例 別冊ワーク集 書き言葉編（講師用）」', url: 'https://www.moj.go.jp/isa/content/001421914.pdf' },
    kawasaki: { title: '川崎市〈やさしい日本語〉ガイドライン 第2版', url: 'https://www.city.kawasaki.jp/250/cmsfiles/contents/0000127/127357/pdf1_yasasihi2023.pdf' },
    hamamatsu: { title: '浜松市「やさしい日本語」活用の手引き', url: 'https://www.city.hamamatsu.shizuoka.jp/documents/98705/yasashii.pdf' },
    yachiyo: { title: '八千代市「『やさしい日本語』を使ってみよう」', url: 'https://www.city.yachiyo.lg.jp/uploaded/attachment/5082.pdf' },
    sakai: { title: '堺市「『やさしい日本語』とは」', url: 'https://www.city.sakai.lg.jp/shisei/kokusai/kyosei/shien_kouryu/yasashii-nihongo.html' },
    jmaEew: { title: '気象庁・内閣府・観光庁「緊急地震速報の多言語辞書」（平成27年6月）', url: 'https://www.jma.go.jp/jma/press/1503/30a/eew20150603_dictionary.pdf' }
  };
  // [語（表記ゆれは | で区切る）, 区分, 言い換えの例, 出典, ページ, （任意）旗]
  // 旗は次の3つ（要るものだけ書く）:
  //   evidence: 証拠で判断する行。{ before: [...], after: [...], against: {...}, unsure: {...} } を渡す（against・unsure は任意）。
  //     before: 語の前に続く漢字の語がこれで終わる（「大雨警報」の「大雨」）／after: 語のすぐ後ろがこれで始まる（「警報が出」）
  //   keep: 語は残して説明を足す行。理由の文を「言い換える」でなく「残して説明を足す」にする（#209）
  //   phrase: 語でなく言い回しの行。理由の文を「硬い言い回し」にする（#209）
  //   named: 語の前に「〇〇の」があるとき（「卵のアレルギー」）に、例の文をこれに替える（#228）
  // 「警報」は、気象の証拠・機械の証拠・どちらも無い、の三つに分けて判断する（#207 #214 #222 #238）。
  // 当てる／当てないの二択を形の一覧で決めると、一覧に無い形はどちらかに必ず倒れる。
  // 一番困るのは、休校・災害のお知らせで「当たりませんでした」と黙ること。
  // 判断の向き（#249）: 見逃し（黙る）の害の方が、決めつけない文で出す害より大きい。
  // 決めつけない文は「機械の警報なら、このままでよい」と言っているので、避難訓練のお便りに出ても害は小さい。
  // だから黙ってよいのは、語にくっついた強い機械の証拠があるときだけ。弱い手がかりでは黙らない。
  // 証拠は強さで二段に分け、強い方から決める（#243）。語を足す前に、この順番を読むこと:
  //   1. 語にくっついた証拠（強い）を見る。気象: before（「の」を挟んでもよい: 「津波の警報」）/after、
  //      機械: against.before/against.after
  //      気象だけ → ふつうの例と理由／機械だけ → 出さない／両方 → 決めつけない例と理由（unsure）
  //   2. 強い証拠が無いときは、文の手がかり（弱い）を見る。
  //      災害の知らせ: 同じ文に sentence の語（Jアラート・防災無線・緊急速報 など）がある → ふつうの例と理由
  //      （「鳴る」のは火災報知器だけでなく、Jアラート・防災無線の警報も鳴る。#249）
  //   3. それも無い → 気象と決めつけない例と理由（unsure）で出す。
  //      「警報が鳴」「警報は作動」は機械かもしれない程度の手がかりなので、黙る理由にしない（#249。前は against.sentence で黙っていた）。
  //      前は「警報が鳴ったら」で黙っていて、「津波の警報が鳴ったら」「防災無線で警報が鳴ったら」を見逃した
  //   前は機械の証拠を1つでも見たら他を見ずに捨て、しかも「鳴」は文のどこでも効いたので、
  //   「雷が鳴っていて大雨警報が出たら」で黙っていた（#243）
  // against: after は語のすぐ後ろ、before は語のすぐ前（「の」を挟んでもよい）
  var KEIHOU_EVIDENCE = {
    before: ['大雨', '洪水', '暴風', '暴風雪', '大雪', '波浪', '高潮', '津波', '気象', '特別', '噴火', '避難', '緊急'],
    // 災害の知らせの言葉。同じ文のどこにあっても、気象・災害の警報の手がかりにする（弱い。#249）
    sentence: ['Jアラート', 'Ｊアラート', 'J-ALERT', 'Ｊ－ＡＬＥＲＴ', '防災無線', '防災行政無線', '緊急速報', '緊急地震速報',
      '緊急警報放送', 'エリアメール'],
    after: ['が出', 'は出', 'も出', 'が発表', 'が発令', 'が解除', 'は解除', 'を発表', 'を発令', 'を解除',
      'の発表', 'の発令', 'の解除', '発表', '発令', '解除'],
    against: {
      after: ['器', '機', '音', 'ベル', '灯', '装置', 'システム', '設備', 'ブザー', 'ランプ'],
      before: ['火災', 'ガス', '防犯', '非常', '報知器', '警報器']
    },
    unsure: {
      example: '気象の警報なら、言い換えるか説明を足す（例: つよい注意のお知らせ）。火災報知器などの機械の警報なら、このままでよい',
      reason: 'は漢字の多い硬い語です。大雨などの気象の警報なら、ガイドラインでは分かりやすい言葉に言い換えるよう勧めています。' +
        'ただ、この文だけでは気象の警報か機械の警報か分からないため、どちらか確かめてください。'
    }
  };
  var VOCAB_ROWS = [
    // 役所・手続き
    ['提出', 'kango', '出す（例: 窓口に提出してください → こちらに出してください）', 'yachiyo', 'p.2'],
    ['持参', 'kango', '持ってくる', 'hamamatsu', 'p.9'],
    ['記入', 'kango', '書く', 'osaka', 'p.3'],
    ['至急', 'kango', '今すぐ（例: 至急警察に通報してください → 今すぐ警察に電話してください）', 'mie', 'p.13'],
    ['来庁', 'kango', '来る（例: 来庁してください → 来てください）', 'work', 'p.7'],
    ['返送', 'kango', '送る', 'guide', 'p.17'],
    ['郵送|発送', 'kango', '送る', 'hamamatsu', 'p.15'],
    ['交付', 'kango', '役所が出した書類（紙）をもらうこと', 'yokohama', 'p.26'],
    ['確認', 'kango', 'よく見る', 'fukuoka', 'p.24'],
    ['押印|捺印', 'kango', 'はんこを押す', 'mie', 'p.7'],
    ['印鑑', 'kango', 'はんこ', 'guide', 'p.17'],
    ['利用', 'kango', '使う', 'kawasaki', 'p.14'],
    ['購入', 'kango', '買う', 'osaka', 'p.5'],
    ['変更', 'kango', '変わる', 'osaka', 'p.5'],
    ['世帯', 'kango', '同じ家で一緒に生活する人のグループ', 'yokohama', 'p.35'],
    ['転入', 'kango', 'ほかの場所から引っ越してくる', 'osaka', 'p.7'],
    ['滞納', 'kango', 'まだ払っていない', 'kawasaki', 'p.14'],
    ['免除', 'kango', 'いらなくなること', 'fukuoka', 'p.21'],
    ['必着', 'kango', '必ず着くようにする', 'fukuoka', 'p.21'],
    ['公共交通機関', 'kango', '電車やバス', 'guide', 'p.17'],
    ['危険', 'kango', '危ない', 'mie', 'p.7'],
    ['申請', 'kango', '役所にお願いすること（例: 申請してください → 役所にお願いしてください）', 'yokohama', 'p.33'],
    ['期限', 'kango', '決まった日（例: 期限までに払ってください → 決まった日までに払ってください）', 'yokohama', 'p.28'],
    ['実施', 'kango', 'する（例: 調査を実施した → 調査した）', 'kawasaki', 'p.16'],
    ['徒歩', 'kango', '歩く', 'osaka', 'p.6'],
    // ごみ
    ['可燃ごみ|可燃ゴミ', 'kango', 'もえるごみ', 'osaka', 'p.5'],
    ['不燃ごみ|不燃ゴミ', 'kango', 'もえないごみ', 'osaka', 'p.5'],
    ['粗大ごみ|粗大ゴミ', 'kango', '大きなごみ', 'osaka', 'p.5'],
    ['分別', 'kango', 'わける', 'osaka', 'p.5'],
    ['収集', 'kango', '集める', 'fukuoka', 'p.22'],
    ['回収', 'kango', '集める（ごみをとりにくる）', 'osaka', 'p.5'],
    // 予防接種・病院
    ['予防接種|接種', 'kango', '病気にならないためのちゅうしゃ（注射）', 'osaka', 'p.3'],
    ['問診票', 'kango', '体の悪いところをきく紙', 'osaka', 'p.3'],
    ['受診', 'kango', '病院に行く（例: 医療機関を受診してください → 病院に行ってください）', 'kawasaki', 'p.14'],
    ['健康診断', 'kango', '体が元気かしらべる', 'osaka', 'p.3'],
    ['アレルギー', 'katakana', '語は残して、何のアレルギーかを書き、説明を足す（例: 卵のアレルギー（体の具合が悪くなること）。「アレルギー」だけを言い換えると、何を食べると具合が悪くなるのかが消えます）', 'fukuoka', 'p.23',
      { keep: true, named: '語は残して説明を足す（例: 卵のアレルギー（体の具合が悪くなること））' }],
    // 学校
    ['保護者', 'kango', 'こどもの家族、お父さん、お母さんなど', 'osaka', 'p.9'],
    ['欠席', 'kango', '学校を休む', 'osaka', 'p.10'],
    ['下校', 'kango', '学校から家へかえる', 'osaka', 'p.10'],
    ['登校', 'kango', '学校へ行く', 'osaka', 'p.10'],
    ['遅刻', 'kango', '時間におくれて学校へ行く', 'osaka', 'p.10'],
    ['上履き|上靴', 'kango', 'たてものの中ではくくつ', 'osaka', 'p.9'],
    ['給食', 'kango', '学校が用意するごはん', 'osaka', 'p.10'],
    // 防災
    ['避難', 'kango', 'にげる', 'osaka', 'p.1'],
    ['避難所', 'kango', 'にげるところ（家のかわりに住むところ）', 'osaka', 'p.1', { place: true }],
    ['余震', 'kango', '語は残して説明を足す（例: 余震（あとからくる地震））', 'guide', 'p.10', { keep: true }],
    ['断水', 'kango', '水がでない', 'osaka', 'p.1'],
    ['停電', 'kango', '電気がつかない', 'osaka', 'p.1'],
    ['土砂崩れ', 'kango', '山がこわれる（土や石が落ちてくる）', 'osaka', 'p.2'],
    ['警報', 'kango', 'つよい注意のお知らせ', 'osaka', 'p.1', { evidence: KEIHOU_EVIDENCE }],
    ['注意報', 'kango', '注意のお知らせ', 'osaka', 'p.2'],
    ['行方不明', 'kango', 'どこにいるかわからない', 'osaka', 'p.1'],
    ['負傷者', 'kango', 'けがをした人', 'osaka', 'p.1'],
    ['緊急', 'kango', 'すぐに', 'osaka', 'p.1'],
    ['緊急地震速報', 'kango', '語は残して説明を足す（例: 緊急地震速報＜地震のお知らせ＞。声で伝えるときは「地震が来ます」）', 'jmaEew', 'p.25', { keep: true }],
    ['身の安全を確保', 'kango', '自分の体を守る（例: 身の安全を確保してください → 自分の体を守ってください）', 'fukuoka', 'p.27', { phrase: true }],
    ['高台', 'kango', '高いところ', 'osaka', 'p.2', { place: true }],
    ['津波', 'kango', '地震のあとに海の水がたくさんくる', 'osaka', 'p.2'],
    ['土砂災害', 'kango', '山から石や砂が落ちてくる', 'fukuoka', 'p.26'],
    // カタカナ語
    ['キャンセル', 'katakana', 'やめる（例: キャンセルします → やめます）', 'sakai', '言い換え例の表'],
    ['ルール', 'katakana', '決まっていること', 'osaka', 'p.6'],
    ['サービス', 'katakana', 'してもらえること', 'osaka', 'p.6'],
    ['デマ', 'katakana', 'うその話', 'osaka', 'p.2'],
    ['フリーダイヤル', 'katakana', '無料でかかる電話番号', 'hamamatsu', 'p.7'],
    ['ライフライン', 'katakana', '電気やガスや水道', 'fukuoka', 'p.27'],
    ['ハザードマップ', 'katakana', '災害が起きたときに、危ない場所や逃げる場所が書いてある地図', 'guideAll', 'p.34'],
    ['パンフレット', 'katakana', '案内や説明を書いている紙', 'fukuoka', 'p.21'],
    ['リサイクル', 'katakana', 'もう一度使う', 'fukuoka', 'p.22'],
    ['マイナンバーカード', 'katakana', '語は残して説明を足す（例: マイナンバーカード（顔写真付きのカード。マイナンバーが書いてある））', 'yokohama', 'p.47', { keep: true }],
    // 略語
    ['PTA|ＰＴＡ', 'ryakugo', '保護者（こどもの家族、お父さん、お母さんなど）と先生の会', 'osaka', 'p.10'],
    ['スマホ', 'ryakugo', 'スマートフォン', 'mie', 'p.11'],
    ['NG|ＮＧ', 'ryakugo', 'やってはいけないこと', 'mie', 'p.11'],
    ['健診', 'ryakugo', '健康診断', 'mie', 'p.7']
  ];
  // 語の読み（ひらがな）。かっこの中身が読みがなだけなら説明とみなさないために使う（#275）。
  // 表の語を足したら、漢字の語はここにも読みを足す（無いと、ひらがなだけの短い中身を読みがなとみなす）
  var VOCAB_YOMI = {
    '提出': 'ていしゅつ', '持参': 'じさん', '記入': 'きにゅう', '至急': 'しきゅう', '来庁': 'らいちょう',
    '返送': 'へんそう', '郵送': 'ゆうそう', '発送': 'はっそう', '交付': 'こうふ', '確認': 'かくにん',
    '押印': 'おういん', '捺印': 'なついん', '印鑑': 'いんかん', '利用': 'りよう', '購入': 'こうにゅう',
    '変更': 'へんこう', '世帯': 'せたい', '転入': 'てんにゅう', '滞納': 'たいのう', '免除': 'めんじょ',
    '必着': 'ひっちゃく', '公共交通機関': 'こうきょうこうつうきかん', '危険': 'きけん', '申請': 'しんせい',
    '期限': 'きげん', '実施': 'じっし', '徒歩': 'とほ',
    '可燃ごみ': 'かねんごみ', '可燃ゴミ': 'かねんごみ', '不燃ごみ': 'ふねんごみ', '不燃ゴミ': 'ふねんごみ',
    '粗大ごみ': 'そだいごみ', '粗大ゴミ': 'そだいごみ', '分別': 'ぶんべつ', '収集': 'しゅうしゅう', '回収': 'かいしゅう',
    '予防接種': 'よぼうせっしゅ', '接種': 'せっしゅ', '問診票': 'もんしんひょう', '受診': 'じゅしん', '健康診断': 'けんこうしんだん',
    '保護者': 'ほごしゃ', '欠席': 'けっせき', '下校': 'げこう', '登校': 'とうこう', '遅刻': 'ちこく',
    '上履き': 'うわばき', '上靴': 'うわぐつ', '給食': 'きゅうしょく',
    '避難': 'ひなん', '避難所': 'ひなんじょ', '余震': 'よしん', '断水': 'だんすい', '停電': 'ていでん',
    '土砂崩れ': 'どしゃくずれ', '警報': 'けいほう', '注意報': 'ちゅういほう', '行方不明': 'ゆくえふめい',
    '負傷者': 'ふしょうしゃ', '緊急': 'きんきゅう', '緊急地震速報': 'きんきゅうじしんそくほう',
    '身の安全を確保': 'みのあんぜんをかくほ', '高台': 'たかだい', '津波': 'つなみ', '土砂災害': 'どしゃさいがい',
    '健診': 'けんしん'
  };
  var VOCAB_KIND = {
    kango: { item: '難しい漢語', reason: 'は漢字の多い硬い語です。ガイドラインでは、難しい言葉を分かりやすい言葉に言い換えるよう勧めています。' },
    katakana: { item: 'カタカナ語', reason: 'はカタカナ語です。外国の人にも意味が通じるとは限りません（英語と意味や発音が違うことがあります）。' },
    ryakugo: { item: '略語', reason: 'は略語です。元の語や説明が無いと、意味が分かりにくいです。' }
  };
  // 旗のある行は、理由の文を区分の文から差し替える（例と食い違わないように, #209）
  var KEEP_REASON = 'この語はそのまま使い、かっこ（（）や＜＞）で説明を足すとよい語です。言い換えると、大事な中身が消えることがあります。';
  var VOCAB_REASON = {
    kango: { keep: 'は漢字の多い硬い語です。ただ、' + KEEP_REASON,
      phrase: 'は漢字の多い硬い言い回しです。ガイドラインでは、難しい言葉を分かりやすい言葉に言い換えるよう勧めています。' },
    katakana: { keep: 'はカタカナ語です。ただ、' + KEEP_REASON }
  };
  function vocabReason(v) {
    var r = VOCAB_REASON[v.kind] || {};
    return (v.keep && r.keep) || (v.phrase && r.phrase) || VOCAB_KIND[v.kind].reason;
  }
  var VOCAB = VOCAB_ROWS.map(function (r) {
    var src = VS[r[3]];
    var o = r[5] || {};
    return { words: r[0].split('|'), kind: r[1], example: r[2], evidence: o.evidence || null,
      keep: !!o.keep, phrase: !!o.phrase, named: o.named || null, place: !!o.place,
      source: { title: src.title, url: src.url, section: r[4] + '（言い換えの例）' } };
  });
  // 長い語から先に当てる（「避難所」を「避難」より先に）
  var VOCAB_FORMS = [];
  VOCAB.forEach(function (v) { v.words.forEach(function (w) { VOCAB_FORMS.push({ w: w, v: v }); }); });
  VOCAB_FORMS.sort(function (a, b) { return b.w.length - a.w.length; });

  // 長い語の途中に当てない: 語の端の文字と、その外の文字が同じ種類（漢字・カタカナ・ローマ字）なら出さない
  // （ただし難しい漢語は、漢字の続く長い語の一部でも当てる。findVocab を見る）
  function charKind(c) {
    if (!c) return '';
    if (/[一-龯々]/.test(c)) return 'k';
    if (/[ァ-ヺー]/.test(c)) return 'K';
    if (/[A-Za-zＡ-Ｚａ-ｚ]/.test(c)) return 'A';
    return '';
  }
  // 機械の警報だという、語にくっついた証拠（強い。#238）。語の前は漢字に限らず見る（「ガス警報器」の「ガス」はカタカナ）
  function hasAgainst(s, i, j, ag) {
    var pre = s.slice(0, i);
    return ag.after.some(function (w) { return s.substr(j, w.length) === w; }) ||
      ag.before.some(function (w) { return pre.slice(-w.length) === w || pre.slice(-w.length - 1) === w + 'の'; });
  }
  function hasEvidence(s, i, j, ev) {
    var a = i;
    while (a > 0 && charKind(s.charAt(a - 1)) === 'k') a--;
    var pre = s.slice(a, i);
    // 「津波の警報」「大雨の警報」: 「の」の前に続く漢字の語も見る（#249）
    if (!pre && s.charAt(i - 1) === 'の') {
      a = i - 1;
      while (a > 0 && charKind(s.charAt(a - 1)) === 'k') a--;
      pre = s.slice(a, i - 1);
    }
    return (!!pre && ev.before.some(function (w) { return pre.slice(-w.length) === w; })) ||
      ev.after.some(function (w) { return s.substr(j, w.length) === w; });
  }
  // 災害の知らせの言葉が同じ文にある（弱い気象・災害の手がかり。#249）
  function hasEvidenceWeak(s, ev) {
    return !!ev.sentence && ev.sentence.some(function (w) { return s.indexOf(w) >= 0; });
  }
  // 言い換え表の語のすぐ後ろ（空白を挟まない）に説明のかっこが付いていれば、もう説明したものとみなして当てない。
  // 初めは語は残して説明を足す行（keep）だけだった（#228）が、「避難所（にげるところ）」のように
  // 言い換えを勧める語でも説明を足す書き方はふつうなので、すべての行に広げた（#261）。中身が正しい説明かは見ない
  // かっこの中の「。」では文を区切らなくなった（#237）ので、閉じかっこまでそろったものだけを説明とみなす
  var EXPLAIN_PAREN = /^(?:（([^（）]+)）|\(([^()]+)\)|＜([^＜＞]+)＞|<([^<>]+)>|〈([^〈〉]+)〉|「([^「」]+)」)/;
  // 数字の入った短い中身（「避難所（3か所）」「断水（12日まで）」「断水（12月3日〜5日）」）は数・日付の補足で、説明ではない（#261）。
  // 「余震（あとから来る地震。1週間ほど続く）」のように文になっている説明は、数字があっても説明とみなす
  function isNumberNote(inner) {
    if (!/[0-9０-９]/.test(inner) || /[。．]/.test(inner)) return false;
    return inner.replace(/[0-9０-９]/g, '').length <= 8;
  }
  // 読みがなだけの中身（「避難所（ひなんじょ）」「給食（きゅうしょく）」）は説明ではない（#272 #275）。
  // 表に読みがあれば、それと同じか、それで終わる（「大雨警報（おおあめけいほう）」）ものだけを読みがなとみなす
  // （「給食（ごはん）」は読みと違うので説明）。表に読みの無い語（カタカナ語）は読みがなとみなさない
  function isReading(inner, w) {
    if (!/^[ぁ-ゖー]+$/.test(inner)) return false;
    // 読みを持つのは漢字の入った語だけ。カタカナ語にひらがなの読みがなは付かないので、
    // 読みの無い語のひらがなのかっこはいつも説明（「アレルギー（たべるとかゆくなる）」）
    var y = VOCAB_YOMI[w];
    return !!y && (inner === y || inner.slice(-y.length) === y);
  }
  // 場所・施設の名前だけの中身（「避難所（中央小学校）」「避難所（市民会館）」）は説明ではない（#273 #275）
  var PLACE_ENDS = ['小学校', '中学校', '高校', '学校', '公民館', '会館', '図書館', '体育館', '集会所', 'センター',
    'ホール', '公園', '広場', '役所', '役場', '病院', '保育園', '幼稚園', '駅'];
  // 名前かどうかは、場所の語のすぐ前（飾りの終わり）で決める（#279 #285）。既定は名前。
  // 飾りの終わりが「どんな所か」を言う形のときだけ説明とする:
  //   動詞の終わり方（「集まる」「開く」「入れる」「あつまる」「集まった」「開いた」）、
  //   形容詞の終わり方（漢字＋い・な: 「大きな」「広い」「近い」）、
  //   「〇〇の」で〇〇が場所の語で終わらない（「近くの」「いつもの」「地域の」。「南小学校の体育館」は名前）。
  // 字の種類（ひらがなを含むか）では決めない。「みなと」「市立さくら」「さくら町」「ひばりが丘」は名前。
  // 名前を説明とみなすと説明の無い語を見落とすので、迷う形（「みらい」「ひろい」など）は名前の側に倒す
  function placeEndOf(part) {
    var best = '';
    PLACE_ENDS.forEach(function (e) {
      if (e.length > best.length && part.slice(-e.length) === e) best = e;
    });
    return best;
  }
  function isNameModifier(mod) {
    if (!mod) return false;
    if (/[うくぐすつぬぶむる]$/.test(mod)) return false;
    // 「た」は「集まった」「開いた」「決めた」の形だけ。「ひなた」「きた」のような名前は名前のまま
    if (/(?:[っん]|[一-龯々][ぁ-ゖ]?)た$/.test(mod)) return false;
    if (/[一-龯々][ぁ-ゖ]?[いな]$/.test(mod)) return false;
    if (/の$/.test(mod)) return !!placeEndOf(mod.slice(0, -1));
    return true;
  }
  function isPlacePart(part) {
    if (!part || part.length > 15) return false;
    var e = placeEndOf(part);
    return !!e && isNameModifier(part.slice(0, -e.length));
  }
  // 中身を「と」「や」「・」「、」で区切り、全部の部分が名前のときだけ名前（「中央小学校と市民会館」）。
  // 「と」「や」は場所の語のすぐ後ろでだけ区切る（愛称の中の「と」「や」で切らない）
  var PLACE_JOIN = new RegExp('(' + PLACE_ENDS.join('|') + ')[とや]', 'g');
  function isPlaceName(inner) {
    if (/[。．]/.test(inner)) return false;
    var parts = inner.replace(PLACE_JOIN, '$1\u0000').split(/[\u0000・、，,]/);
    return parts.every(function (x) { return isPlacePart(x.trim()); });
  }
  // 場所の種類を言う語（表で place の印がある「避難所」「高台」）のかっこは、名前か説明かを飾りの字では分けない（#293）。
  // 「避難所（近くの小学校）」も「避難所（森の公園）」も「どこか」を言うだけで、避難所の意味は言わない。
  // 意味を言うかっこには「何をする所か・どんな所か」を言う述語があるので、それがあるときだけ説明とみなす:
  //   漢字＋送りがなの動詞（「集まる」「開く」「入れる」「集まった」）・形容詞（「近い」「広い」「安全な」「大きな」）、
  //   助詞の後ろのひらがなの動詞（「みんなであつまる」。「ひかる幼稚園」「あゆむ保育園」は助詞が無いので名前の側）、
  //   「ところ」「所」「場所」「ため」で終わる中身（「にげるところ」「とまる所」）、「。」を含む文の中身。
  // 説明が無いのに黙るほうが、カードが1枚余るより重い（#285）ので、迷う形はカードを出す側に倒す
  var PARTICLES = /(?:が|を|に|で|へ|から|と)/;
  function isVerbEnd(r) { return /[うくぐすつぬぶむる]$/.test(r); }
  function hasPredicate(inner) {
    if (/[。．]/.test(inner)) return true;
    if (/(?:ところ|[ぁ-ゖ](?:場所|所)|ため)$/.test(inner)) return true;
    var re = /[ぁ-ゖ]+/g, m;
    while ((m = re.exec(inner))) {
      var r = m[0];
      var prev = inner.charAt(m.index - 1);
      if (/[一-龯々]/.test(prev) && r.indexOf('の') < 0) {
        // 漢字＋送りがな。「た」は「集まった」「開いた」「決めた」の形だけ（「北ひなた」は名前）
        if (isVerbEnd(r)) return true;
        if (/(?:[っん].*|^[ぁ-ゖ]?)た$/.test(r)) return true;
        if (r.length <= 3 && /[いな]$/.test(r)) return true;
      }
      // ひらがなだけの動詞は、前に助詞があるときだけ（「みんなであつまる」「みんなであつまった」）
      var k = r.search(PARTICLES);
      while (k >= 0) {
        var pm = PARTICLES.exec(r.slice(k));
        var rest = r.slice(k + pm[0].length);
        if (k > 0 && rest.length >= 2 && (isVerbEnd(rest) || /た$/.test(rest))) return true;
        var n = r.slice(k + 1).search(PARTICLES);
        k = n < 0 ? -1 : k + 1 + n;
      }
    }
    return false;
  }
  // v: 言い換え表の行、w: その語（読みがなを見分けるのに使う）
  function hasExplain(s, j, v, w) {
    var m = EXPLAIN_PAREN.exec(s.slice(j));
    if (!m) return false;
    var inner = m.slice(1).filter(function (x) { return x !== undefined; })[0].trim();
    if (isNumberNote(inner) || isReading(inner, w)) return false;
    // place の語は、書き添えだけのかっこ（「車いす可」の「いす」を述語と読まないように）を先に見る（#316）
    if (v.place) {
      var kind = readPlaceParen(inner);
      return kind === 'explain' || (kind !== 'note' && hasPredicate(inner));
    }
    return !isPlaceName(inner);
  }
  // 場所の種類を言う語（place）のすぐ後ろのかっこの中を読み分ける（#298 #316）。
  // 数・読みがな・説明（述語がある）は先に分ける（hasExplain と同じ順）。残りを次の3つに分ける:
  //   'name'    場所の名前: どの部分も施設・地形の語で終わる（「ひかり小学校」「みどりの丘」「第二中学校」）か「道の駅」を含む
  //   'note'    状態・条件の書き添え: どの部分も名前か書き添えで、書き添えが1つ以上
  //             （「開設中」「ペット同行可」「閉鎖」「満員」「車いす可」「女性専用」「受付終了」）
  //   'explain' 説明と書き添え・名前を「・」などで並べたもの（「にげるところ・開設中」）。説明として黙る
  //   'unknown' どれにも当たらない（「A」「北側」）。名前とも書き添えとも言い切らない
  // 「述語が無ければ名前」の2つ分けでは、書き添えまで名前と読み、「避難所（にげるところ）は、開設中です。」という
  // 意味の通らない例を出した（#316）。読み分けに使う語の並びは、ここの3つにまとめる
  var PLACE_NAME_ENDS = PLACE_ENDS.concat(['館', '園', '校', '丘', '山', '台', '森', '神社', '寺', 'グラウンド',
    '運動場', '団地', 'ビル', 'ドーム', 'アリーナ']);
  // 「中」は「開設中」のようにこの語の後ろのときだけ書き添え（「第一中」「南中」は学校の略なので書き添えにしない）
  var PLACE_NOTE_STEMS = ['開設', '閉鎖', '受付', '利用', '使用', '準備', '運営', '混雑', '休止', '停止', '中止', '工事', '点検', '避難'];
  var PLACE_NOTE_ENDS = ['不可', '可', '済', '済み', 'あり', '有り', 'なし', '無し', 'のみ', '専用', '限定', '終了',
    '満員', '閉鎖', '休止', '停止', '中止', '開設', '混雑'];
  var PLACE_NOTE = new RegExp('(?:(?:' + PLACE_NOTE_STEMS.join('|') + ')中|' + PLACE_NOTE_ENDS.join('|') + ')$');
  function isPlaceNamePart(x) {
    if (!x) return false;
    return /道の駅/.test(x) || PLACE_NAME_ENDS.some(function (e) { return x.slice(-e.length) === e; });
  }
  function isPlaceNotePart(x) { return !!x && x.length <= 12 && PLACE_NOTE.test(x); }
  function readPlaceParen(inner) {
    if (/[。．]/.test(inner)) return 'unknown';
    // 「と」「や」は場所の語のすぐ後ろでだけ区切る（「中央小学校と市民会館」）
    var parts = inner.replace(PLACE_JOIN, '$1\u0000').split(/[\u0000・、，,／/]/).map(function (x) { return x.trim(); });
    if (parts.every(isPlaceNamePart)) return 'name';
    var other = function (x) { return isPlaceNotePart(x) || isPlaceNamePart(x); };
    if (parts.every(other)) return 'note';
    // 説明と書き添え・名前を並べたもの（「にげるところ・開設中」。書き添えのカードの例の形）は説明
    if (parts.length > 1 && parts.some(hasPredicate) &&
        parts.every(function (x) { return other(x) || hasPredicate(x); })) return 'explain';
    return 'unknown';
  }
  // place の語のすぐ後ろのかっこが、数・読みがなでも説明（述語がある）でもないとき、{ kind: 読み分け, inner: 中身 } を返す
  function placeParenIn(s, j, v, w) {
    if (!v.place) return null;
    var m = EXPLAIN_PAREN.exec(s.slice(j));
    if (!m) return null;
    var inner = m.slice(1).filter(function (x) { return x !== undefined; })[0].trim();
    if (isNumberNote(inner) || isReading(inner, w)) return null;
    var kind = readPlaceParen(inner);
    if (kind === 'explain' || (kind !== 'note' && hasPredicate(inner))) return null;
    return { kind: kind, inner: inner };
  }
  var PLACE_EXPLAIN_WHEN = '説明と読むのは、かっこの中に「にげるところ」「安全な建物」のように、何をする所か・どんな所かを言う言葉があるときです。';
  // place の語のかっこのカードの文（#298 #316）。reason は「「避難所」」のすぐ後ろに続ける
  // whole: 前後の漢字まで伸ばした語（「指定避難所」）。例ではこれを使い、語を削らない
  function placeParenCard(w, v, pp, whole) {
    var explain = v.example.split(/[（(]/)[0];
    var inner = pp.inner;
    if (pp.kind === 'name') {
      return {
        reason: 'のあとのかっこの中（' + inner + '）は、場所の名前として読みました。名前は消さずに残し、「' + w +
          '」がどんな所かの説明を足してください。' + PLACE_EXPLAIN_WHEN,
        example: '書き方の例: ' + whole + '（' + explain + '）は、' + inner + 'です。',
        note: '説明の言葉は例です。かっこの中の名前（行き先）は消さずに残してください。'
      };
    }
    if (pp.kind === 'note') {
      return {
        reason: 'のあとのかっこの中（' + inner + '）は、「' + w + '」の状態・条件の書き添えとして読みました。書き添えは残し、「' + w +
          '」がどんな所かの説明を足してください。' + PLACE_EXPLAIN_WHEN,
        example: '書き方の例: ' + whole + '（' + explain + '・' + inner + '）。',
        note: '説明の言葉は例です。かっこの中の書き添え（' + inner + '）は消さずに残してください。'
      };
    }
    // 分からない形: 名前とも書き添えとも言い切らない。かっこの無いときのカードに、説明と読む形を添える
    return {
      reason: vocabReason(v) + 'かっこの中（' + inner + '）が説明なら、何をする所か・どんな所かを言う形（「' + explain +
        '」など）にすると、この注意は出ません。',
      example: '言い換えの例: ' + v.example + '。',
      note: '言い換えは例です。かっこの中（' + inner + '）は消さずに残してください。'
    };
  }
  // 語の前に「〇〇の」がある（「卵のアレルギー」）。「そのアレルギー」などの指す語は除く
  function hasNamed(s, i) {
    if (s.charAt(i - 1) !== 'の') return false;
    var c = s.charAt(i - 2);
    if (!c || /[\s、。，．,.!?！？・：:；;「」（）()]/.test(c)) return false;
    return !/(?:^|[^ぁ-ん])[こそあど]$/.test(s.slice(Math.max(0, i - 3), i - 1));
  }
  // 文の中で、言い換え表の語のすぐ後ろに説明のかっこが付いている所 → { 語の代表形: 最初の位置 }（#236 #261）
  function explainedIn(s) {
    var at = {};
    VOCAB_FORMS.forEach(function (f) {
      var from = 0, i;
      while ((i = s.indexOf(f.w, from)) >= 0) {
        from = i + 1;
        var key = f.v.words[0];
        if (hasExplain(s, i + f.w.length, f.v, f.w) && !(at[key] <= i)) at[key] = i;
      }
    });
    return at;
  }
  // ctx: 文章の頭からたどる情報（checkText が渡す）。ctx.explained は前の文までに説明のかっこを付けた語、
  // ctx.skipped には説明済みなので当てなかった語を入れる（#236）
  function findVocab(s, ctx) {
    var out = [];
    var used = [];
    var seen = {};
    var before = (ctx && ctx.explained) || {};
    var here = explainedIn(s);
    VOCAB_FORMS.forEach(function (f) {
      var from = 0, i;
      while ((i = s.indexOf(f.w, from)) >= 0) {
        from = i + 1;
        var j = i + f.w.length;
        var k1 = charKind(f.w.charAt(0)), k2 = charKind(f.w.charAt(f.w.length - 1));
        // 難しい漢語は、漢字の続く長い語の一部でも当てる（「大雨警報」の「警報」）。
        // カタカナ語・略語は誤検出が多いので、長い語の途中には当てない
        var inside = f.v.kind === 'kango';
        if (k1 && charKind(s.charAt(i - 1)) === k1 && !(inside && k1 === 'k')) continue;
        if (k2 && charKind(s.charAt(j)) === k2 && !(inside && k2 === 'k')) continue;
        // 証拠で判断する行（順番は KEIHOU_EVIDENCE の上のコメント）: 語にくっついた強い証拠を先に見て、
        // 無いときだけ文の弱い手がかり（災害の知らせの言葉）を見る（#243 #249）。
        // どちらとも決まらなければ決めつけない文で当てる（#238）。黙るのは強い機械の証拠だけのとき（#249）
        var unsure = null;
        var ev = f.v.evidence;
        if (ev) {
          var weather = hasEvidence(s, i, j, ev);
          var machine = !!ev.against && hasAgainst(s, i, j, ev.against);
          if (machine && !weather) continue;
          if (!weather && !machine) weather = hasEvidenceWeak(s, ev);
          if (!weather || machine) {
            if (!ev.unsure) continue;
            unsure = ev.unsure;
          }
        }
        if (overlaps(used, i, j)) continue;
        used.push([i, j]);
        // もう説明のかっこが付いている（「余震（あとから来る地震）」「避難所（にげるところ）」）→ 直したものとして当てない（#228 #261）
        if (hasExplain(s, j, f.v, f.w)) continue;
        // 前の文（または同じ文のもっと前）で、もう説明のかっこを付けた語 → 同じカードを出さない（#236 #261）
        if (before[f.v.words[0]] || here[f.v.words[0]] < i) {
          if (ctx && ctx.skipped && ctx.skipped.indexOf(f.w) < 0) ctx.skipped.push(f.w);
          continue;
        }
        // 同じ語は1つの文に1件だけ
        if (seen[f.v.words[0]]) continue;
        seen[f.v.words[0]] = true;
        var kind = VOCAB_KIND[f.v.kind];
        // つながった語の全体（前後に続く漢字を伸ばす）
        var a = i, b = j;
        if (inside) {
          while (a > 0 && charKind(s.charAt(a - 1)) === 'k') a--;
          while (b < s.length && charKind(s.charAt(b)) === 'k') b++;
        }
        var head = (a < i || b > j) ? '「' + s.slice(a, b) + '」の中の' : '';
        var pp = unsure ? null : placeParenIn(s, j, f.v, f.w);
        var pc = pp && placeParenCard(f.w, f.v, pp, s.slice(a, b));
        out.push({
          category: 'vocab', rule: 'vocab-' + f.v.kind, item: kind.item + '（' + f.w + '）',
          match: f.w, index: i, length: f.w.length,
          reason: head + '「' + f.w + '」' + (unsure ? unsure.reason : pc ? pc.reason : vocabReason(f.v)),
          example: unsure ? '書き方の例: ' + unsure.example + '。' : pc ? pc.example :
            (f.v.keep ? '書き方の例: ' : '言い換えの例: ') + (f.v.named && hasNamed(s, i) ? f.v.named : f.v.example) + '。',
          note: pc ? pc.note : f.v.keep ? KEEP_NOTE : NOTE, source: f.v.source
        });
      }
    });
    return out;
  }

  function checkSentence(s, ctx) {
    var f = findKeigo(s).concat(findDates(s), findNegation(s));
    // ほかの項目と同じ範囲に重なる語は出さない（「ご確認ください」は敬語の1件だけ）
    // ただし「ご＋表に無い漢語＋の方・際」は、例が「欠席する人」のように漢語を残すので、語の方も出す（#295。ご欠席の方）
    var taken = f.filter(function (x) { return !onoKeepsKango(x); })
      .map(function (x) { return [x.index, x.index + x.length]; });
    f = f.concat(findVocab(s, ctx).filter(function (x) { return !overlaps(taken, x.index, x.index + x.length); }), findLong(s));
    f.sort(function (a, b) { return a.index - b.index; });
    return f;
  }

  // 文章の頭から順に見て、前の文で説明のかっこを付けた語は、あとの文で当てない（#236）。
  // 当てなかった語は explained に入れて返す（画面で「前の文で説明済み」と軽く出す）
  function checkText(text) {
    var explained = {};
    return splitSentences(text).map(function (sen) {
      var ctx = { explained: explained, skipped: [] };
      var findings = checkSentence(sen.text, ctx);
      var here = explainedIn(sen.text);
      Object.keys(here).forEach(function (k) { explained[k] = true; });
      return { text: sen.text, start: sen.start, findings: findings, explained: ctx.skipped };
    });
  }

  var api = {
    splitSentences: splitSentences,
    checkSentence: checkSentence,
    checkText: checkText,
    warekiToSeireki: warekiToSeireki,
    makeDate: makeDate,
    WEEK: WEEK,
    LONG_LIMIT: LONG_LIMIT,
    VOCAB: VOCAB,
    VOCAB_YOMI: VOCAB_YOMI,
    NONE_MESSAGE: 'この段階で見ている項目（敬語・硬い文末、日付・時刻、長すぎる文、否定を重ねた言い方、カタカナ語・略語・難しい漢語）には当たりませんでした。' +
      '語は言い換え表にある' + VOCAB.length + '語だけを見ています。表に無い語は自分で確かめてください。'
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YasashiiCheck = api;
})(this);
