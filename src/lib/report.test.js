import test from 'node:test'
import assert from 'node:assert/strict'

import { copyBoxOf, fileIdOf, fileKindOf, isReport, rowsOf, textOf, toHtmlTable, toTsv } from './report.js'

const ID = 'AAAAAAAA-0000-4000-8000-000000000000'

test('a nandi-file link names one file, and nothing else does', () => {
  assert.equal(fileIdOf(`nandi-file:${ID}`), ID.toLowerCase())
  for (const url of ['', null, 'https://x.test/a.png', 'nandi-file:new1', `nandi-file:${ID}/../x`, `javascript:nandi-file:${ID}`, `nandi-file:${ID}\n`]) {
    assert.equal(fileIdOf(url), '', String(url))
  }
  assert.deepEqual(['Pumps.xlsx', 'a.b.PDF', 'photo.jpeg', 'noext', ''].map(fileKindOf), ['Excel', 'PDF', 'Picture', 'File', 'File'])
})

test('a fenced block is words to copy, a command or code', () => {
  assert.deepEqual(copyBoxOf('text'), { label: 'Text', words: true })
  assert.deepEqual(copyBoxOf('message'), { label: 'Message', words: true })
  assert.deepEqual(copyBoxOf('bash'), { label: 'Command', words: false })
  assert.deepEqual(copyBoxOf('python'), { label: 'Python', words: false })
  assert.deepEqual(copyBoxOf('rust'), { label: 'Rust', words: false })
  assert.deepEqual(copyBoxOf(undefined), { label: 'Code', words: false })
})

test('a table is copied as cells: for a sheet with tabs, for a document as a table', () => {
  const text = (value) => ({ type: 'text', value })
  const cell = (tagName, ...children) => ({ type: 'element', tagName, children })
  const table = cell('table',
    cell('thead', cell('tr', cell('th', text('Pump')), text('\n'), cell('th', text('Price')))),
    cell('tbody', cell('tr', cell('td', cell('strong', text('Walrus')), text(' <b>')), cell('td', text('5\t000')))))
  const rows = rowsOf(table)
  assert.deepEqual(rows, [['Pump', 'Price'], ['Walrus <b>', '5\t000']])
  assert.equal(toTsv(rows), 'Pump\tPrice\nWalrus <b>\t5 000', 'a tab inside a cell does not make a new one')
  assert.equal(toHtmlTable(rows), '<table><tr><th>Pump</th><th>Price</th></tr><tr><td>Walrus &lt;b&gt;</td><td>5\t000</td></tr></table>')
  assert.deepEqual(rowsOf(undefined), [])
  assert.equal(textOf(table), 'Pump\nPriceWalrus <b>5\t000')
})

test('a long job\'s report is known by its name', () => {
  assert.equal(isReport({ filename: 'Report – Two pumps.md', mime: 'text/markdown' }), true)
  assert.equal(isReport({ name: 'Report - Two pumps.md', mime: 'text/markdown; charset=utf-8' }), true)
  assert.equal(isReport({ filename: 'Report – Two pumps.pdf', mime: 'application/pdf' }), false)
  assert.equal(isReport({ filename: 'Reporting.md', mime: 'text/markdown' }), false)
  assert.equal(isReport(null), false)
})
