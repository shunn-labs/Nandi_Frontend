// The Python habits the port copies (every expected value here was printed by python3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpLen, cpTake, fmt0, isSpace, isWord, ktDouble, pyFixed, pyMod, pyRound, pySplit, pyStrip, roundHalfEven } from './pyfmt.js'

const cp = s => s.codePointAt(0)

test('spaces_are_pythons_not_javascripts', () => {
  // str.isspace(): \x1c and \u2028 are spaces, the BOM and the zero-width space are not (JS \s says the opposite for \ufeff)
  assert.deepEqual(['\x1c', '\ufeff', '\u200b', '\u2028', '\x85', '\u180e'].map(c => isSpace(cp(c))), [true, false, false, true, true, false])
  assert.deepEqual([pyStrip('\x85 hi \x1f'), pyStrip('\ufeffhi'), pyStrip('\u200b x')], ['hi', '\ufeffhi', '\u200b x'])
  assert.deepEqual(pySplit('a\u00a0b  c\u3000d'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(pySplit('x\ufeffy z'), ['x\ufeffy', 'z'])
})

test('word_characters_are_pythons', () => {
  // re's \w: the underscore, letters and numbers of any script; vowel signs (marks) and emoji are not
  assert.deepEqual(['_', 'ा', 'न', '٣', 'Ⅳ', '½', '😀'].map(c => isWord(cp(c))), [true, false, true, true, true, true, false])
})

test('lengths_and_slices_count_code_points', () => {
  assert.equal(cpLen('😀abc'), 4)
  assert.equal(cpTake('😀abc', 2), '😀a')
  assert.equal(cpTake('नंदी', 2), 'नं')
  assert.equal(cpTake('short', 80), 'short')
})

test('round_is_half_even_on_the_exact_value', () => {
  assert.deepEqual([0.5, 1.5, 2.5, -1.5, -2.5, 3.4999].map(roundHalfEven), [0, 2, 2, -2, -2, 3])
  assert.deepEqual([pyRound(2.675, 2), pyRound(0.125, 2), pyRound(0.375, 2), pyRound(1.005, 2)], [2.67, 0.12, 0.38, 1.0])
  assert.ok(Object.is(pyRound(-0.04, 1), -0))
})

test('fixed_formatting_is_pythons', () => {
  assert.deepEqual([pyFixed(0.125, 2), pyFixed(2.5, 0), pyFixed(3.5, 0), pyFixed(-0.4, 0), pyFixed(0.05, 1), pyFixed(1e-7, 4),
    pyFixed(123.456, 1)], ['0.12', '2', '4', '-0', '0.1', '0.0000', '123.5'])
  assert.equal(fmt0(-0.4), '-0')                                  // Kotlin's BigDecimal says "0"; the Python wins
  assert.equal(fmt0(12.5), '12')
  assert.deepEqual([pyFixed(NaN), pyFixed(Infinity), pyFixed(-Infinity)], ['nan', 'inf', '-inf'])
})

test('modulo_floors', () => {
  assert.deepEqual([pyMod(-1, 5), pyMod(7, 5), pyMod(-6, 5)], [4, 2, 4])
})

test('kotlin_doubles_print_with_a_point', () => {
  assert.deepEqual([ktDouble(1), ktDouble(0.95), ktDouble(100)], ['1.0', '0.95', '100.0'])
})
