export const ENHANCEMENT_MODES = ['original', 'sharpen', 'anime4k'];

export function normalizeEnhancement(value) {
  const strength = Number(value?.strength);
  return {
    mode: ENHANCEMENT_MODES.includes(value?.mode) ? value.mode : 'original',
    strength: Number.isFinite(strength) ? Math.max(0, Math.min(100, strength)) : 50,
  };
}

export function effectiveEnhancementMode(mode, { requiresOptIn, optedIn, suspended }) {
  return mode === 'anime4k' && (suspended || (requiresOptIn && !optedIn)) ? 'original' : mode;
}

export function sharpenKernel(strength) {
  const amount = normalizeEnhancement({ strength }).strength / 100 * 0.7;
  return [0, -amount, 0, -amount, 1 + 4 * amount, -amount, 0, -amount, 0];
}

export function createVideoFrameUploader(video, queue, texture, width, height) {
  let bridge;
  let context;
  return {
    get usesCanvas() { return !!bridge; },
    upload() {
      if (!bridge) {
        try {
          queue.copyExternalImageToTexture({ source: video }, { texture }, [width, height]);
          return;
        } catch (error) {
          // Some HEVC decoders expose drawable frames without an importable GPU backing.
          if (error.name === 'SecurityError' || (error.name !== 'OperationError' && !/back resource/i.test(error.message || ''))) throw error;
          bridge = new OffscreenCanvas(width, height);
          context = bridge.getContext('2d', { alpha: false });
          if (!context) throw new Error('此片源暂不支持画质增强；已恢复原画，可改用锐化');
        }
      }
      context.drawImage(video, 0, 0, width, height);
      queue.copyExternalImageToTexture({ source: bridge }, { texture }, [width, height]);
    },
    dispose() {
      if (bridge) { bridge.width = 0; bridge.height = 0; }
      bridge = context = null;
    },
  };
}

const displayShader = `
struct Vertex { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) index: u32) -> Vertex {
  let positions = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  let p = positions[index];
  return Vertex(vec4f(p, 0, 1), vec2f((p.x + 1) * 0.5, (1 - p.y) * 0.5));
}
@group(0) @binding(0) var imageSampler: sampler;
@group(0) @binding(1) var image: texture_2d<f32>;
@fragment fn fragment(input: Vertex) -> @location(0) vec4f {
  return vec4f(textureSample(image, imageSampler, input.uv).rgb, 1);
}`;

// Wait for submitted frames before releasing their backing resources. A lost or
// stalled device may still own a shared image, so do not force its teardown.
export function createAnime4KDisposer(device, detach, timeoutMs = 750) {
  let release;
  return () => release ??= (async () => {
    let timer;
    try {
      const drained = await Promise.race([
        device.lost.then(() => false),
        device.queue.onSubmittedWorkDone().then(() => true),
        new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, false); }),
      ]);
      if (!drained) return false;
      detach();
      device.destroy();
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  })();
}

export function createAnime4KSession() {
  let cleanup = Promise.resolve();
  let blocked = false;
  const listeners = new Set();
  const block = () => {
    if (blocked) return;
    blocked = true;
    for (const listener of listeners) listener();
  };

  return {
    block,
    isBlocked: () => blocked,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async ready(signal) {
      await cleanup;
      signal.throwIfAborted();
      return !blocked;
    },
    retire(renderer, pending) {
      const release = renderer?.dispose();
      if (!release && !pending) return;
      cleanup = Promise.all([cleanup, release, pending]).then(results => {
        if (results.includes(false)) block();
      }, block);
    },
  };
}

