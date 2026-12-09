const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
require('../js/parser.js');
require('../js/srs-merge.js');
const parser = global.QuestionParser;
const srs = global.SrsAndMerge;

test('the sample CSV retains its six questions and declared question types', () => {
  const rows = parser.parseCsvRows(fs.readFileSync(path.join(root, '示例题库/示例题库.csv'), 'utf8'));
  const { mapping, headerRowIndex } = parser.autoDetectTableMapping(rows);
  const { questions } = parser.parseTableWithMapping(rows, mapping, headerRowIndex);
  assert.deepEqual(questions.map(q => q.type), ['single', 'single', 'multiple', 'judge', 'fill', 'short']);
  assert.equal(parser.checkAnswer(questions[0], 'C').isCorrect, true);
});

test('explicit types and literal mathematical notation survive import and grading', () => {
  for (const [answer, incorrect] of [[0, '错'], [1, '对'], ['|x|', 'x'], ['O(n)', 'o(n)'], ['1.2', '1 2'], ['P(A|B)', 'B)']]) {
    const { questions: [q] } = parser.parseJson(JSON.stringify([{ type: 'fill', stem: '写出结果', answer }]));
    assert.equal(q.type, 'fill');
    assert.equal(parser.checkAnswer(q, String(answer)).isCorrect, true);
    assert.equal(parser.checkAnswer(q, incorrect).isCorrect, false);
  }
  const q = parser.finalizeQuestion({ type: 'fill', stem: '求 f(0)', answer: '' }, 0);
  assert.equal(q.stem, '求 f(0)');
  assert.equal(q.answer, '');
  const binary = parser.finalizeQuestion({ type: 'single', stem: '选择位值', options: ['0', '1'], answer: 'B' }, 0);
  assert.equal(binary.type, 'single');
});

test('explicit alternatives round trip; legacy textual aliases and old absolute values still work', () => {
  const source = [{ type: 'fill', stem: '写出结果', answer: ['1/2', '0.5', '|x|'] }];
  const q = parser.parseJson(JSON.stringify(source)).questions[0];
  const restored = parser.parseJson(JSON.stringify({ questions: [q] })).questions[0];
  assert.deepEqual(restored.acceptedAnswers, ['0.5', '|x|']);
  assert.equal(parser.checkAnswer(restored, '0.5').isCorrect, true);
  assert.equal(parser.checkAnswer(restored, 'x').isCorrect, false);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: 'DNS|域名系统' }, '域名系统').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '|x|' }, 'x').isCorrect, false);
});

test('deduplication includes options, mathematical punctuation, case and analysis', () => {
  const q = parser.finalizeQuestion({ type: 'single', stem: '关于栈的说法', options: ['先进先出', '后进先出'], answer: 'B' }, 0);
  const other = parser.finalizeQuestion({ ...q, options: ['允许随机删除', '只能在栈顶操作'] }, 1);
  assert.equal(parser.analyzeBankHealth([q, other]).duplicateExtraCount, 0);
  assert.equal(parser.deduplicateQuestions([q, other, { ...q }]).questions.length, 2);
  assert.equal(parser.deduplicateQuestions([other, q], [q]).questions.length, 1);
  assert.equal(parser.deduplicateQuestions([q, { ...q, analysis: '另一种详解' }]).questions.length, 2);
  assert.equal(parser.deduplicateQuestions(['f(-x)', 'f(x)', 'F(x)'].map(stem => ({ ...q, stem }))).questions.length, 3);
  const studied = { ...q, id: 'studied' };
  assert.deepEqual(parser.deduplicateQuestions([q, studied], [], item => item.id === 'studied').questions.map(item => item.id), ['studied']);
});

test('numbered steps stay inside the answer and the next question starts normally', () => {
  for (const start of ['答案：\n1. 发送 SYN', '答案：1. 发送 SYN']) {
    const { questions } = parser.parseText(['一、简答题', '1. 描述 TCP 握手。', start, '2. 返回 SYN+ACK', '3. 发送 ACK', '', '2. 为什么需要握手？', '答案：建立连接。'].join('\n'));
    assert.equal(questions.length, 2);
    assert.match(questions[0].answer, /3\. 发送 ACK/);
    assert.match(questions[1].stem, /为什么/);
  }
});

test('mastery in sprint mode still allows scheduled review, including for old records', () => {
  const record = { ...srs.createEmptyRecord(), attempts: 1, mastered: true };
  srs.updateSrsSchedule(record, true, 100);
  assert.equal(srs.isQuestionDue(record, 101), false);
  assert.equal(srs.isQuestionDue(record, 100 + srs.DAY_MS), true);
  assert.equal(srs.getRetentionStage(record, 100 + srs.DAY_MS), 'due');
});

