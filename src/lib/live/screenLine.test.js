// Spec L-025: which lines are worth asking the brain's client control about, before Haiku decides. Asking too often
// costs a few milliseconds; a command that is not asked about waits for a model, so none of these may be missed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScreenLine } from './screenLine.js'
import { pack } from './test/testRig.js'

const line = new ScreenLine(pack.screen)

test('every plain command about the cards is asked about, in three languages', () => {
  for (const t of [
    'Close the second card.', 'close it', 'Hide the sheet', 'remove the third one', 'Nandi, clear the screen', 'clean up my screen',
    'lock it', 'unlock the first card', 'keep it open', 'card 2', 'show card 3', 'open the last one', 'go to the second one', 'next', 'previous',
    'make it bigger', 'make the camera smaller', 'full screen', 'exit full screen', 'minimise the video', 'bring it back',
    'put the camera on the left', 'move it to the right side', 'arrange the cards', 'copy the key', 'close everything', 'close both',
    'dusra card band karo', 'screen saaf karo', 'sab hata do', 'isko bada karo', 'camera chhota kar do', 'agla dikhao', 'wapas lao',
    'teesra wala dikhao', 'khula rakho', 'key copy karo', 'left mein rakho',
    'दूसरा कार्ड बंद कर दो।', 'स्क्रीन साफ़ करो', 'सब हटा दो', 'इसको बड़ा करो', 'कैमरा छोटा कर दो', 'अगला दिखाओ', 'वापस लाओ', 'पाँचवा कार्ड हटाओ',
    'लॉक कर दो', 'तीसरा वाला दिखाओ', 'close कर दो', 'screen को clear करो',
  ]) assert.equal(line.may(t), true, t)
})

test('ordinary talk and commands with none of those words are not', () => {
  for (const t of ['', 'haan', 'what time is it', 'turn on the fan', 'open YouTube', 'show me the weather', 'play some music', 'call Mummy',
    'kal ka mausam kaisa hai', 'mujhe chai chahiye', 'गाना चलाओ', 'send it to Rahul', 'what did I ask you today']) {
    assert.equal(line.may(t), false, t)
  }
})

test('a long sentence is never one', () => {
  const long = 'close the second card and then write a long letter to my friend about the work we did last week'
  assert.ok(long.split(' ').length > pack.screen.maxWords)
  assert.equal(line.may(long), false)
})

test('in the PC agent mode only a line that names a card, the screen, a key or Dak', () => {
  for (const t of ['close the second card', 'clear the screen', 'copy the key', 'open the Dak', 'यह कार्ड हटाओ']) assert.equal(line.may(t, true), true, t)
  for (const t of ['close this window', 'next tab', 'close it', 'full screen'.replace('screen', 'size'), 'undo', 'go back']) {
    assert.equal(line.may(t, true), false, t)
  }
})

test('the lists: no word twice, one spelling, nothing but single words', () => {
  for (const k of ['act', 'carry', 'number', 'named']) {
    const words = pack.screen[k]
    assert.equal(new Set(words).size, words.length, k)
    for (const w of words) {
      assert.equal(w, w.toLowerCase().trim(), w)
      assert.ok(!/\s/.test(w), w)
      assert.ok(!/[\u093c\u0901]/.test(w.normalize('NFC')), `${w}: written as the brain folds it`)
    }
  }
})
