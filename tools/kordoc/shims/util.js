// Node util subset kordoc imports: promisify (callback -> promise) and format
// (printf-style messages).
export function promisify(fn) {
  return (...args) => new Promise((resolve, reject) => fn(...args, (err, value) => (err ? reject(err) : resolve(value))));
}
export function format(fmt, ...args) {
  if (typeof fmt !== 'string') return [fmt, ...args].map(String).join(' ');
  let i = 0;
  const out = fmt.replace(/%[sdifjoO%]/g, (m) => {
    if (m === '%%') return '%';
    if (i >= args.length) return m;
    const v = args[i++];
    if (m === '%d' || m === '%i') return String(parseInt(v, 10));
    if (m === '%f') return String(parseFloat(v));
    if (m === '%j' || m === '%o' || m === '%O') { try { return JSON.stringify(v); } catch { return '[Circular]'; } }
    return String(v);
  });
  return [out, ...args.slice(i).map(String)].join(' ');
}
export default { promisify, format };
