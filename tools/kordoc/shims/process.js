export const process = globalThis.process ?? { env: {}, platform: 'browser', versions: {}, cwd: () => '/', emitWarning() {}, nextTick: (f, ...a) => queueMicrotask(() => f(...a)) };
