/* The liquid background, on every page: the iridescent bands carried by a fluid simulated on the GPU (WebGL2, after
   Stam's stable fluids). What the fluid carries is each point's place across the bands (not its colour), so the
   pointer pushing the fluid stretches, folds and swirls the bands themselves, and where folds meet the colours run
   through the bands between, like a thin film; a click pushes outward from where it lands; a slow ambient current
   keeps it moving. The field eases back towards the drifting bands (time constant TAU), so stirred shapes settle.
   On the home page the fluid covers the whole drum, all the way round (window.Backdrop.setLoop: its length in window
   heights), not just the window: what's stirred scrolls away and comes back round still stirred, and the bands and
   the current are drawn on a cylinder so the loop has no seam. window.Backdrop.offset (window heights) is how far the
   drum has turned. Elsewhere the fluid covers the window.
   The user's calls, 2026-11-01: a personal PC with a dedicated GPU, so it asks for the high-performance one and draws
   at full resolution every frame the screen shows (144 a second on a 144 Hz screen).
   The colours are styles.css's --band-* tokens, re-read on a theme change, or up to four of my own from the site
   menu's Background row (localStorage site-colours, common.js), each brought to the theme's band brightness (light:
   at least relative luminance 0.40, the lightest of the default light bands' floor; dark: 0.10, as the dark bands) so
   the text on them stays legible; the bands' widths, order and angle and the
   flow's phase are drawn afresh on every load, so the background is never the same twice. Every pixel is a colour
   of the strip (band colours blended in linear light), so the text contrast measured on the bands holds.
   Without WebGL2 (and float render targets), or with reduced motion, the still image (bg-*.svg on body::before) shows. */
