// Fitcore Coach uses a small, text-only subset of Markdown. The tags below
// are fixed. Model output never supplies HTML, links, images or styles.
(() => {
'use strict'
const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}
const escape = text => text.replace(/[&<>"']/g, char => entities[char])

function inline(text) {
  const parts = [], open = []
  let start = 0
  // Pair emphasis as we go. Unmatched delimiters remain plain text.
  for (const {0: token, index} of text.matchAll(/\\[\\`*_|#>+-]|`[^`]+`|\*+|_+/g)) {
    parts.push(escape(text.slice(start, index)))
    start = index + token.length
    const char = token[0]
    if (char === '\\') {
      parts.push(escape(token[1]))
    } else if (char === '`') {
      parts.push('<code>' + escape(token.slice(1, -1)) + '</code>')
    } else if (token.length > 3) {
      parts.push(token)
    } else {
      const before = text[index - 1] || ' ', after = text[start] || ' '
      let n = token.length
      if (/\S/.test(before) && !(char === '_' && /\w/.test(after))) {
        while (open.length && open.at(-1).char === char && open.at(-1).size <= n) {
          const {size, offset} = open.pop()
          const tag = size === 2 ? 'strong' : 'em'
          parts[offset] = '<' + tag + '>'
          parts.push('</' + tag + '>')
          n -= size
        }
      }
      if (open.length < 12 && /\S/.test(after) && !(char === '_' && /\w/.test(before))) {
        while (n) {
          const size = Math.min(n, 2)
          open.push({char, size, offset:parts.length})
          parts.push(char.repeat(size))
          n -= size
        }
      } else parts.push(char.repeat(n))
    }
  }
  parts.push(escape(text.slice(start)))
  return parts.join('')
}

function cells(line) {
  const text = line.trim()
  if (!text.includes('|')) return null
  const row = []
  let start = 0
  // Pipes inside inline code and escaped pipes belong to the cell.
  for (const {0: token, index} of text.matchAll(/\\.|`[^`]+`|\|/g)) {
    if (token !== '|') continue
    if (index) row.push(text.slice(start, index).trim())
    start = index + 1
  }
  if (!start) return null
  if (start < text.length) row.push(text.slice(start).trim())
  return row
}

function tableAt(lines, i) {
  if (!lines[i].includes('|') || !lines[i+1]?.includes('|')) return null
  const rules = cells(lines[i+1])
  if (!rules?.length || rules.length > 24 || !rules.every(rule => /^:?-+:?$/.test(rule))) return null
  const header = cells(lines[i])
  if (header?.length !== rules.length || !header.some(Boolean)) return null

  const alignment = rules.map(rule => {
    if (rule.endsWith(':')) return rule.startsWith(':') ? ' data-align="center"' : ' data-align="right"'
    return rule.startsWith(':') ? ' data-align="left"' : ''
  })
  const titles = header.map(inline)
  // Repeated labels let narrow screens display a row as labelled fields.
  const labels = titles.map((title, n) => {
    const label = title.replace(/<\/?(?:code|strong|em)>/g, '')
    return label && label.length <= 120 ? label : 'Column ' + (n + 1)
  })
  const head = titles.map((title, n) => `<th scope="col"${alignment[n]}>${title}</th>`).join('')
  const rows = []
  i += 2
  while (i < lines.length) {
    const row = cells(lines[i])
    if (row?.length !== header.length) break
    const fields = row.map((value, n) =>
      `<td data-label="${labels[n]}"${alignment[n]}>${inline(value)}</td>`
    )
    rows.push('<tr>' + fields.join('') + '</tr>')
    i++
  }
  return {next:i, html:'<div class="coach-table"><table><thead><tr>' + head +
    '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>'}
}

const item = /^(?:[-+*•]|(\d{1,6})[.)])\s+(.+)$/
function format(value) {
  const text = String(value ?? '').replace(/\r\n?|[\u2028\u2029]/g, '\n')
  // Bound the markup expansion of unexpectedly large history records.
  if (text.length > 60000) return '<pre>' + escape(text) + '</pre>'
  const lines = text.split('\n', 1025), blocks = [], paragraph = []
  if (lines.length > 1024) return '<pre>' + escape(text) + '</pre>'
  function flush() {
    if (paragraph.length) blocks.push('<p>' + paragraph.join('<br>') + '</p>')
    paragraph.length = 0
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    const fence = /^(`{3,}|~{3,})/.exec(line)
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    const list = item.exec(line)
    const table = tableAt(lines, i)
    if (!line) {
      flush()
      i++
    } else if (fence) {
      flush()
      const start = ++i
      while (i < lines.length && lines[i].trim() !== fence[1]) i++
      blocks.push('<pre><code>' + escape(lines.slice(start, i).join('\n')) + '</code></pre>')
      i++
    } else if (table) {
      flush()
      blocks.push(table.html)
      i = table.next
    } else if (heading) {
      flush()
      const tag = 'h' + Math.min(4, Math.max(2, heading[1].length))
      blocks.push(`<${tag}>${inline(heading[2].replace(/\s#+$/, '').trimEnd())}</${tag}>`)
      i++
    } else if (/^(?:-{3,}|_{3,}|\*{3,})$/.test(line)) {
      flush()
      blocks.push('<hr>')
      i++
    } else if (list) {
      flush()
      const tag = list[1] ? 'ol' : 'ul'
      const start = list[1] && Number(list[1]) !== 1 ? ` start="${Number(list[1])}"` : ''
      const items = []
      let match = list
      while (match && Boolean(match[1]) === Boolean(list[1])) {
        items.push('<li>' + inline(match[2]) + '</li>')
        match = item.exec(lines[++i]?.trim() || '')
      }
      blocks.push(`<${tag}${start}>${items.join('')}</${tag}>`)
    } else if (line.startsWith('>')) {
      flush()
      const quote = []
      while (lines[i]?.trim().startsWith('>')) quote.push(inline(lines[i++].trim().slice(1).trim()))
      blocks.push('<blockquote>' + quote.join('<br>') + '</blockquote>')
    } else {
      paragraph.push(inline(line))
      i++
    }
  }
  flush()
  return blocks.join('')
}

window.FitcoreCoach = Object.freeze({format})
})()
