export type CreatePtyOutputBufferControllerOptions = {
  idleMs: number;
  maxMs: number;
  onFlush: (text: string) => void;
};

export type PtyOutputBufferController = {
  queue: (text: string) => void;
  flush: () => void;
  cancel: () => void;
  clear: () => void;
};

export function createPtyOutputBufferController(
  options: CreatePtyOutputBufferControllerOptions,
): PtyOutputBufferController {
  const { idleMs, maxMs, onFlush } = options;
  let buffer = "";
  let idleTimer = 0;
  let maxTimer = 0;

  const cancel = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = 0;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = 0;
    }
  };

  const flush = () => {
    const output = buffer;
    buffer = "";
    if (!output) return;
    onFlush(output);
  };

  const queue = (text: string) => {
    if (!text) return;
    // Leading edge: the first chunk of a burst is flushed immediately, so a
    // keystroke echo never waits on a timer. Only the chunks that follow are
    // coalesced, until the stream goes quiet for idleMs or maxMs elapses.
    if (!idleTimer && !maxTimer) {
      onFlush(text);
      maxTimer = setTimeout(() => {
        maxTimer = 0;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = 0;
        }
        flush();
      }, maxMs);
      return;
    }

    buffer += text;
    if (idleTimer) {
      clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(() => {
      idleTimer = 0;
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = 0;
      }
      flush();
    }, idleMs);

    if (!maxTimer) {
      maxTimer = setTimeout(() => {
        maxTimer = 0;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = 0;
        }
        flush();
      }, maxMs);
    }
  };

  const clear = () => {
    buffer = "";
  };

  return {
    queue,
    flush,
    cancel,
    clear,
  };
}
