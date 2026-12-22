// ═══════════════════════════════════════════════════════════
//  stageWindows.js  –  which windows on the stage a spoken command means
//
//  The brain names windows by kind, never by id: screen__close ("remove this
//  image") and screen__control op=window ("make the video full screen"):
//    front                      the window on top ("this", "it")
//    last_video / videos        a video file, a live camera or stream view
//    last_image / images        a snapshot or an image file
//    last_answer / answers, files, notifications, all
//  plus file_ids: the windows showing those files.
//
//  Closing never takes a live view (a camera, a live mic) by "front" or "all":
//  those close with their own tools. Changing a window's size does
//  (`live: true`): "make the camera full screen", "minimise the camera".
//
//  Plain logic, no browser (tests: stageWindows.test.js).
// ═══════════════════════════════════════════════════════════

import { viewerFor } from './fileKinds.js'

const isVision = (i) => !!(i && i.type === 'vision' && i.data)
const viewer = (i) => viewerFor(i.data.file || {}).viewer

/** A live camera, stream or mic view: it never closes by itself, nor by "close this". */
export const isLiveView = (i) => isVision(i) && ['stream', 'camera', 'audio_stream'].includes(i.data.type)
/** A picture: a snapshot, or an image file. */
export const isImageWindow = (i) => isVision(i) && (i.data.type === 'frame' || (i.data.type === 'file' && viewer(i) === 'image'))
/** Moving pictures: a video file, a live camera or a stream. */
export const isVideoWindow = (i) => isVision(i)
  && (i.data.type === 'stream' || i.data.type === 'camera' || (i.data.type === 'file' && viewer(i) === 'video'))
const isFileWindow = (i) => isVision(i) && i.data.type === 'file'

/**
 * The ids of the windows `what` names, among `items` (useStageItems' descriptors).
 *   fileIds  also the windows showing these files
 *   order    the stage's window ids, back to front (Stage's order()): "front" is the last one
 *   live     live views count for "front" and "all" (a size change), or not (closing)
 */
export function pickWindows(items, what, { fileIds = [], order = [], live = false } = {}) {
  const list = Array.isArray(items) ? items.filter(i => i && i.id) : []
  const files = Array.isArray(fileIds) ? fileIds.filter(Boolean) : []
  const allowed = (i) => live || !isLiveView(i)
  const newest = (arr) => (arr.length ? [arr.reduce((a, b) => ((b.at || 0) >= (a.at || 0) ? b : a))] : [])
  const pick = files.length
    ? list.filter(i => isVision(i) && (files.includes(i.data.fileId) || files.includes(i.data.file?.file_id)))
    : []
  switch (what) {
    case 'front': {
      const byId = new Map(list.map(i => [i.id, i]))
      const top = [...(Array.isArray(order) ? order : [])].reverse().map(id => byId.get(id)).find(i => i && allowed(i))
      if (top) pick.push(top)
      break
    }
    case 'last_video': pick.push(...newest(list.filter(isVideoWindow))); break
    case 'videos': pick.push(...list.filter(isVideoWindow)); break
    case 'last_image': pick.push(...newest(list.filter(isImageWindow))); break
    case 'images': pick.push(...list.filter(isImageWindow)); break
    case 'last_answer': pick.push(...newest(list.filter(i => i.type === 'answer'))); break
    case 'answers': pick.push(...list.filter(i => i.type === 'answer')); break
    case 'files': pick.push(...list.filter(isFileWindow)); break
    case 'notifications': pick.push(...list.filter(i => i.type === 'notification')); break
    case 'all': pick.push(...list.filter(allowed)); break
    default:
  }
  return [...new Set(pick.map(i => i.id))]
}

/** What a window frame may ask (the brain's manager/client_hub.py WINDOW_DO). */
export const WINDOW_DO = ['minimise', 'maximise', 'fullscreen', 'restore']
