// Browser stand-in for JSZip's file.nodeStream("nodebuffer"): JSZip's own
// internal stream emits the same data/error/end events in browsers.
export function zipEntryStream(file) {
  const h = file.internalStream('uint8array');
  const api = {
    on(ev, fn) {
      h.on(ev, ev === 'data' ? (chunk) => fn(chunk) : fn);
      if (ev === 'end') queueMicrotask(() => h.resume()); // start once all listeners are attached
      return api;
    },
    pause() { h.pause(); return api; },
  };
  return api;
}