// Own the device so all library textures are released together on source changes.
export async function createAnime4KRenderer(video, canvas, { signal, onError }) {
  if (!navigator.gpu) throw new Error('此运行环境未开放 WebGPU；已恢复原画，可使用锐化');
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error('视频画面尚未准备好，请稍后重新启用');
  // shortcut: limit input to 1080p to bound GPU memory; expand after device-specific profiling.
  if (width * height > 1920 * 1080) throw new Error('Anime4K 暂支持 1080p 及以下片源；已恢复原画');
  const { CNNx2M } = await import('anime4k-webgpu');
  signal.throwIfAborted();
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  signal.throwIfAborted();
  if (!adapter) throw new Error('当前显卡无法启用 WebGPU；已恢复原画，可使用锐化');
  const device = await adapter.requestDevice();
  let context;
  let uploader;
  let disposed = false;
  const report = (message, code) => {
    if (!disposed) onError(Object.assign(new Error(message), { code }));
  };
  const onUncapturedError = event => {
    event.preventDefault();
    report('显卡增强运算失败；已恢复原画，可改用锐化');
  };
  const release = createAnime4KDisposer(device, () => {
    uploader?.dispose();
    if (context) {
      context.unconfigure();
      canvas.width = 0;
      canvas.height = 0;
    }
  });
  const dispose = () => {
    if (!disposed) {
      disposed = true;
      signal.removeEventListener('abort', dispose);
      device.removeEventListener('uncapturederror', onUncapturedError);
    }
    return release();
  };
  signal.addEventListener('abort', dispose, { once: true });
  device.lost.then(info => report(`显卡增强已停止（${info.reason}）；已恢复原画`, 'GPU_DEVICE_LOST'));
  device.addEventListener('uncapturederror', onUncapturedError);
  try {
    signal.throwIfAborted();
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('无法创建增强画面；已恢复原画');
    device.pushErrorScope('validation');
    const input = device.createTexture({
      size: [width, height], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    uploader = createVideoFrameUploader(video, device.queue, input, width, height);
    const anime = new CNNx2M({ device, inputTexture: input });
    const output = anime.getOutputTexture();
    canvas.width = output.width;
    canvas.height = output.height;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: displayShader });
    const pipeline = device.createRenderPipeline({
      layout: 'auto', vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const bindings = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
        { binding: 1, resource: output.createView() },
      ],
    });
    const error = await device.popErrorScope();
    signal.throwIfAborted();
    if (error) throw new Error('当前显卡不支持 Anime4K 运算；已恢复原画');
    let lastFrameAt = -Infinity;
    let slowFrames = 0;
    let inFlightGpu = 0;
    return {
      dispose,
      async draw() {
        if (disposed || video.readyState < 2 || video.seeking) return false;
        if (video.videoWidth !== width || video.videoHeight !== height) {
          throw Object.assign(new Error('片源尺寸发生变化，正在重新准备 Anime4K'), { code: 'DIMENSION_CHANGED' });
        }
        const started = performance.now();
        if (uploader.usesCanvas && !video.paused && started - lastFrameAt < 1000 / 30) return false;
        // Drop overlapping submissions if GPU queue is already 2 frames behind instead of stalling CPU every frame.
        if (inFlightGpu >= 2) return false;
        lastFrameAt = started;
        uploader.upload();
        const encoder = device.createCommandEncoder();
        anime.pass(encoder);
        const pass = encoder.beginRenderPass({ colorAttachments: [{
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
        }] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindings);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
        inFlightGpu++;
        device.queue.onSubmittedWorkDone().then(() => {
          inFlightGpu = Math.max(0, inFlightGpu - 1);
          if (disposed) return;
          slowFrames = performance.now() - started > 150 ? slowFrames + 1 : 0;
          if (slowFrames >= 5) report('当前设备增强较慢；已恢复原画，可改用锐化');
        }, () => {
          inFlightGpu = Math.max(0, inFlightGpu - 1);
        });
        return !disposed;
      },
    };
  } catch (error) {
    if (!await dispose()) {
      throw Object.assign(new Error('显卡增强未能安全释放；已恢复原画'), { code: 'GPU_RELEASE_FAILED', cause: error });
    }
    throw error;
  }
}