test('newer corrections, notes and valid snapshot structure survive merging', () => {
  const old = { ...srs.createEmptyRecord(), attempts: 1, wrong: 1, note: '笔记', updatedAt: 1 };
  const fixed = { ...old, correct: 1, wrong: 0, note: '', updatedAt: 2 };
  assert.deepEqual(srs.mergeQuestionRecord(old, fixed), fixed);
  assert.throws(() => srs.validateSnapshot({ banks: [{ id: 'old', name: '无题目列表' }] }), /备份/);
  assert.doesNotThrow(() => srs.validateSnapshot({ version: 3, banks: [], recordsByBank: {}, examHistory: [] }));
});

function openWindow(localStorage) {
  const window = vm.createContext({ localStorage });
  for (const file of ['srs-merge.js', 'storage.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8'), window);
  }
  return window.QuizStorage;
}

function memoryStorage() {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
}

test('two windows can add different banks; stale edits to the same bank fail atomically', async () => {
  const storage = memoryStorage();
  const a = openWindow(storage), b = openWindow(storage);
  await Promise.all([a.loadAll(), b.loadAll()]);
  const math = { id: 'm', name: '数学' }, cs = { id: 'c', name: '408' };
  await a.saveBanks([math]);
  await b.saveBanks([cs]);
  let stored = await a.loadAll();
  assert.deepEqual(Array.from(stored.banks, x => x.id).sort(), ['c', 'm']);
  await b.loadAll();
  await a.saveBanks([{ ...cs, name: '计组' }, math]);
  await assert.rejects(b.saveState({ activeBankId: 'other', banks: [{ ...cs, name: '计网' }, math] }), /另一个窗口/);
  stored = await a.loadAll();
  assert.equal(stored.activeBankId, null);
  assert.equal(stored.banks.find(x => x.id === 'c').name, '计组');
});

test('older fallback data is readable and a failed write can be retried without damage', async () => {
  const storage = memoryStorage();
  storage.setItem('examsprint_v1_banks', JSON.stringify([{ id: 'old' }]));
  const app = openWindow(storage);
  assert.equal((await app.loadAll()).banks[0].id, 'old');
  const setItem = storage.setItem;
  storage.setItem = () => { throw new Error('存储空间已满'); };
  await assert.rejects(app.saveBanks([{ id: 'new' }]), /存储空间已满/);
  assert.equal((await app.loadAll()).banks[0].id, 'old');
  storage.setItem = setItem;
  await app.saveBanks([{ id: 'new' }]);
  assert.equal((await app.loadAll()).banks[0].id, 'new');
});

test('LaTeX fill answers match plain-text equivalents while preserving case and absolute values', () => {
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$e^2$' }, 'e^2').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$e^2$' }, 'e²').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$e^2$' }, '$e^2$').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$e^2$' }, 'e^3').isCorrect, false);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$\\frac{1}{6}$' }, '1/6').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$-\\frac{\\pi}{4}$' }, '-pi/4').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$-\\frac{\\pi}{4}$' }, '-π/4').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$|x-1|$' }, '|x-1|').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$|x-1|$' }, 'x-1').isCorrect, false);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$O(n\\log n)$' }, 'O(n log n)').isCorrect, true);
  assert.equal(parser.checkAnswer({ type: 'fill', answer: '$O(n\\log n)$' }, 'o(n log n)').isCorrect, false);
});

test('offline KaTeX bundle renders inline/display math and protects fenced code and XSS', () => {
  const katex = require('../vendor/katex/katex.min.js');
  const appSrc = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  const start = appSrc.indexOf('function escapeHtml(str)');
  const end = appSrc.indexOf('function showToast(msg');
  const ctx = vm.createContext({ window: { katex }, QuestionParser: parser });
  ctx.katex = katex;
  vm.runInContext(appSrc.slice(start, end), ctx);

  const html = ctx.renderMathText('求 $\\displaystyle \\lim_{x\\to 0} \\frac{\\sin x}{x} = 1$ <img src=x onerror=1>');
  assert.match(html, /katex-html/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);

  const codeHtml = ctx.renderMathText('代码：\n```cpp\nvector<int> a; int $x = 1;\n```\n复杂度 $O(n)$');
  assert.match(codeHtml, /<pre class="q-code-block"><code>vector&lt;int&gt; a; int \$x = 1;<\/code><\/pre>/);
  assert.match(codeHtml, /katex-html/);

  const currency = ctx.renderMathText('Cost is $100 and $200.');
  assert.doesNotMatch(currency, /katex/);
});
