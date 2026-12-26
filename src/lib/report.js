// ═══════════════════════════════════════════════════════════
//  report.js  –  what Nandi's Markdown carries beyond plain text
//
//  A long job's report (Brain: claude_engine/longreport.py) and any other
//  answer may point at things in his file store and hold things he copies:
//
//    [name](nandi-file:<file_id>)     a file: a card that opens it here
//    ![words](nandi-file:<file_id>)   a picture from the file store
//    ```text … ```                    text to copy: a box with a Copy button
//    | tables |                       copied as cells, for Excel or a document
//
//  Pure functions only (report.test.js); Markdown.jsx draws them.
// ═══════════════════════════════════════════════════════════

import { extOf } from './fileKinds.js'

const FILE_URL = /^nandi-file:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/** The file id of a nandi-file link, or ''. */
export const fileIdOf = (url) => FILE_URL.exec(String(url || ''))?.[1].toLowerCase() || ''

const KINDS = {
  xlsx: 'Excel', xls: 'Excel', csv: 'Table', docx: 'Word', doc: 'Word', pdf: 'PDF', md: 'Report', txt: 'Text',
  pptx: 'Slides', html: 'Page', json: 'JSON', zip: 'Archive',
  png: 'Picture', jpg: 'Picture', jpeg: 'Picture', webp: 'Picture', gif: 'Picture',
  mp4: 'Video', webm: 'Video', mov: 'Video', mp3: 'Sound', ogg: 'Sound', wav: 'Sound', m4a: 'Sound',
}

/** The kind of a file for its card, from its name: "Excel", "PDF" … */
export const fileKindOf = (name) => KINDS[extOf(name)] || 'File'

// A fenced block of these is words to send or keep, not code: it wraps and reads like text.
const WORDS = new Set(['text', 'txt', 'plain', 'plaintext', 'message', 'email', 'mail', 'markdown', 'md'])
const COMMANDS = new Set(['bash', 'sh', 'shell', 'console', 'zsh', 'cmd', 'powershell'])
const NAMES = { js: 'JavaScript', jsx: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', py: 'Python', python: 'Python', json: 'JSON',
  yaml: 'YAML', yml: 'YAML', sql: 'SQL', html: 'HTML', css: 'CSS', c: 'C', cpp: 'C++', ino: 'Arduino' }

/** A fenced block's language → { label, words }: what the copy box says on top, and whether its text wraps. */
export function copyBoxOf(lang) {
  const l = String(lang || '').trim().toLowerCase()
  if (WORDS.has(l)) return { label: l === 'message' ? 'Message' : l === 'email' || l === 'mail' ? 'E-mail' : 'Text', words: true }
  if (COMMANDS.has(l)) return { label: 'Command', words: false }
  return { label: NAMES[l] || (l ? l[0].toUpperCase() + l.slice(1) : 'Code'), words: false }
}

/** The text of a hast node (react-markdown's `node`), as it was written. */
export const textOf = (node) => (!node ? '' : node.type === 'text' ? node.value : (node.children || []).map(textOf).join(''))

/** The cells of a table's hast node: [[cell, …], …], the header first. */
export function rowsOf(node) {
  const rows = []
  const walk = (n) => {
    if (n.tagName === 'tr') rows.push((n.children || []).filter(c => c.tagName === 'th' || c.tagName === 'td').map(c => textOf(c).trim()))
    else (n.children || []).forEach(walk)
  }
  if (node) walk(node)
  return rows
}

/** Rows as tab-separated text: pasted into Excel or Google Sheets, each value takes its cell. */
export const toTsv = (rows) => rows.map(r => r.map(c => c.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')

const escape = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

/** Rows as an HTML table: pasted into Word, Google Docs or a mail, it stays a table. */
export const toHtmlTable = (rows) =>
  `<table>${rows.map((r, i) => `<tr>${r.map(c => (i ? `<td>${escape(c)}</td>` : `<th>${escape(c)}</th>`)).join('')}</tr>`).join('')}</table>`

/** A Markdown file whose name says that it is a long job's report. */
export const isReport = (file) => /^report\s*[–-]\s/i.test(file?.filename || file?.name || '') && /markdown/.test(file?.mime || '')
