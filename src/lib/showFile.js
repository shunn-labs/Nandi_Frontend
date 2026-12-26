import { deliverFile } from './filesApi.js'
import { getClientId } from './clientId.js'

/** Ask the brain to show one of his files on this screen (it opens in a window of its own). */
export const showFileHere = (id) => deliverFile(id, { type: 'client', client_id: getClientId() })
