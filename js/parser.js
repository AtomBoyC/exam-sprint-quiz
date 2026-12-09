/**
 * Universal Smart Question Bank Parser & Bank Quality/Deduplication Inspector
 * Supports: .xlsx, .csv/.tsv, .docx, .json, .txt/.md, PDF/Word raw paste, and headerless sparse CSV.
 */
(function (global) {
  'use strict';

  const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  const TYPE_LABELS = {
    single: '单选题',
    multiple: '多选题',
    judge: '判断题',
    fill: '填空题',
    short: '简答题'
  };

  function normalizeText(raw) {
    return String(raw ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/\u3000/g, ' ')
      .replace(/[✓✔☑]/g, '√')
      .replace(/[✕✖✗✘☒]/g, '×')
      .trim();
  }

  function detectTypeFromLabel(label) {
    const s = String(label || '').toLowerCase().trim();
    if (!s) return null;
    if (/多选|不定项|multiple|multi|checkbox/.test(s)) return 'multiple';
    if (/单选|选择|single|choice|radio/.test(s)) return 'single';
    if (/判断|是非|对错|judge|bool|true\/?false|tf/.test(s)) return 'judge';
    if (/填空|完形|fill|blank|cloze/.test(s)) return 'fill';
    if (/简答|问答|论述|名词解释|计算|案例|主观|应用|分析|材料|short|essay|qa|open/.test(s)) return 'short';
    return null;
  }

  function normalizeJudgeAnswer(ans) {
    const s = String(ans || '').trim().toLowerCase();
    if (/^(对|正确|是|√|t|true|yes|y|1|ok)$/.test(s)) return '对';
    if (/^(错|错误|否|×|x|f|false|no|n|0)$/.test(s)) return '错';
    return null;
  }

  function stripOptionPrefix(text, expectedKey) {
    let s = String(text || '').trim();
    if (!s) return '';
    if (expectedKey) {
      const re = new RegExp('^[\\(（\\[]?' + expectedKey + '[\\)）\\]]?\\s*[.、:：\\)）]\\s*', 'i');
      s = s.replace(re, '');
    } else {
      s = s.replace(/^[\(（\[]?[A-H][\)）\]]?\s*[.、:：\)）]\s*/i, '');
    }
    return s.trim();
  }

  function normalizeOptionAnswerLetters(rawAns) {
    const s = String(rawAns || '').toUpperCase();
    const cleaned = s.replace(/[\s,，、;；|/\\.\-（）()【】\[\]]+/g, '');
    if (/^[A-H]{1,8}$/.test(cleaned)) {
      return Array.from(new Set(cleaned.split(''))).sort().join('');
    }
    return null;
  }

  function isJudgeOptions(options) {
    if (!options || options.length !== 2) return false;
    const j0 = normalizeJudgeAnswer(options[0].text);
    const j1 = normalizeJudgeAnswer(options[1].text);
    return Boolean(j0 && j1 && j0 !== j1);
  }

  function extractEmbeddedAnswerFromStem(stem, options, hintType) {
    if (!stem) return { stem, answer: '' };
    const parenRegex = /([（(])([^（）()]{1,18})([）)])/g;
    const matches = [];
    let m;
    while ((m = parenRegex.exec(stem)) !== null) {
      matches.push({
        open: m[1],
        inner: m[2].trim(),
        close: m[3],
        index: m.index,
        end: m.index + m[0].length
      });
    }
    if (matches.length === 0) return { stem, answer: '' };

    const emptyBlankIdx = Math.max(
      stem.lastIndexOf('（）'),
      stem.lastIndexOf('()'),
      stem.search(/[（(]\s+[）)][^（(]*$/)
    );
    const validKeys = new Set((options || []).map((o) => o.key));

    for (let i = matches.length - 1; i >= 0; i--) {
      const item = matches[i];
      if (emptyBlankIdx > item.index) continue;

      const jAns = normalizeJudgeAnswer(item.inner);
      if (jAns && (hintType === 'judge' || (!hintType && options.length === 0 && /[对错正确错误√×是否]/.test(item.inner)))) {
        const isUnambiguous = /[对错正确错误√×是否]/.test(item.inner) || item.end >= stem.length - 2;
        if (isUnambiguous) {
          const newStem = stem.slice(0, item.index) + item.open + '  ' + item.close + stem.slice(item.end);
          return { stem: newStem, answer: jAns, detectedType: 'judge' };
        }
      }

      if (options.length > 0) {
        const letters = normalizeOptionAnswerLetters(item.inner);
        if (letters && letters.split('').every((ch) => validKeys.has(ch))) {
          const newStem = stem.slice(0, item.index) + item.open + '  ' + item.close + stem.slice(item.end);
          return {
            stem: newStem,
            answer: letters,
            detectedType: letters.length > 1 ? 'multiple' : 'single'
          };
        }
      }
    }
    return { stem, answer: '' };
  }

  function finalizeQuestion(q, idx) {
    let stem = normalizeText(q.stem || '');
    const analysis = normalizeText(q.analysis || '');
    const category = normalizeText(q.category || '');
    let type = q.type || null;
    let rawAnswer = normalizeText(q.answer);

    let options = Array.isArray(q.options)
      ? q.options
          .map((opt, i) => {
            if (typeof opt === 'string') {
              const key = OPTION_LETTERS[i] || String(i + 1);
              return { key, text: stripOptionPrefix(opt, key) };
            }
            const key = String(opt.key || OPTION_LETTERS[i] || String(i + 1)).toUpperCase();
            return { key, text: stripOptionPrefix(opt.text || '', key) };
          })
          .filter((o) => o.text !== '')
      : [];

    const seenKeys = new Set();
    options = options.filter((o) => {
      if (seenKeys.has(o.key)) return false;
      seenKeys.add(o.key);
      return true;
    });

    if ((!type || type === 'judge') && isJudgeOptions(options)) {
      const firstIsTrue = normalizeJudgeAnswer(options[0].text) === '对';
      const ansLetters = normalizeOptionAnswerLetters(rawAnswer);
      if (ansLetters === options[0].key) rawAnswer = firstIsTrue ? '对' : '错';
      else if (ansLetters === options[1].key) rawAnswer = firstIsTrue ? '错' : '对';
      type = 'judge';
      options = [
        { key: '对', text: '正确' },
        { key: '错', text: '错误' }
      ];
    }

    if (!rawAnswer && type !== 'fill' && type !== 'short') {
      const extracted = extractEmbeddedAnswerFromStem(stem, options, type);
      if (extracted.answer) {
        stem = extracted.stem;
        rawAnswer = extracted.answer;
        if (extracted.detectedType && !type) type = extracted.detectedType;
      }
    }

    let answer = rawAnswer;
    const judgeNorm = normalizeJudgeAnswer(rawAnswer);

    if (type === 'judge' || (!type && options.length === 0 && /^(对|错|正确|错误|是|否|√|×)$/u.test(rawAnswer))) {
      type = 'judge';
      options = [
        { key: '对', text: '正确' },
        { key: '错', text: '错误' }
      ];
      if (judgeNorm) answer = judgeNorm;
      else if (/^A$/i.test(rawAnswer)) answer = '对';
      else if (/^B$/i.test(rawAnswer)) answer = '错';
    } else if (options.length > 0 && type !== 'fill' && type !== 'short') {
      const letters = normalizeOptionAnswerLetters(rawAnswer);
      if (letters) {
        answer = letters;
        if (!type) type = letters.length > 1 ? 'multiple' : 'single';
      } else if (rawAnswer) {
        const matched = options.find((o) => o.text === rawAnswer);
        if (matched) answer = matched.key;
        if (!type) type = 'single';
      } else if (!type) {
        type = 'single';
      }
    } else if (!type) {
      type = /_{2,}|（\s*）|\(\s*\)|【\s*】/.test(stem) && answer.length <= 80 ? 'fill' : 'short';
    }

    const acceptedAnswers = type === 'fill'
      ? [...new Set((q.acceptedAnswers ?? []).map(normalizeText).filter(Boolean))]
      : null;
    return {
      id: q.id || 'q_' + (idx + 1) + '_' + Math.random().toString(36).slice(2, 7),
      index: idx + 1,
      type: type || 'single',
      stem,
      options,
      answer,
      ...(acceptedAnswers && { acceptedAnswers }),
      analysis,
      category
    };
  }

  function findProtectedMathAndCodeSpans(str) {
    const s = String(str || '');
    const spans = [];
    let i = 0;
    while (i < s.length) {
      if (s.startsWith('```', i)) {
        const end = s.indexOf('```', i + 3);
        if (end !== -1) { spans.push([i, end + 3]); i = end + 3; continue; }
      }
      if (s[i] === '`') {
        const end = s.indexOf('`', i + 1);
        if (end !== -1 && !s.slice(i + 1, end).includes('\n')) { spans.push([i, end + 1]); i = end + 1; continue; }
      }
      if (s[i] === '\\' && (s[i + 1] === '$' || s[i + 1] === '\\')) { i += 2; continue; }
      if (s.startsWith('$$', i)) {
        const end = s.indexOf('$$', i + 2);
        if (end !== -1) { spans.push([i, end + 2]); i = end + 2; continue; }
      }
      if (s.startsWith('\\[', i)) {
        const end = s.indexOf('\\]', i + 2);
        if (end !== -1) { spans.push([i, end + 2]); i = end + 2; continue; }
      }
      if (s.startsWith('\\(', i)) {
        const end = s.indexOf('\\)', i + 2);
        if (end !== -1) { spans.push([i, end + 2]); i = end + 2; continue; }
      }
      if (s[i] === '$') {
        let j = i + 1;
        let found = -1;
        while (j < s.length) {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === '\n' && s[j + 1] === '\n') break;
          if (s[j] === '$' && s[j + 1] !== '$') { found = j; break; }
          j++;
        }
        if (found !== -1 && found > i + 1) { spans.push([i, found + 1]); i = found + 1; continue; }
      }
      i++;
    }
    return spans;
  }

  function isInsideSpans(pos, spans) {
    for (let i = 0; i < spans.length; i++) {
      if (pos >= spans[i][0] && pos < spans[i][1]) return true;
    }
    return false;
  }

  function splitOutsideMathAndCode(str, sepRe) {
    const s = String(str || '');
    const spans = findProtectedMathAndCodeSpans(s);
    const parts = [];
    let last = 0;
    const re = new RegExp(sepRe.source, sepRe.flags.includes('g') ? sepRe.flags : sepRe.flags + 'g');
    let m;
    while ((m = re.exec(s)) !== null) {
      if (!isInsideSpans(m.index, spans)) {
        parts.push(s.slice(last, m.index));
        last = m.index + m[0].length;
      }
    }
    parts.push(s.slice(last));
    return parts;
  }

  function splitInlineOptions(line) {
    const spans = findProtectedMathAndCodeSpans(line);
    const markerRe = /(?:^|[\s\t，。；？！：）)\]])((?:[\(（]([A-H])[\)）]|([A-H])\s*[.、:：\)）]))/g;
    const hits = [];
    let m;
    while ((m = markerRe.exec(line)) !== null) {
      const letter = (m[2] || m[3] || '').toUpperCase();
      const markerStart = m.index + (m[0].length - m[1].length);
      const contentStart = m.index + m[0].length;
      if (!isInsideSpans(markerStart, spans)) {
        hits.push({ letter, markerStart, contentStart });
      }
    }
    if (hits.length === 0) return null;

    const filtered = [];
    for (let i = 0; i < hits.length; i++) {
      const curr = hits[i];
      if (filtered.length === 0) {
        const next = hits[i + 1];
        if (curr.markerStart === 0) filtered.push(curr);
        else if (next && next.letter.charCodeAt(0) === curr.letter.charCodeAt(0) + 1 && curr.letter === 'A') {
          filtered.push(curr);
        }
      } else if (curr.letter.charCodeAt(0) > filtered[filtered.length - 1].letter.charCodeAt(0)) {
        filtered.push(curr);
      }
    }
    if (filtered.length === 0 || (filtered.length === 1 && filtered[0].markerStart > 0)) return null;

    const prefix = line.slice(0, filtered[0].markerStart).trim();
    const options = filtered.map((h, i) => ({
      key: h.letter,
      text: line.slice(h.contentStart, i + 1 < filtered.length ? filtered[i + 1].markerStart : line.length).trim()
    }));
    return { prefix, options };
  }

  function parseCombinedOptions(raw) {
    const text = normalizeText(raw);
    if (!text) return [];
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      const sp = splitInlineOptions(line);
      if (sp && sp.options.length > 0) out.push(...sp.options);
      else if (out.length > 0) out[out.length - 1].text += ' ' + line;
    }
    if (out.length >= 2) return out;
    const parts = splitOutsideMathAndCode(text, /\s*[|｜;；]\s*/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return parts.map((p, i) => ({ key: OPTION_LETTERS[i] || String(i + 1), text: stripOptionPrefix(p) }));
    }
    return [];
  }

  function extractTrailingAnswerKey(text) {
    const lines = text.split('\n');
    let keyHeaderIdx = -1;
    for (let i = lines.length - 1; i >= 3; i--) {
      if (/^(?:【?\s*(?:参考答案|标准答案|答案汇总|答案与解析|参考答案及解析|附[：:]?\s*参考?答案|Answers?)\s*】?[：:\s]*)$/i.test(lines[i].trim())) {
        keyHeaderIdx = i;
        break;
      }
    }
    if (keyHeaderIdx === -1) return { bodyText: text, answerMap: new Map(), analysisMap: new Map() };

    const tailLines = lines.slice(keyHeaderIdx + 1);
    const tailText = tailLines.join('\n').trim();
    if (!tailText) return { bodyText: text, answerMap: new Map(), analysisMap: new Map() };

    const answerMap = new Map();
    const analysisMap = new Map();
    const rangeRe = /(\d+)\s*[-~—–至到]\s*(\d+)\s*[.、:：\s]\s*([A-H\s√×对错TF]+)/gi;
    let rm, rangeFound = false;
    while ((rm = rangeRe.exec(tailText)) !== null) {
      const start = parseInt(rm[1], 10), end = parseInt(rm[2], 10);
      const tokens = rm[3].replace(/\s+/g, '').split('');
      if (end >= start && tokens.length === end - start + 1) {
        rangeFound = true;
        tokens.forEach((tok, k) => answerMap.set(start + k, tok));
      }
    }

    if (!rangeFound || answerMap.size < 2) {
      const compactRe = /(?:^|[\s,，;；])(\d{1,4})\s*[.、:：\)）]\s*([A-H]{1,6}|对|错|正确|错误|√|×|T|F)(?=$|[\s,，;；\n])/gi;
      let cm;
      while ((cm = compactRe.exec(tailText)) !== null) {
        const num = parseInt(cm[1], 10);
        if (!answerMap.has(num)) answerMap.set(num, cm[2].trim());
      }
      for (const line of tailLines) {
        const lm = /^(\d{1,4})\s*[.、:：\)）]\s*(.+)$/.exec(line.trim());
        if (lm) {
          const num = parseInt(lm[1], 10);
          const rest = lm[2].trim();
          const anaMatch = /^(.*?)\s*(?:【?解析】?|分析|解释)[：:]\s*(.+)$/.exec(rest);
          if (anaMatch) {
            if (!answerMap.has(num)) answerMap.set(num, anaMatch[1].trim());
            analysisMap.set(num, anaMatch[2].trim());
          } else if (!answerMap.has(num)) {
            answerMap.set(num, rest);
          }
        }
      }
    }

    if (answerMap.size >= 1) {
      return { bodyText: lines.slice(0, keyHeaderIdx).join('\n'), answerMap, analysisMap };
    }
    return { bodyText: text, answerMap: new Map(), analysisMap: new Map() };
  }

  function getStemFingerprint(stem) {
    return String(stem ?? '').trim();
  }

  function questionIdentity(q) {
    return JSON.stringify([
      q.type, getStemFingerprint(q.stem), q.options.map(o => [o.key, o.text]),
      q.answer, q.acceptedAnswers || [], q.category || '', q.analysis || ''
    ]);
  }

  /**
   * Bank Health & Duplicate Inspector (inspired by serfend/problem-killer)
   */
  function analyzeBankHealth(questions) {
    const fpMap = new Map();
    const missingAnswerIndices = [];
    const invalidOptionIndices = [];

    questions.forEach((q, idx) => {
      const fp = questionIdentity(q);
      if (!fpMap.has(fp)) fpMap.set(fp, []);
      fpMap.get(fp).push(idx);
      if (!q.answer) {
        missingAnswerIndices.push(idx + 1);
      } else if ((q.type === 'single' || q.type === 'multiple') && q.options.length > 0) {
        const validKeys = new Set(q.options.map((o) => o.key.toUpperCase()));
        const ansLetters = normalizeOptionAnswerLetters(q.answer);
        if (!ansLetters || !ansLetters.split('').every((ch) => validKeys.has(ch))) {
          invalidOptionIndices.push(idx + 1);
        }
      }
      if ((q.type === 'single' || q.type === 'multiple') && q.options.length < 2) {
        if (!invalidOptionIndices.includes(idx + 1)) invalidOptionIndices.push(idx + 1);
      }
    });

    const duplicateGroups = [];
    let duplicateExtraCount = 0;
    for (const indices of fpMap.values()) {
      if (indices.length > 1) {
        duplicateGroups.push(indices.map((i) => i + 1));
        duplicateExtraCount += indices.length - 1;
      }
    }

    return {
      total: questions.length,
      duplicateGroups,
      duplicateExtraCount,
      missingAnswerIndices,
      invalidOptionIndices,
      isHealthy:
        duplicateExtraCount === 0 &&
        missingAnswerIndices.length === 0 &&
        invalidOptionIndices.length === 0
    };
  }

  /**
   * Keep the first copy of each identical question, including its study ID.
   */
  function deduplicateQuestions(questions, existing = [], keepQuestion = () => false) {
    const seen = new Set([...existing, ...questions.filter(keepQuestion)].map(questionIdentity));
    const result = [];
    let removedCount = 0;

    for (const q of questions) {
      const dedupeKey = questionIdentity(q);

      if (seen.has(dedupeKey) && !keepQuestion(q)) {
        removedCount++;
      } else {
        const copy = { ...q };
        seen.add(dedupeKey);
        result.push(copy);
      }
    }

    result.forEach((q, idx) => {
      q.index = idx + 1;
    });
    return { questions: result, removedCount };
  }

  function buildParseResult(questions) {
    const counts = { single: 0, multiple: 0, judge: 0, fill: 0, short: 0 };
    for (const q of questions) counts[q.type] = (counts[q.type] || 0) + 1;

    const health = analyzeBankHealth(questions);
    const warnings = [];
    if (questions.length === 0) {
      warnings.push('未能解析出任何题目，请检查格式或手动调整表格列映射');
    } else {
      if (health.missingAnswerIndices.length > 0) {
        warnings.push(`有 ${health.missingAnswerIndices.length} 道题未识别到答案（可在题库管理中筛选补全）`);
      }
      if (health.duplicateExtraCount > 0) {
        warnings.push(`检测到 ${health.duplicateExtraCount} 道疑似重复题目（导入时可勾选自动去重，或在题库体检中清理）`);
      }
    }

    return {
      questions,
      stats: {
        total: questions.length,
        counts,
        missingAnswer: health.missingAnswerIndices.length,
        duplicates: health.duplicateExtraCount
      },
      health,
      warnings
    };
  }

  function parseText(rawInput) {
    const cleaned = normalizeText(rawInput);
    if (!cleaned) return buildParseResult([]);

    const { bodyText, answerMap, analysisMap } = extractTrailingAnswerKey(cleaned);
    const lines = bodyText.split('\n');
    const rawQuestions = [];
    let current = null;
    let state = 'idle';
    let stepNumber = 0;
    let sectionType = null;
    let sectionCategory = '';

    const pushCurrent = () => {
      if (current && current.stem.trim()) rawQuestions.push(current);
      current = null;
      state = 'idle';
      stepNumber = 0;
    };

    const sectionRe = /^(?:#{1,4}\s*)?(?:[一二三四五六七八九十]+[、.．\s]|第[一二三四五六七八九十\d]+[部分章节篇]\s*|Part\s*\d+[:.\s]+|【)(.{1,40})$/i;
    const qStartRe = /^(?:(?:第\s*(\d{1,4})\s*题\s*[.、:：]?)|(?:[\(（【\[](\d{1,4})[\)）】\]]\s*[.、:：]?)|(?:[Qq](\d{1,4})\s*[.、:：\)）])|(?:(\d{1,4})\s*[.、\)）])|(?:(\d{1,4})\s+(?=\S))|(?:(?:【?题目】?|题干|问题|问)[：:]))\s*(.*)$/;
    const answerLineRe = /^(?:【?\s*(?:正确|参考|标准)?答案\s*】?|答|Answer|Ans)\s*[：:=]?\s*(.*)$/i;
    const analysisLineRe = /^(?:【?\s*(?:答案|题目|试题)?(?:解析|分析|解释|详解|点评)\s*】?|Explanation|Analysis)\s*[：:=]?\s*(.*)$/i;
    const categoryLineRe = /^(?:【?\s*(?:章节|分类|知识点|考点|标签)\s*】?|Category|Tag)\s*[：:]\s*(.+)$/i;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || /^[-*_]{3,}$/.test(line)) continue;

      if (sectionRe.test(line) && !/^【\s*(?:答案|解析|单选|多选|判断|填空|简答)/.test(line)) {
        const detected = detectTypeFromLabel(line);
        if ((detected || /^#{1,4}\s/.test(line) || /^[一二三四五六七八九十]+[、.]/.test(line)) && line.length <= 45 && !/[？?]$/.test(line)) {
          pushCurrent();
          if (detected) sectionType = detected;
          sectionCategory = line.replace(/^#{1,4}\s*/, '').replace(/[（(][^）)]*[）)]$/, '').trim();
          continue;
        }
      }

      const anaMatch = analysisLineRe.exec(line);
      if (anaMatch && current) {
        const content = anaMatch[1].trim();
        current.analysis = current.analysis ? current.analysis + '\n' + content : content;
        state = 'analysis';
        stepNumber = /^1[.、)）]/.test(content) ? 1 : 0;
        continue;
      }

      const ansMatch = answerLineRe.exec(line);
      if (ansMatch && current) {
        let rest = ansMatch[1].trim();
        const inlineAna = /^(.*?)\s*(?:【?\s*(?:答案)?(?:解析|分析|解释)\s*】?)\s*[：:]\s*(.+)$/.exec(rest);
        if (inlineAna) {
          rest = inlineAna[1].trim();
          current.analysis = current.analysis ? current.analysis + '\n' + inlineAna[2].trim() : inlineAna[2].trim();
          state = 'analysis';
        } else {
          state = 'answer';
        }
        if (rest) current.answer = current.answer ? current.answer + '\n' + rest : rest;
        stepNumber = /^1[.、)）]/.test(current[state]) ? 1 : 0;
        continue;
      }

      const catMatch = categoryLineRe.exec(line);
      if (catMatch && current) {
        current.category = catMatch[1].trim();
        continue;
      }

      const qMatch = qStartRe.exec(line);
      if (qMatch) {
        const numStr = qMatch[1] || qMatch[2] || qMatch[3] || qMatch[4] || qMatch[5] || null;
        let rest = (qMatch[6] || '').trim();
        const numVal = numStr ? parseInt(numStr, 10) : null;
        // Numbered solution steps often follow an empty 答案/解析 line.
        // A blank line or an explicit “第 N 题” starts the next question.
        if (current && (state === 'answer' || state === 'analysis') && qMatch[4] && lines[i - 1]?.trim()) {
          const startsList = numVal === 1 && (!current[state].trim() || /[：:]$/.test(current[state]));
          if (startsList || (stepNumber > 0 && numVal === stepNumber + 1)) {
            current[state] = [current[state], line].filter(Boolean).join('\n');
            stepNumber = numVal;
            continue;
          }
        }
        const looksLikeYearOrUnit = qMatch[5] && (numVal > 1900 || /^[年个月日天元%％米克秒小时分钟万亿]/.test(rest));
        if (!looksLikeYearOrUnit) {
          pushCurrent();
          let qType = sectionType;
          const tpMatch = /^[【\[\(（]\s*(单选题?|多选题?|不定项选择题?|判断题?|填空题?|简答题?|问答题?|论述题?|名词解释)\s*[】\]\)）]\s*/.exec(rest);
          if (tpMatch) {
            qType = detectTypeFromLabel(tpMatch[1]) || qType;
            rest = rest.slice(tpMatch[0].length).trim();
          }
          current = { origNum: numVal, type: qType, stem: '', options: [], answer: '', analysis: '', category: sectionCategory };
          const inlineOpt = splitInlineOptions(rest);
          if (inlineOpt && inlineOpt.prefix && inlineOpt.options.length >= 2) {
            current.stem = inlineOpt.prefix;
            current.options.push(...inlineOpt.options);
            state = 'options';
          } else {
            current.stem = rest;
            state = 'stem';
          }
          continue;
        }
      }

      if (current && state !== 'analysis') {
        const optSplit = splitInlineOptions(line);
        if (optSplit && optSplit.options.length > 0 && !optSplit.prefix) {
          current.options.push(...optSplit.options);
          state = 'options';
          continue;
        }
      }

      if (!current) {
        current = { origNum: null, type: sectionType, stem: line, options: [], answer: '', analysis: '', category: sectionCategory };
        state = 'stem';
      } else if (state === 'analysis') {
        current.analysis += '\n' + line;
      } else if (state === 'answer') {
        current.answer += '\n' + line;
      } else if (state === 'options' && current.options.length > 0) {
        const prevBlank = i > 0 && !lines[i - 1].trim();
        if (prevBlank && current.options.length >= 2 && (current.answer || /[？?（）()]$/.test(line))) {
          pushCurrent();
          current = { origNum: null, type: sectionType, stem: line, options: [], answer: '', analysis: '', category: sectionCategory };
          state = 'stem';
        } else {
          current.options[current.options.length - 1].text += '\n' + line;
        }
      } else {
        const optSplit = splitInlineOptions(line);
        if (optSplit && optSplit.options.length >= 2) {
          if (optSplit.prefix) current.stem += (current.stem ? '\n' : '') + optSplit.prefix;
          current.options.push(...optSplit.options);
          state = 'options';
        } else {
          current.stem += (current.stem ? '\n' : '') + line;
        }
      }
    }
    pushCurrent();

    if (answerMap.size > 0) {
      rawQuestions.forEach((q, idx) => {
        const k = q.origNum != null && answerMap.has(q.origNum) ? q.origNum : idx + 1;
        if (!q.answer && answerMap.has(k)) q.answer = answerMap.get(k);
        if (!q.analysis && analysisMap.has(k)) q.analysis = analysisMap.get(k);
      });
    }

    return buildParseResult(rawQuestions.map((q, idx) => finalizeQuestion(q, idx)));
  }

  function looksLikeCsvText(rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return false;
    const sample = lines.slice(0, Math.min(lines.length, 15));
    if (sample.filter((l) => /^[A-H]\s*[.、)）:：]/.test(l)).length >= 2) return false;
    if (sample.filter((l) => (l.match(/\t/g) || []).length >= 3).length >= Math.ceil(sample.length * 0.7)) return true;
    if (sample.filter((l) => (l.match(/,/g) || []).length >= 4).length >= Math.ceil(sample.length * 0.7)) return true;
    return false;
  }

  function parseCsvRows(text) {
    const normalized = text.replace(/\r\n?/g, '\n');
    const firstLine = normalized.split('\n').find((l) => l.trim().length > 0) || '';
    const tabCount = (firstLine.match(/\t/g) || []).length;
    const commaCount = (firstLine.match(/,/g) || []).length;
    const semiCount = (firstLine.match(/;/g) || []).length;
    let delimiter = ',';
    if (tabCount > commaCount && tabCount >= 2) delimiter = '\t';
    else if (semiCount > commaCount && semiCount >= 2 && commaCount === 0) delimiter = ';';

    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i];
      if (inQuotes) {
        if (ch === '"') {
          if (normalized[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += ch;
      } else if (ch === '"' && field === '') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n') {
        row.push(field.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    row.push(field.trim());
    if (row.some((c) => c !== '')) rows.push(row);

    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    for (const r of rows) while (r.length < maxCols) r.push('');
    return rows;
  }

  function autoDetectTableMapping(rows) {
    if (!rows || rows.length === 0) return { headerRowIndex: -1, headers: [], mapping: {} };

    const matchers = {
      type: /^(题型|题目类型|类型|试题类型|type|qtype|question\s*type)$/i,
      stem: /^(题目|题干|试题|题面|问题|题目内容|试题内容|内容|question|stem|title|content|problem)$/i,
      optionsCombined: /^(选项|所有选项|备选项|候选答案|options|choices)$/i,
      answer: /^(答案|正确答案|参考答案|标准答案|answer|ans|correct|correct\s*answer|key|right\s*answer)$/i,
      analysis: /^(解析|答案解析|题目解析|试题解析|分析|解释|详解|说明|备注|analysis|explanation|explain|note|rationale)$/i,
      category: /^(章节|分类|科目|模块|知识点|考点|标签|难度|来源|category|chapter|tag|topic|subject)$/i
    };
    const optMatchers = OPTION_LETTERS.map((letter) => ({
      letter,
      re: new RegExp('^(?:选项\\s*' + letter + '|备选\\s*' + letter + '|option\\s*' + letter + '|choice\\s*' + letter + '|' + letter + '选项|' + letter + ')$', 'i')
    }));

    let bestRowIdx = -1, bestScore = 0, bestMap = null;
    for (let r = 0; r < Math.min(rows.length, 6); r++) {
      let score = 0;
      const map = { type: -1, stem: -1, optionsCombined: -1, options: {}, answer: -1, analysis: -1, category: -1 };
      rows[r].forEach((rawCell, idx) => {
        const cell = String(rawCell || '').replace(/[（(【\[][^）)\]】]*[）)\]】]/g, '').replace(/\s+/g, ' ').trim();
        if (!cell) return;
        for (const om of optMatchers) {
          if (om.re.test(cell) && map.options[om.letter] === undefined) {
            map.options[om.letter] = idx;
            score += 2;
            return;
          }
        }
        for (const key of Object.keys(matchers)) {
          if (matchers[key].test(cell) && map[key] === -1) {
            map[key] = idx;
            score += key === 'stem' || key === 'answer' ? 4 : 2;
            return;
          }
        }
      });
      if (score > bestScore) { bestScore = score; bestRowIdx = r; bestMap = map; }
    }

    if (bestScore < 4 || !bestMap || bestMap.stem === -1) {
      const colCount = rows[0].length;
      const headers = Array.from({ length: colCount }, (_, i) => '第 ' + (i + 1) + ' 列');
      const guessed = { type: -1, stem: 0, optionsCombined: -1, options: {}, answer: -1, analysis: -1, category: -1 };
      const sampleRows = rows.slice(0, Math.min(rows.length, 60));
      const nonEmpty = Array(colCount).fill(0);
      const sumLens = Array(colCount).fill(0);
      const ansHits = Array(colCount).fill(0);
      const typeHits = Array(colCount).fill(0);
      const indexHits = Array(colCount).fill(0);
      const distinctSets = Array.from({ length: colCount }, () => new Set());

      for (const r of sampleRows) {
        for (let c = 0; c < colCount; c++) {
          const val = (r[c] || '').trim();
          if (!val) continue;
          nonEmpty[c]++;
          sumLens[c] += val.length;
          distinctSets[c].add(val);
          if (/^(?:[A-H]{1,6}|对|错|正确|错误|√|×|T|F)$/i.test(val)) ansHits[c]++;
          if (detectTypeFromLabel(val) && val.length <= 8) typeHits[c]++;
          if (/^\d{1,5}$/.test(val)) indexHits[c]++;
        }
      }

      const avgLens = nonEmpty.map((n, c) => (n > 0 ? sumLens[c] / n : 0));
      const isMostlyEmpty = (c) => nonEmpty[c] / sampleRows.length < 0.08;
      const isIndexCol = (c) => nonEmpty[c] > 0 && indexHits[c] >= nonEmpty[c] * 0.8;

      let bestAnsCol = -1, bestAnsCount = 0;
      for (let c = 0; c < colCount; c++) {
        if (isMostlyEmpty(c) || isIndexCol(c)) continue;
        if (ansHits[c] > bestAnsCount && ansHits[c] >= nonEmpty[c] * 0.5) {
          bestAnsCount = ansHits[c];
          bestAnsCol = c;
        }
      }
      if (bestAnsCol !== -1) guessed.answer = bestAnsCol;

      for (let c = 0; c < colCount; c++) {
        if (c === guessed.answer || isMostlyEmpty(c) || isIndexCol(c)) continue;
        if (typeHits[c] >= Math.max(2, nonEmpty[c] * 0.5)) { guessed.type = c; break; }
      }

      let bestStemCol = -1, bestStemScore = -1;
      for (let c = 0; c < colCount; c++) {
        if (c === guessed.answer || c === guessed.type || isMostlyEmpty(c) || isIndexCol(c)) continue;
        if (guessed.answer !== -1 && c > guessed.answer && bestStemCol !== -1) continue;
        const distinctRatio = nonEmpty[c] > 0 ? distinctSets[c].size / nonEmpty[c] : 0;
        const stemScore = avgLens[c] * (0.4 + 0.6 * distinctRatio) * (c <= 2 ? 1.25 : 1);
        if (stemScore > bestStemScore) { bestStemScore = stemScore; bestStemCol = c; }
      }
      guessed.stem = bestStemCol !== -1 ? bestStemCol : 0;

      let optIdx = 0;
      const optEnd = guessed.answer !== -1 ? guessed.answer : colCount;
      for (let c = guessed.stem + 1; c < optEnd; c++) {
        if (c === guessed.type || isMostlyEmpty(c)) continue;
        if (optIdx < OPTION_LETTERS.length) guessed.options[OPTION_LETTERS[optIdx++]] = c;
      }

      if (guessed.answer !== -1) {
        for (let c = guessed.answer + 1; c < colCount; c++) {
          if (c === guessed.type || isMostlyEmpty(c) || isIndexCol(c)) continue;
          const distinctRatio = nonEmpty[c] > 0 ? distinctSets[c].size / nonEmpty[c] : 1;
          const looksChapter = Array.from(distinctSets[c]).some((v) =>
            /^(?:[一二三四五六七八九十]+[、.]|第[一二三四五六七八九十\d]+[章节部分])/.test(v)
          );
          if (guessed.category === -1 && (looksChapter || (sampleRows.length >= 4 && distinctRatio <= 0.45))) {
            guessed.category = c;
          } else if (guessed.analysis === -1) {
            guessed.analysis = c;
          }
        }
      }
      return { headerRowIndex: -1, headers, mapping: guessed };
    }

    const headers = rows[bestRowIdx].map((h, i) => h || '第 ' + (i + 1) + ' 列');
    return { headerRowIndex: bestRowIdx, headers, mapping: bestMap };
  }

  function parseTableWithMapping(rows, mapping, headerRowIndex) {
    const startRow = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;
    const rawQuestions = [];

    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r];
      let stemText = mapping.stem >= 0 ? (row[mapping.stem] || '').trim() : '';
      if (!stemText) continue;

      const type = detectTypeFromLabel(mapping.type >= 0 ? row[mapping.type] : '');
      let options = [];

      for (const letter of OPTION_LETTERS) {
        const col = mapping.options && mapping.options[letter];
        if (col !== undefined && col >= 0) {
          const val = (row[col] || '').trim();
          if (val) options.push({ key: letter, text: val });
        }
      }
      if (options.length === 0 && mapping.optionsCombined >= 0) {
        options = parseCombinedOptions(row[mapping.optionsCombined] || '');
      }
      if (options.length === 0 && stemText.includes('\n')) {
        const extractedOpts = [], stemLines = [];
        for (const ln of stemText.split('\n')) {
          const sp = splitInlineOptions(ln.trim());
          if (sp && sp.options.length > 0 && !sp.prefix) extractedOpts.push(...sp.options);
          else stemLines.push(ln);
        }
        if (extractedOpts.length >= 2) {
          options = extractedOpts;
          stemText = stemLines.join('\n').trim();
        }
      }

      rawQuestions.push({
        type,
        stem: stemText,
        options,
        answer: mapping.answer >= 0 ? (row[mapping.answer] || '').trim() : '',
        analysis: mapping.analysis >= 0 ? (row[mapping.analysis] || '').trim() : '',
        category: mapping.category >= 0 ? (row[mapping.category] || '').trim() : ''
      });
    }
    return buildParseResult(rawQuestions.map((q, idx) => finalizeQuestion(q, idx)));
  }

  function parseJson(rawText) {
    let data;
    try {
      data = JSON.parse(rawText);
    } catch (e) {
      throw new Error('JSON 解析失败：' + e.message);
    }

    let list = Array.isArray(data)
      ? data
      : data && (data.questions || data.list || data.data || data.items || data.problems || data.bank);
    if (!Array.isArray(list) && data && typeof data === 'object') {
      const vals = Object.values(data).filter((v) => Array.isArray(v));
      if (vals.length > 0) list = vals.flat();
    }
    if (!Array.isArray(list)) throw new Error('JSON 中未找到题目数组');

    const rawQuestions = list
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const stem = item.stem || item.question || item.title || item.content || item['题目'] || item['题干'] || '';
        if (!String(stem).trim()) return null;

        let options = [];
        const rawOpts = item.options || item.choices || item['选项'];
        if (Array.isArray(rawOpts)) {
          options = rawOpts.map((o, i) =>
            typeof o === 'string'
              ? { key: OPTION_LETTERS[i] || String(i + 1), text: o }
              : { key: o.key || o.label || OPTION_LETTERS[i] || String(i + 1), text: o.text || o.content || o.value || '' }
          );
        } else if (rawOpts && typeof rawOpts === 'object') {
          for (const [k, v] of Object.entries(rawOpts)) {
            if (v != null && String(v).trim() !== '') options.push({ key: k.toUpperCase(), text: String(v) });
          }
        } else if (typeof rawOpts === 'string') {
          options = parseCombinedOptions(rawOpts);
        } else {
          for (const letter of OPTION_LETTERS) {
            const val = item[letter] ?? item[letter.toLowerCase()] ?? item['option' + letter] ?? item['选项' + letter];
            if (val != null && String(val).trim() !== '') options.push({ key: letter, text: String(val) });
          }
        }

        const type = detectTypeFromLabel(item.type || item.qtype || item['题型']);
        let answer = item.answer ?? item.ans ?? item.correctAnswer ?? item['答案'] ?? item['正确答案'] ?? '';
        let acceptedAnswers = item.acceptedAnswers;
        if (Array.isArray(answer) && type === 'fill') {
          acceptedAnswers = answer.slice(1);
          answer = answer[0] ?? '';
        } else if (Array.isArray(answer)) answer = answer.join('');
        else if (typeof answer === 'boolean') answer = answer ? '对' : '错';

        return {
          id: item.id,
          type,
          acceptedAnswers: Array.isArray(acceptedAnswers) ? acceptedAnswers :
            (type === 'fill' && item.id && item.index ? fillAlternatives({ answer }) : undefined),
          stem: String(stem),
          options,
          answer: String(answer),
          analysis: String(item.analysis || item.explanation || item['解析'] || ''),
          category: String(item.category || item.chapter || item['章节'] || item['分类'] || '')
        };
      })
      .filter(Boolean);

    return buildParseResult(rawQuestions.map((q, idx) => finalizeQuestion(q, idx)));
  }

  async function parseUploadedFile(file) {
    const name = file.name || '未命名题库';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const baseName = name.replace(/\.[^.]+$/, '');
    const buf = await file.arrayBuffer();

    if (ext === 'json') {
      const text = global.OfflineDocReader.decodeSmartText(buf);
      return { kind: 'direct', bankName: baseName, ...parseJson(text) };
    }
    if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
      const text = global.OfflineDocReader.decodeSmartText(buf);
      if (looksLikeCsvText(text)) {
        const rows = parseCsvRows(text);
        const det = autoDetectTableMapping(rows);
        return { kind: 'table', bankName: baseName, sheets: [{ name: '文本表格', rows }], activeSheetIndex: 0, ...det, ...parseTableWithMapping(rows, det.mapping, det.headerRowIndex) };
      }
      return { kind: 'direct', bankName: baseName, ...parseText(text) };
    }
    if (ext === 'csv' || ext === 'tsv') {
      const rows = parseCsvRows(global.OfflineDocReader.decodeSmartText(buf));
      const det = autoDetectTableMapping(rows);
      return { kind: 'table', bankName: baseName, sheets: [{ name: 'CSV 表格', rows }], activeSheetIndex: 0, ...det, ...parseTableWithMapping(rows, det.mapping, det.headerRowIndex) };
    }
    if (ext === 'xlsx') {
      const { sheets } = await global.OfflineDocReader.parseXlsx(buf);
      let activeIdx = sheets.findIndex((s) => s.rows.length > 0);
      if (activeIdx === -1) activeIdx = 0;
      const rows = sheets[activeIdx].rows;
      const det = autoDetectTableMapping(rows);
      return { kind: 'table', bankName: baseName, sheets, activeSheetIndex: activeIdx, ...det, ...parseTableWithMapping(rows, det.mapping, det.headerRowIndex) };
    }
    if (ext === 'docx') {
      const { blocks, warnings } = await global.OfflineDocReader.parseDocx(buf);
      const questions = [];
      for (const block of blocks) {
        if (block.kind === 'text') {
          questions.push(...parseText(block.lines.join('\n')).questions);
        } else if (block.rows.some(row => row.length >= 2)) {
          const det = autoDetectTableMapping(block.rows);
          const parsed = parseTableWithMapping(block.rows, det.mapping, det.headerRowIndex);
          if (blocks.length === 1) {
            return { kind: 'table', bankName: baseName, sheets: [{ name: 'Word 表格', rows: block.rows }],
              activeSheetIndex: 0, ...det, ...parsed, sourceWarnings: warnings };
          }
          questions.push(...parsed.questions);
        } else {
          questions.push(...parseText(block.rows.flat().join('\n')).questions);
        }
      }
      questions.forEach((q, i) => { q.index = i + 1; });
      return { kind: 'direct', bankName: baseName, ...buildParseResult(questions), sourceWarnings: warnings };
    }
    if (ext === 'xls' || ext === 'doc') {
      throw new Error(`暂不支持旧版二进制 .${ext}，请用 Office / WPS / Numbers 另存为 .${ext}x 或 .csv 后上传`);
    }
    if (ext === 'pdf') {
      throw new Error('PDF 建议直接打开全选复制文字 (Cmd+A / Ctrl+A)，粘贴到右侧「智能文本粘贴」框中 3 秒精准识别！');
    }
    return { kind: 'direct', bankName: baseName, ...parseText(global.OfflineDocReader.decodeSmartText(buf)) };
  }

  function checkAnswer(question, userAnswer) {
    if (!question.answer) return { isCorrect: null, noKey: true };
    if (question.type === 'single' || question.type === 'multiple') {
      const expected = normalizeOptionAnswerLetters(question.answer) || question.answer.trim().toUpperCase();
      const given = normalizeOptionAnswerLetters(userAnswer) || String(userAnswer || '').trim().toUpperCase();
      return { isCorrect: expected === given, expected, given };
    }
    if (question.type === 'judge') {
      const expected = normalizeJudgeAnswer(question.answer) || question.answer.trim();
      const given = normalizeJudgeAnswer(userAnswer) || String(userAnswer || '').trim();
      return { isCorrect: expected === given, expected, given };
    }
    if (question.type === 'fill') {
      const norm = s => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
      const given = norm(userAnswer);
      const candidates = [question.answer, ...fillAlternatives(question)];
      if (given && candidates.some(c => norm(c) === given)) {
        return { isCorrect: true, expected: question.answer, given: userAnswer };
      }
      const hasMathSyntax = s => /[$\\^_⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉π∞√]/.test(String(s ?? ''));
      if (given && (hasMathSyntax(userAnswer) || candidates.some(hasMathSyntax))) {
        const givenForms = buildMathFillForms(userAnswer);
        const matched =
          givenForms.length > 0 &&
          candidates.some(cand => {
            const cForms = buildMathFillForms(cand);
            return cForms.some(cf => givenForms.includes(cf));
          });
        return { isCorrect: matched, expected: question.answer, given: userAnswer };
      }
      return { isCorrect: false, expected: question.answer, given: userAnswer };
    }
    return { isCorrect: null, selfGrade: true, expected: question.answer, given: userAnswer };
  }

  function buildMathFillForms(raw) {
    const supMap = { '⁰': '^0', '¹': '^1', '²': '^2', '³': '^3', '⁴': '^4', '⁵': '^5', '⁶': '^6', '⁷': '^7', '⁸': '^8', '⁹': '^9', '⁺': '^+', '⁻': '^-' };
    const subMap = { '₀': '_0', '₁': '_1', '₂': '_2', '₃': '_3', '₄': '_4', '₅': '_5', '₆': '_6', '₇': '_7', '₈': '_8', '₉': '_9' };
    const s0 = String(raw ?? '').normalize('NFC').trim();
    if (!s0) return [];
    const forms = new Set([s0.replace(/\s+/g, ' ')]);

    let m = s0
      .replace(/^\$\$|\$\$$/g, '')
      .replace(/^\$|\$$/g, '')
      .replace(/^\\\(|\\\)$/g, '')
      .replace(/^\\\[|\\\]$/g, '')
      .trim();
    m = m.replace(/\$([^$]+)\$/g, '$1');
    m = m.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, ch => supMap[ch] || ch);
    m = m.replace(/[₀₁₂₃₄₅₆₇₈₉]/g, ch => subMap[ch] || ch);
    m = m
      .replace(/[−–—]/g, '-')
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/π/g, 'pi')
      .replace(/∞/g, 'inf')
      .replace(/√\s*\(([^()]+)\)/g, 'sqrt($1)')
      .replace(/√\s*([a-zA-Z0-9]+)/g, 'sqrt($1)');
    m = m
      .replace(/\\(?:displaystyle|textstyle|scriptstyle|left|right|quad|qquad)\b/g, '')
      .replace(/\\[,;!]/g, '')
      .replace(/\\(?:mathrm|mathbf|mathit|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\(?:dfrac|tfrac)\b/g, '\\frac')
      .replace(/\\pi\b/g, 'pi')
      .replace(/\\infty\b/g, 'inf')
      .replace(/\\(?:cdot|times)\b/g, '*')
      .replace(/\\(?:ln|log|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan)\b/g, w => w.slice(1));

    for (let pass = 0; pass < 4; pass++) {
      m = m.replace(/\\sqrt\s*\{([^{}]+)\}/g, 'sqrt($1)');
      m = m.replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_, a, b) => {
        const ca = a.trim(), cb = b.trim();
        const simpleA = /^[+-]?[a-zA-Z0-9^_.]+$/.test(ca);
        const simpleB = /^[a-zA-Z0-9^_.]+$/.test(cb);
        return (simpleA ? ca : `(${ca})`) + '/' + (simpleB ? cb : `(${cb})`);
      });
    }
    for (let pass = 0; pass < 3; pass++) {
      m = m.replace(/\{([^{}]+)\}/g, (_, inner) => (/^[+-]?[a-zA-Z0-9.]+$/.test(inner.trim()) ? inner.trim() : `(${inner.trim()})`));
    }
    // Collapse whitespace except between two bare digits (so "1 2" never collapses to "12")
    const compact = m.replace(/(\d)\s+(\d)/g, '$1\u0000$2').replace(/\s+/g, '').replace(/\u0000/g, ' ');
    if (compact) {
      forms.add(compact);
      forms.add(compact.replace(/^\(([+-]?[a-zA-Z0-9^_.]+)\)\//, '$1/'));
    }
    return Array.from(forms);
  }

  function fillAlternatives(question) {
    if (Array.isArray(question.acceptedAnswers)) return question.acceptedAnswers;
    // Older banks used | between textual aliases. Preserve formulas and absolute values.
    const parts = String(question.answer ?? '').split(/[|｜]/).map(s => s.trim());
    return parts.length > 1 && parts.every(s => /^[\p{L}\p{N}]+$/u.test(s)) ? parts : [];
  }

  global.QuestionParser = {
    OPTION_LETTERS,
    TYPE_LABELS,
    parseText,
    parseJson,
    parseCsvRows,
    looksLikeCsvText,
    autoDetectTableMapping,
    parseTableWithMapping,
    parseUploadedFile,
    finalizeQuestion,
    checkAnswer,
    fillAlternatives,
    analyzeBankHealth,
    deduplicateQuestions,
    getStemFingerprint,
    normalizeJudgeAnswer,
    normalizeOptionAnswerLetters,
    splitOutsideMathAndCode
  };
})(typeof window !== 'undefined' ? window : globalThis);
