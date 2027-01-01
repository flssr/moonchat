// Messages to and from the native window.
const waiting = new Map();
let next = 1;

/** Tells the native window something. See OnMessage in host/HostWindow.cs. */
export function tellHost(type, data) {
  if (!window.chrome?.webview) throw new Error("请用 start.cmd 打开");
  window.chrome.webview.postMessage({ type, ...data });
}

/** Messages the host sends on its own. Returns a function that stops listening. */
export function onHostMessage(handler) {
  const listener = ({ data }) => { if (data.type) handler(data); };
  window.chrome?.webview?.addEventListener("message", listener);
  return () => window.chrome?.webview?.removeEventListener("message", listener);
}

window.chrome?.webview?.addEventListener("message", ({ data }) => {
  const pending = waiting.get(data.id);
  if (!pending) return;
  waiting.delete(data.id);
  if (data.error) pending.reject(new Error(data.error));
  else pending.resolve(data);
});

/** Asks the native window and waits for its answer. */
export function askHost(type, data) {
  const id = next++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    tellHost(type, { id, ...data });
  });
}

/**
 * Sends a GPT-Live offer to the native host, which adds the key and the voice. Resolves to { sdp, speech }, the answer
 * and whether Volcano Engine speaks, or to { fallback: true }: ask again without video, for the older model.
 */
export function exchangeSdp(sdp, pc, withoutVideo) {
  return askHost("start", { sdp, withoutVideo });
}
