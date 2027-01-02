// Limit the drawing buffer, not the CSS viewport used for framing and tracking.
// A 412 × 786 viewport at DPR 2.625 otherwise shades over 2.2M pixels per frame.
export function androidPixelRatio(width: number, height: number, dpr: number, cores: number) {
  const limited = cores > 0 && cores <= 4;
  const budget = limited ? 400_000 : 1_500_000;
  return Math.min(dpr, limited ? 1 : 2, Math.sqrt(budget / Math.max(1, width * height)));
}

// A zero-timeout poll lets Chrome handle touch and navigation while the GPU
// finishes the last frame. Never wait on the CPU or queue a backlog of draws.
export function androidFrameGate(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  if (!('fenceSync' in gl)) return null;
  let pending: WebGLSync | null = null;
  const clear = () => {
    if (pending) gl.deleteSync(pending);
    pending = null;
  };
  return {
    ready() {
      if (!pending) return true;
      if (gl.clientWaitSync(pending, 0, 0) === gl.TIMEOUT_EXPIRED) return false;
      clear();
      return true;
    },
    submitted() {
      pending = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    },
    clear,
  };
}
