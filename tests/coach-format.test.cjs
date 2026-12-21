const {test} = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const path = require('node:path')
const {readFileSync} = require('node:fs')

const source = readFileSync(path.join(__dirname, '..', 'coach-format.js'), 'utf8')
const window = {}
vm.runInNewContext(source, {window})
const {format} = window.FitcoreCoach

test('headings, inline emphasis, quotes and line breaks are semantic', () => {
  const input = '# Your plan\r\n## Monday ##\n### Strength\n**Squats** and _lunges_\nRest **when *needed***.\n\n---\n> One step\n> at a time'
  assert.equal(format(input), '<h2>Your plan</h2><h2>Monday</h2><h3>Strength</h3>' +
    '<p><strong>Squats</strong> and <em>lunges</em><br>Rest <strong>when <em>needed</em></strong>.</p>' +
    '<hr><blockquote>One step<br>at a time</blockquote>')
})

test('lists preserve numbers, bullets and inline formatting', () => {
  assert.equal(format('3. **Walk**\n4) Stretch\n- Arms\n* Legs\n+ Core\n• Finish'),
    '<ol start="3"><li><strong>Walk</strong></li><li>Stretch</li></ol>' +
    '<ul><li>Arms</li><li>Legs</li><li>Core</li><li>Finish</li></ul>')
})

test('pipe tables use header cells, alignment and plain labels on mobile', () => {
  const table = format('| **Exercise** | Sets | Reps |\n| :--- | :---: | ---: |\n| **Squat** | 3 | 8 |\n| Step up | 2 | 10 |\nRest between sets.')
  assert.match(table, /^<div class="coach-table"><table><thead><tr>/)
  assert.match(table, /<th scope="col" data-align="left"><strong>Exercise<\/strong><\/th>/)
  assert.match(table, /<td data-label="Exercise" data-align="left"><strong>Squat<\/strong><\/td>/)
  assert.match(table, /<td data-label="Sets" data-align="center">3<\/td>/)
  assert.match(table, /<td data-label="Reps" data-align="right">10<\/td>/)
  assert.equal(table.match(/<tr>/g).length, 3)
  assert.match(table, /<\/tbody><\/table><\/div><p>Rest between sets\.<\/p>$/)
})

test('tables work without outer pipes and keep literal or escaped pipes', () => {
  const html = format('Day | Plan\n--- | ---\nA \\| B | `left|right`\nSu |')
  assert.match(html, /<td data-label="Day">A \| B<\/td>/)
  assert.match(html, /<td data-label="Plan"><code>left\|right<\/code><\/td>/)
  assert.match(html, /<p>Su \|<\/p>$/)
  assert.match(format('| Day | Plan |\n| - | - |\n| Tue | |'), /<td data-label="Plan"><\/td>/)
})

test('fences and inline code preserve all notation without running markup', () => {
  const result = format('```txt\n# See **this**\n<em>Safe</em>\n```\nUse `_key_0`')
  assert.equal(result, '<pre><code># See **this**\n&lt;em&gt;Safe&lt;/em&gt;</code></pre><p>Use <code>_key_0</code></p>')
  assert.equal(format('~~~\n*unfinished'), '<pre><code>*unfinished</code></pre>')
})

test('markup, attribute quotes, links and entity-like strings remain text', () => {
  const html = format('**<img src=x>**\n[guide](https://example.test)\n' +
    '| A" <tag> | B & C |\n| --- | --- |\n| </td> | `<svg>` |\n\n&lt;strong&gt;')
  assert.doesNotMatch(html, /<(?:img|a |svg|tag|script)\b/i)
  assert.match(html, /<strong>&lt;img src=x&gt;<\/strong>/)
  assert.match(html, /<td data-label="A&quot; &lt;tag&gt;">&lt;\/td&gt;<\/td>/)
  assert.match(html, /<td data-label="B &amp; C"><code>&lt;svg&gt;<\/code><\/td>/)
  assert.match(html, /&amp;lt;strong&amp;gt;/)
})

test('plain symbols and malformed markup preserve the original text', () => {
  assert.equal(format('Plan #1 | A_B_C\n5 * 5 = 25\nUnfinished **bold'),
    '<p>Plan #1 | A_B_C<br>5 * 5 = 25<br>Unfinished **bold</p>')
  assert.equal(format('A|B\n---|--|--\n1|2|3'), '<p>A|B<br>---|--|--<br>1|2|3</p>')
  assert.equal(format('\\# One \\*star\\*'), '<p># One *star*</p>')
  assert.equal(format(null), '')
})

test('oversized messages degrade to escaped text and inline nesting is bounded', () => {
  for (const input of ['a'.repeat(60001), 'a\n'.repeat(1024)]) {
    assert.equal(format(input + '<tag>'), '<pre>' + input + '&lt;tag&gt;</pre>')
  }
  const deeplyNested = '*one '.repeat(2000) + 'two* '.repeat(2000)
  assert.ok((format(deeplyNested).match(/<em>/g) || []).length <= 12)
})
