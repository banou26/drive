/**
 * The script the e2e routes put in every document they serve for the Google hosts: it runs what its parent or opener
 * posts as `drive-fake-eval` and posts the result back as `drive-fake-eval-result`, which is how the browser fake's
 * `evaluate` and a window's `has` reach a page on another origin. FKN reaches such a page through its render proxy or
 * the extension instead.
 */
export const EVAL_CHANNEL = `<script>addEventListener('message', async event => {
  const data = event.data
  if (!data || data.type !== 'drive-fake-eval' || (event.source !== parent && event.source !== opener)) return
  let reply
  try {
    reply = { type: 'drive-fake-eval-result', id: data.id, ok: true, value: await (0, eval)(data.source) }
  } catch (error) {
    reply = { type: 'drive-fake-eval-result', id: data.id, ok: false, message: String(error && error.message || error) }
  }
  event.source.postMessage(reply, '*')
})</script>`
