/* THE PRINT BENCH, LIVE — mechanisms you can turn over and take apart.

   A small WebGL viewer with no library behind it, in keeping with the rest of
   the site. Each mechanism is one binary of triangles (assets/cad/live/*.bin,
   written by the CAD export) and a JSON that says which triangles belong to
   which body, what colour it is, how it moves with the drive, and where it
   goes when the assembly is pulled apart.

   Normals are not stored. The fragment shader takes them from the surface's
   screen-space derivatives, which gives the flat, faceted look a CAD model
   should have and halves the download.

   The loop only runs while the canvas is on screen. A closed case file costs
   nothing. */
(function () {
  "use strict";

  const root = document.querySelector("[data-cadview]");
  if (!root) return;

  const ASSET_DIR = "assets/cad/live/";
  const MAX_PIXEL_RATIO = 2;
  const FIELD_OF_VIEW = (30 * Math.PI) / 180;
  const FRAME_MARGIN = 1.12;
  const DRAG_SPEED = 0.008;
  const DRAG_START = 4;              // pixels a press must travel to count as a drag
  const KEY_STEP = 0.12;
  const IDLE_SPIN = 0.12;            // radians a second, until the first drag
  const MIN_ELEVATION = -0.2;
  const MAX_ELEVATION = 1.45;
  const EXPLODE_EASE = 6;            // higher settles faster
  const TAU = Math.PI * 2;

  const canvas = root.querySelector("canvas");
  const statusEl = root.querySelector("[data-cadview-status]");
  const explodeInput = root.querySelector("[data-cadview-explode]");
  const playBtn = root.querySelector("[data-cadview-play]");
  const modelBtns = [...root.querySelectorAll("[data-cadview-model]")];
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function setStatus(text) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.hidden = !text;
  }

  const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
  const hasDerivatives = gl && gl.getExtension("OES_standard_derivatives");
  if (!gl || !hasDerivatives) {
    root.classList.add("cadview--unsupported");
    setStatus("This browser cannot draw the live model. The renders show the same parts.");
    return;
  }

  /* ---------- a few 4x4 matrices, column-major ---------- */

  function identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
        out[col * 4 + row] = sum;
      }
    }
    return out;
  }

  function translation(v) {
    const m = identity();
    m[12] = v[0]; m[13] = v[1]; m[14] = v[2];
    return m;
  }

  function rotation(axis, angle) {
    const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const x = axis[0] / len, y = axis[1] / len, z = axis[2] / len;
    const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    return new Float32Array([
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1,
    ]);
  }

  function rotationAbout(pivot, axis, angle) {
    const back = translation([-pivot[0], -pivot[1], -pivot[2]]);
    return multiply(translation(pivot), multiply(rotation(axis, angle), back));
  }

  function perspective(fov, aspect, near, far) {
    const f = 1 / Math.tan(fov / 2);
    const m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1;
    m[14] = (2 * far * near) / (near - far);
    return m;
  }

  function subtract(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function scale(v, k) { return [v[0] * k, v[1] * k, v[2] * k]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function normalize(v) { return scale(v, 1 / (Math.hypot(v[0], v[1], v[2]) || 1)); }

  /* The models are Z-up, as CAD is. */
  function lookAt(eye, target) {
    const back = normalize(subtract(eye, target));
    const right = normalize(cross([0, 0, 1], back));
    const up = cross(back, right);
    return new Float32Array([
      right[0], up[0], back[0], 0,
      right[1], up[1], back[1], 0,
      right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
    ]);
  }

  /* ---------- shaders ---------- */

  const VERTEX_SHADER = `
    attribute vec3 aPos;
    uniform mat4 uModel;
    uniform mat4 uViewProj;
    varying vec3 vWorld;
    void main() {
      vec4 world = uModel * vec4(aPos, 1.0);
      vWorld = world.xyz;
      gl_Position = uViewProj * world;
    }`;

  const FRAGMENT_SHADER = `
    #extension GL_OES_standard_derivatives : enable
    precision highp float;
    uniform vec3 uColor;
    uniform vec3 uEye;
    uniform vec3 uKey;
    varying vec3 vWorld;
    void main() {
      vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
      vec3 v = normalize(uEye - vWorld);
      if (dot(n, v) < 0.0) n = -n;
      float key = max(dot(n, uKey), 0.0);
      float sky = 0.5 + 0.5 * n.z;
      float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
      vec3 h = normalize(uKey + v);
      float gloss = pow(max(dot(n, h), 0.0), 40.0);
      vec3 lit = uColor * (0.30 + 0.24 * sky + 0.66 * key) + vec3(0.07 * rim + 0.10 * gloss);
      gl_FragColor = vec4(pow(lit, vec3(1.0 / 2.2)), 1.0);
    }`;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || "shader failed to compile");
    }
    return shader;
  }

  function buildProgram() {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "program failed to link");
    }
    return {
      program,
      aPos: gl.getAttribLocation(program, "aPos"),
      uModel: gl.getUniformLocation(program, "uModel"),
      uViewProj: gl.getUniformLocation(program, "uViewProj"),
      uColor: gl.getUniformLocation(program, "uColor"),
      uEye: gl.getUniformLocation(program, "uEye"),
      uKey: gl.getUniformLocation(program, "uKey"),
    };
  }

  /* ---------- loading a mechanism ---------- */

  function linearColor(hex) {
    return [1, 3, 5].map((i) => Math.pow(parseInt(hex.slice(i, i + 2), 16) / 255, 2.2));
  }

  /* Everything in the JSON is in millimetres about the CAD origin. The mesh is
     stored centred and scaled to a unit half-size, so points and lengths are
     brought into that space once, here. */
  function toUnit(info, point) {
    return [0, 1, 2].map((i) => (point[i] - info.centre[i]) / info.half);
  }

  function prepareMotion(info, motion) {
    if (!motion) return null;
    return {
      ...motion,
      pivot: motion.pivot ? toUnit(info, motion.pivot) : null,
      spinPivot: motion.spin_pivot ? toUnit(info, motion.spin_pivot) : null,
      slidePerTurn: (motion.mm_per_drive_turn || 0) / info.half,
    };
  }

  function prepareBody(info, body) {
    return {
      first: body.start,
      count: body.count,
      color: linearColor(body.color),
      explode: scale(body.explode || [0, 0, 0], 1 / info.half),
      motion: prepareMotion(info, body.motion),
    };
  }

  function longestExplode(bodies) {
    return bodies.reduce((best, body) =>
      (Math.hypot(...body.explode) > Math.hypot(...best) ? body.explode : best), [0, 0, 0]);
  }

  async function fetchModel(name) {
    const [infoRes, meshRes] = await Promise.all([
      fetch(ASSET_DIR + name + ".json"),
      fetch(ASSET_DIR + name + ".bin"),
    ]);
    if (!infoRes.ok || !meshRes.ok) throw new Error("could not load " + name);
    const info = await infoRes.json();
    const mesh = await meshRes.arrayBuffer();
    /* Bind and upload with nothing awaited between them. A frame drawn in
       that gap binds the model on screen, and the mesh would land in it. */
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    const bodies = info.bodies.map((body) => prepareBody(info, body));
    return {
      buffer,
      bodies,
      drive: info.drive || {},
      radius: Math.hypot(...info.size) / 2 / info.half,
      reach: longestExplode(bodies),
      view: info.view || {},
    };
  }

  /* ---------- motion ---------- */

  function driveAngle(drive, clock) {
    const speed = ((drive.speed_deg_s || 40) * Math.PI) / 180;
    if (!drive.drive_range_deg) return clock * speed;
    const lo = (drive.drive_range_deg[0] * Math.PI) / 180;
    const hi = (drive.drive_range_deg[1] * Math.PI) / 180;
    const sweep = Math.sin((clock * speed) / Math.max(hi - lo, 0.01));
    return (lo + hi) / 2 + ((hi - lo) / 2) * sweep;
  }

  function motionMatrix(motion, angle) {
    if (!motion) return identity();
    const axis = motion.axis || [0, 0, 1];
    if (motion.kind === "rot") return rotationAbout(motion.pivot, axis, angle * motion.ratio);
    if (motion.kind === "slide") return translation(scale(axis, (motion.slidePerTurn * angle) / TAU));
    if (motion.kind === "rock") {
      const swing = (motion.amplitude_deg * Math.PI) / 180;
      return rotationAbout(motion.pivot, axis, swing * Math.sin(angle * motion.per_drive_turn));
    }
    if (motion.kind === "orbit") {
      const spin = rotationAbout(motion.spinPivot, axis, angle * motion.spin_ratio);
      return multiply(rotationAbout(motion.pivot, axis, angle * motion.ratio), spin);
    }
    return identity();
  }

  /* ---------- state ---------- */

  const shader = buildProgram();
  const cache = new Map();
  const state = {
    model: null,
    wanted: null,
    azimuth: 0,
    elevation: 0.45,
    explode: 0,
    explodeTarget: 0,
    clock: 0,
    playing: !prefersReduced,
    touched: prefersReduced,
    frame: 0,
    last: 0,
  };

  /* The key light rides with the camera, up and to its left, so a face turned
     toward the viewer is never in the dark. */
  function keyLight(eye, target) {
    const back = normalize(subtract(eye, target));
    const right = normalize(cross([0, 0, 1], back));
    const up = cross(back, right);
    return normalize([0, 1, 2].map((i) => back[i] * 0.55 - right[i] * 0.5 + up[i] * 0.65));
  }

  function cameraFor(model, aspect) {
    const target = scale(model.reach, state.explode / 2);
    const radius = model.radius + (Math.hypot(...model.reach) * state.explode) / 2;
    const halfFov = aspect >= 1 ? FIELD_OF_VIEW / 2 : Math.atan(Math.tan(FIELD_OF_VIEW / 2) * aspect);
    const distance = (radius * FRAME_MARGIN) / Math.sin(halfFov);
    const flat = Math.cos(state.elevation) * distance;
    const eye = [
      target[0] + Math.sin(state.azimuth) * flat,
      target[1] - Math.cos(state.azimuth) * flat,
      target[2] + Math.sin(state.elevation) * distance,
    ];
    const projection = perspective(FIELD_OF_VIEW, aspect, distance * 0.05, distance * 4);
    return { eye, viewProj: multiply(projection, lookAt(eye, target)), key: keyLight(eye, target) };
  }

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    return width / Math.max(height, 1);
  }

  function drawBodies(model, angle) {
    model.bodies.forEach((body) => {
      const lifted = translation(scale(body.explode, state.explode));
      gl.uniformMatrix4fv(shader.uModel, false, multiply(lifted, motionMatrix(body.motion, angle)));
      gl.uniform3fv(shader.uColor, body.color);
      gl.drawArrays(gl.TRIANGLES, body.first, body.count);
    });
  }

  function draw() {
    const model = state.model;
    const aspect = resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!model) return;
    const camera = cameraFor(model, aspect);
    gl.useProgram(shader.program);
    gl.enable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, model.buffer);
    gl.enableVertexAttribArray(shader.aPos);
    gl.vertexAttribPointer(shader.aPos, 3, gl.SHORT, true, 0, 0);
    gl.uniformMatrix4fv(shader.uViewProj, false, camera.viewProj);
    gl.uniform3fv(shader.uEye, camera.eye);
    gl.uniform3fv(shader.uKey, camera.key);
    drawBodies(model, driveAngle(model.drive, state.clock));
  }

  function tick(now) {
    const dt = Math.min((now - state.last) / 1000, 0.1);
    state.last = now;
    if (state.playing) state.clock += dt;
    if (!state.touched) state.azimuth += IDLE_SPIN * dt;
    state.explode += (state.explodeTarget - state.explode) * Math.min(1, EXPLODE_EASE * dt);
    draw();
    state.frame = requestAnimationFrame(tick);
  }

  function start() {
    if (state.frame) return;
    state.last = performance.now();
    state.frame = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(state.frame);
    state.frame = 0;
  }

  /* ---------- choosing a mechanism ---------- */

  async function show(name) {
    modelBtns.forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.cadviewModel === name)));
    setStatus("Loading the model…");
    state.wanted = name;
    try {
      if (!cache.has(name)) cache.set(name, await fetchModel(name));
      /* a slower download must not replace a newer choice */
      if (state.wanted !== name) return;
      const model = cache.get(name);
      state.model = model;
      state.clock = 0;
      state.azimuth = ((model.view.azimuth || -30) * Math.PI) / 180;
      state.elevation = ((model.view.elevation || 26) * Math.PI) / 180;
      setStatus("");
    } catch (error) {
      console.error("cadview:", error);
      setStatus("The live model did not load. The renders show the same parts.");
    }
  }

  modelBtns.forEach((btn) => btn.addEventListener("click", () => show(btn.dataset.cadviewModel)));

  /* ---------- controls ---------- */

  if (explodeInput) {
    explodeInput.addEventListener("input", () => {
      state.explodeTarget = Number(explodeInput.value) / Number(explodeInput.max || 100);
    });
  }

  function syncPlayButton() {
    if (!playBtn) return;
    playBtn.textContent = state.playing ? "Pause" : "Run";
    playBtn.setAttribute("aria-pressed", String(state.playing));
  }

  if (playBtn) {
    playBtn.addEventListener("click", () => {
      state.playing = !state.playing;
      syncPlayButton();
    });
    syncPlayButton();
  }

  /* A press only becomes a drag once it has moved. The pointer is never
     captured: a late release (trackpad drag gestures hold on for a moment)
     would otherwise swallow the next click on a button or the slider. The
     drag ends the instant the pointer is up or off the canvas. */
  let press = null;

  function endDrag() {
    press = null;
    canvas.classList.remove("is-dragging");
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, azimuth: state.azimuth, elevation: state.elevation, moved: false };
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!press) return;
    if (event.pointerType === "mouse" && event.buttons === 0) { endDrag(); return; }
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.moved && Math.hypot(dx, dy) < DRAG_START) return;
    press.moved = true;
    state.touched = true;
    canvas.classList.add("is-dragging");
    state.azimuth = press.azimuth - dx * DRAG_SPEED;
    state.elevation = Math.max(MIN_ELEVATION, Math.min(MAX_ELEVATION, press.elevation + dy * DRAG_SPEED));
  });

  ["pointerup", "pointercancel", "pointerleave"].forEach((type) => {
    canvas.addEventListener(type, endDrag);
  });
  window.addEventListener("blur", endDrag);

  /* The case file's deck also listens for arrow keys. While the canvas has
     focus they turn the model, and go no further. */
  canvas.addEventListener("keydown", (event) => {
    const turns = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP };
    if (!(event.key in turns)) return;
    event.preventDefault();
    event.stopPropagation();
    state.touched = true;
    state.azimuth += turns[event.key];
  });

  /* ---------- renders | live ---------- */

  const scope = root.closest(".dossier-media") || document;
  const deck = scope.querySelector("[data-deck]");
  const modeBtns = [...scope.querySelectorAll("[data-bench-mode]")];

  function setMode(mode) {
    const live = mode === "live";
    root.hidden = !live;
    if (deck) deck.hidden = live;
    modeBtns.forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.benchMode === mode)));
    if (deck) deck.querySelectorAll("video").forEach((video) => video.pause());
    if (!live && deck && deck.__deckPlay) deck.__deckPlay();
    if (live && !state.model && modelBtns[0]) show(modelBtns[0].dataset.cadviewModel);
  }

  modeBtns.forEach((btn) => btn.addEventListener("click", () => setMode(btn.dataset.benchMode)));

  /* Run only while the canvas can be seen: not behind a closed case file, and
     not while the deck is showing instead. */
  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) start();
    else stop();
  }).observe(canvas);
})();
