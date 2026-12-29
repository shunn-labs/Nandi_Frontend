// The window of the desktop app's Live card (contract 3): bottom centre, above every app, as tall as the card.
// LivePopup.jsx draws into it. How such a window works: drawnWindow.js.

import { canPopup } from '../../lib/desktop.js'
import { drawnWindow } from './drawnWindow.js'

const popup = drawnWindow({ name: 'nandi-popup', rootId: 'nandi-popup-root', features: 'width=760,height=200', can: canPopup })

/** The element the card renders into, or null (no window). */
export const popupRoot = popup.root
