// The phone's UI and capture source are the only stand-ins in transport tests.
export function sharingFixture(
  bytes = Buffer.from('test frame'),
  previewBytes = bytes,
  grayBytes = previewBytes,
) {
  let listener;
  let revision = 0;
  let state;
  let sequence = 0;
  let previewId = 0;
  let baseline = false;
  const feedback = [];
  let hardware;
  const commands = [];
  const change = (status, enabled = true) => {
    state = {
      enabled,
      status,
      revision: String(++revision),
      preview: status === 'stopped' ? undefined : state?.preview,
    };
    baseline = false;
    listener?.({});
  };
  change('stopped', false);
  const frame = {
    width: 720,
    height: 1558,
    pointWidth: 390,
    pointHeight: 844,
    orientation: 1,
    data: bytes.toString('base64'),
  };
  return {
    frame,
    change,
    commands,
    connectHardware() {
      hardware = {
        selected: true,
        selectedId: 'private-device-id',
        peripheralName: 'HH-Touch-1234',
        connected: true,
        secure: true,
        touch: true,
        keyboard: true,
        rssi: -53,
        lastCommandLatencyMs: 47,
        estop: false,
        devices: [{ id: 'nearby-device' }],
      };
      listener?.({});
      return hardware;
    },
    async hardwareCommand(revision, command) {
      commands.push({ revision, command });
      if (command.cmd === 'estop') hardware.estop = true;
      if (command.cmd === 'resume') hardware.estop = false;
      listener?.({});
      return { ok: true, hardware };
    },
    sharingState: () => ({ ...state, hardware }),
    setBeta: (value) => change('stopped', value),
    async controlSharingIfCurrent(action, expectedRevision) {
      if (state.revision !== expectedRevision) throw Error('stale revision');
      change({ pause: 'paused', resume: 'running', stop: 'stopped' }[action]);
      return state.revision;
    },
    async captureFrame() {
      return frame;
    },
    cancelFrame() {},
    feedback,
    async setPreview(enabled, priority, resolution, quality, intervalMs, adaptive, colorMode) {
      const preview = enabled
        ? {
            id: String(++previewId),
            priority,
            resolution,
            quality,
            intervalMs,
            adaptive,
            colorMode,
          }
        : undefined;
      state = { ...state, preview };
      baseline = false;
      listener?.({});
    },
    async capturePreview() {
      const { resolution, quality, intervalMs } = state.preview;
      const jpeg = state.preview.colorMode === 'grayscale' ? grayBytes : previewBytes;
      return {
        width: resolution,
        height: Math.floor((2532 * resolution) / 1170),
        pointWidth: frame.pointWidth,
        pointHeight: frame.pointHeight,
        orientation: frame.orientation,
        frameSeq: ++sequence,
        capturedAt: Date.now(),
        ttlMs: Math.max(3000, 2 * intervalMs),
        droppedOrSkippedCount: sequence - 1,
        currentResolution: resolution,
        currentQuality: quality,
        currentColor: state.preview.colorMode,
        currentFps: 1000 / intervalMs,
        intervalMs,
        rttMs: feedback.at(-1)?.rtt ?? 0,
        unchanged: baseline,
        ...(!baseline && { data: jpeg.toString('base64') }),
      };
    },
    async previewFeedback(seq, rtt, accepted, unchanged) {
      feedback.push({ seq, rtt, accepted, unchanged });
      baseline = accepted;
      return state.preview.intervalMs;
    },
    cancelPreview() {
      baseline = false;
    },
    async keyboardInputStatus() {
      return { active: false, status: 'unavailable' };
    },
    async injectText() {
      return { status: 'unavailable' };
    },
    cancelKeyboardInput() {},
    addListener(_, fn) {
      listener = fn;
      return {
        remove() {
          listener = undefined;
        },
      };
    },
  };
}
