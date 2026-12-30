// ═══════════════════════════════════════════════════════════
//  uiActions.js  –  which of the brain's messages go to the app's listeners (clientControl.js onUiFrame)
//
//  An action that is not here never reaches ChatView, without a word anywhere: add it here together with its
//  handler. uiActions.test.js holds the two together.
// ═══════════════════════════════════════════════════════════

export const UI_ACTIONS = new Set([
  'prompt', 'prompt_ask', 'prompt_closed', 'prompt_invalid', 'activity', 'activity_stop_ack',
  'work', 'work_stop_ack',   // task cards: the brain's work as it happens (lib/work.js)
  'devices', 'event', 'ui_snapshot', 'notification', 'notifications', 'tasks_changed',
  'routines_changed',
  'card_do',       // the brain acts on this screen's cards: "remove this image", "close card 2", "clear the screen"
  'close_cards', 'window',   // the same from an older brain
  'navigate', 'ui_set',   // the brain driving this app (ChatView applies them)
  'talk_say', 'talk_cancel', 'talk_closed',   // talk mode (ChatView → lib/talk.js)
  'dak_state', 'dak_offer',   // the owner's Dak: the bell's count, and an offer for Live (lib/dak.js)
  'call_state',    // he is on a call on this PC, or it is over (Brain: manager/pc_calls.py): Live is quiet meanwhile
  'show_secret',   // a key's value after his Allow tap: SecretCard, never a chat message
])