(() => {
  'use strict';

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return;

  const SIM = 256;          // velocity cells per window height
  const DYE = 1440;         // the bands field's most rows per window height (else the canvas's)
  const BASE = 384;         // rows per window height of the drifting bands the field eases back to
  const PRESSURE_STEPS = 24;
  const CURL = 2.5;         // vorticity confinement: keeps swirls alive (more frays the folds' edges)
  const STEER = 0.7;        // per second, the velocity eases to the ambient current (and so loses the pointer's push)
  const AMBIENT = 0.035;    // the ambient current's speed, window heights a second
  const TAU = 7;            // seconds for stirred bands to settle back
  const PUSH = 6.3;         // velocity added per window height the pointer moves, heights a second
  const BURST = 0.63;       // a click's outward push, heights a second
  const RADIUS = 0.006;     // the push's spread (Gaussian, in window heights squared)
  // My own colours (the menu's Background row), else the six band tokens
  const OWN = (() => {
    try {
      const list = JSON.parse(localStorage.getItem('site-colours') || '[]');
      return Array.isArray(list) ? list.filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 4) : [];
    } catch { return []; }
  })();
  const COLOURS = OWN.length ? OWN.map((_, i) => i) : ['red', 'orange', 'yellow', 'cyan', 'blue', 'purple'];
  const MAX_TEX = gl.getParameter(gl.MAX_TEXTURE_SIZE);

  let seed = Math.floor(Math.random() * 2 ** 32);
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Band widths (in the still image's units, as scripts/make_backgrounds.py) and colours: the six colours dealt in
  // shuffled rounds (each as often, never twice in a row, round the loop too), widths thin / mid / broad at random,
  // never two broad in a row
  function bands(rounds = Math.ceil(18 / COLOURS.length)) {   // about 18 bands, however many colours
    const colours = [];
    if (COLOURS.length === 1) colours.push(...Array(rounds).fill(COLOURS[0]));
    while (colours.length < rounds * COLOURS.length) {
      const deal = [...COLOURS].sort(() => rnd() - 0.5);
      const first = colours.length ? colours[0] : null;
      const last = colours.at(-1);
      const end = colours.length + deal.length === rounds * COLOURS.length;
      if (deal[0] !== last && !(end && deal.at(-1) === first)) colours.push(...deal);
    }
    const out = [];
    for (const colour of colours) {
      const sizes = [[36, 70], [80, 150]];
      if (!(out.at(-1)?.width > 160)) sizes.push([170, 290]);
      const [lo, hi] = sizes[Math.floor(rnd() * sizes.length)];
      out.push({ colour, width: lo + rnd() * (hi - lo) });
    }
    return out;
  }
  const BANDS = bands();
  const TOTAL = BANDS.reduce((sum, b) => sum + b.width, 0);
  const PERIOD = (TOTAL / 1000) * 0.75;                   // the strip's length across the bands, window heights
  const ANGLE = ((14 + rnd() * 20) * Math.PI) / 180;     // the bands run down to the right at 14-34 degrees
  const PHASE = [rnd() * 100, rnd() * 100, rnd() * 100]; // where in the noise the flow starts

  // The bands as a 1-pixel strip that repeats, blurred like the still image (stdDeviation 34), in linear light
  const N = 1024;
  function strip() {
    const style = getComputedStyle(document.body);
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    let px = new Float32Array(N * 3);
    let at = 0;
    let x = 0;
    const dark = document.documentElement.dataset.theme === 'dark';
    for (const b of BANDS) {
      const hex = (OWN.length ? OWN[b.colour] : style.getPropertyValue(`--band-${b.colour}`)).trim().slice(1);
      let rgb = [0, 2, 4].map((k) => lin(parseInt(hex.slice(k, k + 2), 16)));
      if (OWN.length) {
        // to the theme's brightness: scaled down, or mixed with white (in linear light, so the hue holds)
        const Y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        const want = dark ? 0.1 : Math.max(0.4, Y);
        if (Y > want) rgb = rgb.map((c) => (c * want) / Y);
        else if (Y < want) rgb = rgb.map((c) => c + ((want - Y) / (1 - Y)) * (1 - c));
      }
      at += b.width;
      for (const end = Math.round((at / TOTAL) * N); x < end; x += 1) px.set(rgb, x * 3);
    }
    // three passes of a box blur round the loop ≈ a Gaussian
    const r = Math.max(1, Math.round((34 / TOTAL) * N));
    for (let pass = 0; pass < 3; pass += 1) {
      const next = new Float32Array(N * 3);
      for (let c = 0; c < 3; c += 1) {
        let sum = 0;
        for (let k = -r; k <= r; k += 1) sum += px[((k + N) % N) * 3 + c];
        for (let i = 0; i < N; i += 1) {
          next[i * 3 + c] = sum / (2 * r + 1);
          sum += px[((i + r + 1) % N) * 3 + c] - px[((i - r + N) % N) * 3 + c];
        }
      }
      px = next;
    }
    const out = new Float32Array(N * 4);
    for (let i = 0; i < N; i += 1) out.set([px[i * 3], px[i * 3 + 1], px[i * 3 + 2], 1], i * 4);
    return out;
  }

  // ---------- shaders ----------
  // uv is 0-1 over the domain (the window, or the drum all the way round); h is in window heights. Velocity is in
  // cells a second. A place across the bands is kept as an angle's (cos, sin), so it repeats with the strip and
  // blends smoothly where it wraps
  const VERT = `#version 300 es
in vec2 aPos;
uniform vec2 uTexel;
out vec2 vUv, vL, vR, vT, vB;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vL = vUv - vec2(uTexel.x, 0.0); vR = vUv + vec2(uTexel.x, 0.0);
  vT = vUv + vec2(0.0, uTexel.y); vB = vUv - vec2(0.0, uTexel.y);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;
  const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv, vL, vR, vT, vB;
out vec4 o;
uniform float uWrap;   // 1: the domain loops top to bottom
`;
  // 3D gradient noise, read on a cylinder (cyl) whose round is the loop, so it has no seam there
  const NOISE = `
uniform float uLoop, uAspect, uSpan, uTime;
uniform vec3 uPhase;
vec3 hash(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453) * 2.0 - 1.0;
}
float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dot(hash(i), f), dot(hash(i + vec3(1, 0, 0)), f - vec3(1, 0, 0)), u.x),
                 mix(dot(hash(i + vec3(0, 1, 0)), f - vec3(0, 1, 0)), dot(hash(i + vec3(1, 1, 0)), f - vec3(1, 1, 0)), u.x), u.y),
             mix(mix(dot(hash(i + vec3(0, 0, 1)), f - vec3(0, 0, 1)), dot(hash(i + vec3(1, 0, 1)), f - vec3(1, 0, 1)), u.x),
                 mix(dot(hash(i + vec3(0, 1, 1)), f - vec3(0, 1, 1)), dot(hash(i + vec3(1, 1, 1)), f - vec3(1, 1, 1)), u.x), u.y), u.z);
}
vec3 cyl(vec2 h) {
  float r = uLoop / 6.2831853;
  return vec3(h.x, r * cos(h.y / r), r * sin(h.y / r)) + uPhase;
}
vec2 heights(vec2 uv) { return vec2(uv.x * uAspect, uv.y * uSpan); }`;
  const inside = '(c.x >= 0.0 && c.x <= 1.0 && (uWrap > 0.5 || (c.y >= 0.0 && c.y <= 1.0)))';
  const FRAG = {
    // the drifting bands: the plane warped by slowly shifting noise (long waves, then finer), measured across the
    // bands; uAcross is tilted so a loop holds a whole number of strips
    base: `${HEAD}${NOISE}
uniform vec2 uAcross;
uniform float uPeriod;
void main() {
  vec2 h = heights(vUv);
  float t = uTime * 0.05;
  vec3 c = cyl(h);
  vec2 w = 0.14 * vec2(noise(c * 0.45 + vec3(0.6 * t, 3.1, 7.7)), noise(c * 0.45 + vec3(-0.4 * t, 9.4, 2.2)));
  w += 0.2 * vec2(noise(c * 0.9 + vec3(t, 0.0, 0.0)), noise(c * 0.9 + vec3(-0.7 * t, 5.2, 1.3)));
  c = cyl(h + w);
  w += 0.08 * vec2(noise(c * 1.7 + vec3(-t, 2.1, 0.0)), noise(c * 1.7 + vec3(t, 8.3, 4.0)));
  w += 0.025 * vec2(noise(c * 4.1 + vec3(1.5 * t, 0.3, 0.0)), noise(c * 4.1 + vec3(-1.5 * t, 4.4, 6.0)));
  float s = 6.2831853 * dot(h + w, uAcross) / uPeriod;
  o = vec4(cos(s), sin(s), 0.0, 1.0);
}`,
    copy: `${HEAD}
uniform sampler2D uTex;
void main() { o = texture(uTex, vUv); }`,
    // the field carried along the velocity; from outside the domain, the bands; then eased towards them
    advectDye: `${HEAD}
uniform sampler2D uVel, uDye, uBase;
uniform vec2 uSimTexel;
uniform float uDt, uRelax;
void main() {
  vec2 c = vUv - uDt * texture(uVel, vUv).xy * uSimTexel;
  vec2 s = ${inside} ? texture(uDye, c).xy : texture(uBase, c).xy;
  o = vec4(mix(s, texture(uBase, vUv).xy, uRelax), 0.0, 1.0);
}`,
    // the velocity carried along itself, easing towards the ambient current: a slow curl-noise flow
    advectVel: `${HEAD}${NOISE}
uniform sampler2D uVel;
uniform vec2 uSimTexel;
uniform float uDt, uSteer, uAmbient;
float psi(vec2 h) { return noise(cyl(h) * 1.3 + vec3(0.04 * uTime, 0.0, 0.0)); }
void main() {
  vec2 c = vUv - uDt * texture(uVel, vUv).xy * uSimTexel;
  vec2 v = ${inside} ? texture(uVel, c).xy : vec2(0.0);
  vec2 h = heights(vUv);
  float e = 0.01;
  vec2 amb = vec2(psi(h + vec2(0.0, e)) - psi(h - vec2(0.0, e)), psi(h - vec2(e, 0.0)) - psi(h + vec2(e, 0.0))) / (2.0 * e);
  o = vec4(mix(v, amb * uAmbient, uSteer), 0.0, 1.0);
}`,
    // a push: the pointer's move (uForce) or a click's outward burst (uBurst), in a Gaussian round uPoint
    splat: `${HEAD}
uniform sampler2D uVel;
uniform vec2 uPoint, uForce;
uniform float uBurst, uRadius, uAspect, uSpan;
void main() {
  vec2 d = vUv - uPoint;
  if (uWrap > 0.5) d.y -= floor(d.y + 0.5);
  vec2 p = vec2(d.x * uAspect, d.y * uSpan);
  vec2 push = uForce + uBurst * p / (length(p) + 0.0001);
  o = vec4(texture(uVel, vUv).xy + push * exp(-dot(p, p) / uRadius), 0.0, 1.0);
}`,
    curl: `${HEAD}
uniform sampler2D uVel;
void main() {
  float c = (texture(uVel, vR).y - texture(uVel, vL).y) - (texture(uVel, vT).x - texture(uVel, vB).x);
  o = vec4(0.5 * c, 0.0, 0.0, 1.0);
}`,
    vorticity: `${HEAD}
uniform sampler2D uVel, uCurl;
uniform float uCurlK, uDt;
void main() {
  float L = texture(uCurl, vL).x, R = texture(uCurl, vR).x, T = texture(uCurl, vT).x, B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f = f / (length(f) + 0.0001) * uCurlK * C;
  f.y = -f.y;
  o = vec4(texture(uVel, vUv).xy + f * uDt, 0.0, 1.0);
}`,
    divergence: `${HEAD}
uniform sampler2D uVel;
void main() {
  vec2 C = texture(uVel, vUv).xy;
  float L = vL.x < 0.0 ? -C.x : texture(uVel, vL).x;
  float R = vR.x > 1.0 ? -C.x : texture(uVel, vR).x;
  float T = uWrap < 0.5 && vT.y > 1.0 ? -C.y : texture(uVel, vT).y;
  float B = uWrap < 0.5 && vB.y < 0.0 ? -C.y : texture(uVel, vB).y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`,
    scale: `${HEAD}
uniform sampler2D uTex;
uniform float uK;
void main() { o = uK * texture(uTex, vUv); }`,
    pressure: `${HEAD}
uniform sampler2D uP, uDiv;
void main() {
  float s = texture(uP, vL).x + texture(uP, vR).x + texture(uP, vT).x + texture(uP, vB).x;
  o = vec4(0.25 * (s - texture(uDiv, vUv).x), 0.0, 0.0, 1.0);
}`,
    gradient: `${HEAD}
uniform sampler2D uP, uVel;
void main() {
  vec2 g = 0.5 * vec2(texture(uP, vR).x - texture(uP, vL).x, texture(uP, vT).x - texture(uP, vB).x);
  o = vec4(texture(uVel, vUv).xy - g, 0.0, 1.0);
}`,
    // the window's part of the domain, coloured from the strip (sliding slowly along it), linear light to sRGB
    display: `${HEAD}
uniform sampler2D uDye, uStrip;
uniform float uTime, uOffset, uSpan;
void main() {
  vec2 v = texture(uDye, vec2(vUv.x, (vUv.y - uOffset) / uSpan)).xy;
  float s = atan(v.y, v.x) / 6.2831853;
  vec3 c = max(texture(uStrip, vec2(s + uTime * 0.004, 0.5)).rgb, 0.0);
  o = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 1.0);
}`,
  };

  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  };
  const vert = compile(gl.VERTEX_SHADER, VERT);
  const programs = {};
  for (const [name, src] of Object.entries(FRAG)) {
    const prog = gl.createProgram();
    gl.attachShader(prog, vert);
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, src));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i += 1) {
      const { name: u } = gl.getActiveUniform(prog, i);
      uniforms[u] = gl.getUniformLocation(prog, u);
    }
    programs[name] = { prog, uniforms };
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);   // one triangle over the screen
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const stripTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, stripTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const strip1 = { tex: stripTex };

  // ---------- render targets (half floats; the domain repeats top to bottom when it loops) ----------
  const FORMATS = { rg: [gl.RG16F, gl.RG], r: [gl.R16F, gl.RED] };
  function target(w, h, kind, filter, wrapY) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapY ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, FORMATS[kind][0], w, h, 0, FORMATS[kind][1], gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo, w, h, free: () => { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); } };
  }
  function pair(...args) {
    let a = target(...args);
    let b = target(...args);
    return { get read() { return a; }, get write() { return b; }, swap() { [a, b] = [b, a]; }, free() { a.free(); b.free(); } };
  }

  // Runs a program into a target (null: the screen); textures are bound to units in the order given
  function run(name, into, values = {}) {
    const { prog, uniforms } = programs[name];
    gl.useProgram(prog);
    let unit = 0;
    for (const [k, v] of Object.entries({ ...common(), ...values })) {
      const loc = uniforms[k];
      if (loc == null) continue;
      if (v && v.tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.tex); gl.uniform1i(loc, unit); unit += 1; }
      else if (typeof v === 'number') gl.uniform1f(loc, v);
      else gl[`uniform${v.length}fv`](loc, v);
    }
    const w = into ? into.w : canvas.width;
    const h = into ? into.h : canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, into ? into.fbo : null);
    gl.viewport(0, 0, w, h);
    if (uniforms.uTexel) gl.uniform2f(uniforms.uTexel, 1 / w, 1 / h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  let loop = 0;   // the domain's length round the home drum, window heights (0: the window only)
  const span = () => loop || 1;
  // a loop must hold a whole number of strips across it: the bands tilt a little to fit
  const across = () => {
    if (!loop) return [Math.sin(ANGLE), Math.cos(ANGLE)];
    const k = Math.max(1, Math.round((loop * Math.cos(ANGLE)) / PERIOD));
    return [Math.sin(ANGLE), (k * PERIOD) / loop];
  };
  const start = performance.now() - rnd() * 600000;   // the flow's clock starts at a random point
  const now = () => (performance.now() - start) / 1000;
  const common = () => ({
    uWrap: loop ? 1 : 0, uLoop: loop || 8, uSpan: span(), uAspect: canvas.width / canvas.height, uTime: now(), uPhase: PHASE,
  });

  let vel = null;
  let pressure = null;
  let dye = null;
  let base = null;
  let div = null;
  let curl = null;
  let lastBase = -1;
  const drawBase = () => {
    run('base', base, { uAcross: across(), uPeriod: PERIOD });
    lastBase = now();
  };
  const resetDye = () => {
    drawBase();
    run('copy', dye.write, { uTex: base });
    dye.swap();
  };

  function size() {
    canvas.width = Math.max(1, Math.round(innerWidth * devicePixelRatio));
    canvas.height = Math.max(1, Math.round(innerHeight * devicePixelRatio));
    const aspect = canvas.width / canvas.height;
    const rows = (per) => Math.min(MAX_TEX, Math.round(per * span()));
    const cols = (per) => Math.min(MAX_TEX, Math.round(per * aspect));
    const wrap = loop > 0;
    const dyePer = Math.min(DYE, canvas.height);
    for (const t of [vel, pressure, dye, base, div, curl]) t?.free();
    vel = pair(cols(SIM), rows(SIM), 'rg', gl.LINEAR, wrap);
    pressure = pair(cols(SIM), rows(SIM), 'r', gl.NEAREST, wrap);
    div = target(cols(SIM), rows(SIM), 'r', gl.NEAREST, wrap);
    curl = target(cols(SIM), rows(SIM), 'r', gl.NEAREST, wrap);
    base = target(cols(BASE), rows(BASE), 'rg', gl.LINEAR, wrap);
    dye = pair(cols(dyePer), rows(dyePer), 'rg', gl.LINEAR, wrap);
    resetDye();
  }
  const paint = () => {
    gl.bindTexture(gl.TEXTURE_2D, stripTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, N, 1, 0, gl.RGBA, gl.FLOAT, strip());
  };
  paint();
  size();
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  let resizing = 0;
  addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(size, 100); });
  window.Backdrop = {
    offset: 0,
    setLoop(heights) {
      if (Math.abs(heights - loop) < 1e-6) return;
      loop = heights;
      size();
    },
  };

  // ---------- the pointer: every move pushes the fluid along it; a click pushes outward ----------
  // Moves are measured on the screen; where they land is in the domain (on the drum, the part under the pointer)
  const pushes = [];
  let prev = null;
  const screen = (e) => [e.clientX / innerWidth, 1 - e.clientY / innerHeight];
  const domain = ([x, y]) => [x, loop ? ((((y - window.Backdrop.offset) / loop) % 1) + 1) % 1 : y];
  document.addEventListener('pointermove', (e) => {
    const p = screen(e);
    if (prev && pushes.length < 64 && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.25) {
      const k = PUSH * SIM;   // cells a second per window height moved
      pushes.push({ point: domain(p), force: [(p[0] - prev[0]) * (innerWidth / innerHeight) * k, (p[1] - prev[1]) * k], burst: 0 });
    }
    prev = p;
  }, { passive: true });
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget) prev = null; });   // left the window
  document.addEventListener('pointerdown', (e) => {
    pushes.push({ point: domain(screen(e)), force: [0, 0], burst: BURST * SIM, radius: 3 * RADIUS });
  }, { passive: true });

  // ---------- each frame ----------
  let last = performance.now();
  let stopped = false;
  function frame(ms) {
    if (stopped) return;
    requestAnimationFrame(frame);
    const dt = Math.min(1 / 30, Math.max(0.001, (ms - last) / 1000));
    last = ms;
    const simTexel = [1 / vel.read.w, 1 / vel.read.h];
    if (now() - lastBase > 1 / 30) drawBase();   // the bands drift slowly: 30 redraws a second is plenty

    for (const p of pushes.splice(0)) {
      run('splat', vel.write, { uVel: vel.read, uPoint: p.point, uForce: p.force, uBurst: p.burst, uRadius: p.radius ?? RADIUS });
      vel.swap();
    }
    run('curl', curl, { uVel: vel.read });
    run('vorticity', vel.write, { uVel: vel.read, uCurl: curl, uCurlK: CURL, uDt: dt });
    vel.swap();
    run('divergence', div, { uVel: vel.read });
    run('scale', pressure.write, { uTex: pressure.read, uK: 0.8 });
    pressure.swap();
    for (let i = 0; i < PRESSURE_STEPS; i += 1) {
      run('pressure', pressure.write, { uP: pressure.read, uDiv: div });
      pressure.swap();
    }
    run('gradient', vel.write, { uP: pressure.read, uVel: vel.read });
    vel.swap();
    run('advectVel', vel.write, { uVel: vel.read, uSimTexel: simTexel, uDt: dt, uSteer: 1 - Math.exp(-dt * STEER), uAmbient: AMBIENT * SIM });
    vel.swap();
    run('advectDye', dye.write, { uVel: vel.read, uDye: dye.read, uBase: base, uSimTexel: simTexel, uDt: dt, uRelax: 1 - Math.exp(-dt / TAU) });
    dye.swap();
    run('display', null, { uDye: dye.read, uStrip: strip1, uOffset: window.Backdrop.offset });
    canvas.classList.add('on');
  }
  canvas.addEventListener('webglcontextlost', () => { stopped = true; canvas.remove(); });   // the still image shows
  canvas.className = 'bg-liquid';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  requestAnimationFrame(frame);
})();
