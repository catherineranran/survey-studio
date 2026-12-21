// Draws a video picture around the viewer for VR headsets (WebGL 2): the frame is a patch of
// an equirectangular picture `span` degrees across (180 for VR180), on a dome of
// GRID × GRID cells. Without depth the dome is far away and drawn without the eyes' own
// positions, so both eyes see the same picture at infinity (mono VR180). With a depth layer
// (VideoManifest.depth: grey rows below the picture, white = near), each point of the dome
// is pushed out to its own distance, so the two eyes see it from slightly different places
// (stereo) and moving the head shows parallax.

export interface DomePicture {
  /** Degrees across; the picture's height follows from its aspect. */
  span: number;
  /** Frame size in pixels, depth rows included. */
  width: number;
  height: number;
  /** See VideoManifest.depth. */
  depth?: { rows: number; near: number; far: number } | null;
}

const GRID = 192;
/** Texels kept clear of the seam between picture and depth (video compression blurs across it). */
const SEAM = 3;

const DOME_VS = `#version 300 es
layout(location = 0) in vec2 a_uv;   // place on the picture: x across, y down, both 0..1
uniform mat4 u_proj;
uniform mat4 u_view;
uniform vec2 u_span;                 // angular width and height (radians)
uniform float u_crop;                // share of the frame's height that is picture
uniform vec3 u_depth;                // x: 1 = use depth; y: 1/far; z: 1/near - 1/far
uniform float u_texel;               // one texel's height in texture coordinates
uniform sampler2D u_tex;
out vec2 v_tc;
void main() {
  float lon = (a_uv.x - 0.5) * u_span.x;
  float lat = (0.5 - a_uv.y) * u_span.y;
  vec3 dir = vec3(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));
  v_tc = vec2(a_uv.x, a_uv.y * u_crop);
  float r = 100.0;
  if (u_depth.x > 0.5) {
    float ty = clamp(u_crop + a_uv.y * (1.0 - u_crop), u_crop + ${SEAM.toFixed(1)} * u_texel, 1.0 - 0.5 * u_texel);
    float n = textureLod(u_tex, vec2(a_uv.x, ty), 0.0).r;
    r = 1.0 / (u_depth.y + clamp(n, 0.0, 1.0) * u_depth.z);
  }
  gl_Position = u_proj * u_view * vec4(dir * r, 1.0);
}`;

// highp: on headsets' mobile GPUs mediump is 16-bit, too coarse to address texels of a
// 2000–3000 px frame (the picture would look blocky).
const DOME_FS = `#version 300 es
precision highp float;
in vec2 v_tc;
uniform sampler2D u_tex;
uniform float u_bottom;              // lowest texture row of the picture
uniform float u_ready;
out vec4 o;
void main() {
  if (u_ready < 0.5) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  o = vec4(texture(u_tex, vec2(v_tc.x, min(v_tc.y, u_bottom))).rgb, 1.0);
}`;

const PANEL_VS = `#version 300 es
layout(location = 0) in vec2 a_p;
uniform mat4 u_proj;
uniform mat4 u_view;
uniform mat4 u_model;
uniform vec2 u_size;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_p.x * 0.5 + 0.5, 0.5 - a_p.y * 0.5);
  gl_Position = u_proj * u_view * u_model * vec4(a_p * u_size * 0.5, 0.0, 1.0);
}`;

const PANEL_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 o;
void main() { o = texture(u_tex, v_uv); }`;

/* ------------------------------------------------------------ 4 × 4 matrices (column-major, as WebGL wants) */

export type Mat4 = Float32Array;

export function mul4(a: ArrayLike<number>, b: ArrayLike<number>): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}

/** Rotation about +Y (a turn to the left for a > 0), then a move. */
export function poseY(a: number, x = 0, y = 0, z = 0): Mat4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1]);
}

export function rotX(a: number): Mat4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

export function translate(x: number, y: number, z: number): Mat4 {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

export function perspective(fovY: number, aspect: number, near = 0.05, far = 500): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

/** The same matrix without its move: the eye at the centre of the dome, looking the same way. */
export function withoutMove(m: ArrayLike<number>): Mat4 {
  const o = Float32Array.from(m);
  o[12] = 0;
  o[13] = 0;
  o[14] = 0;
  return o;
}

/* ------------------------------------------------------------ the dome */

export class Dome {
  private gl: WebGL2RenderingContext;
  private dome: { prog: WebGLProgram; vao: WebGLVertexArrayObject; count: number; u: Record<string, WebGLUniformLocation | null> };
  private panel: { prog: WebGLProgram; vao: WebGLVertexArrayObject; u: Record<string, WebGLUniformLocation | null>; tex: WebGLTexture; size: [number, number] | null };
  private hud: { tex: WebGLTexture; size: [number, number] | null; place: 'center' | 'left' | 'right'; key: string };
  private tex: WebGLTexture;
  private pic: DomePicture = { span: 180, width: 1, height: 1, depth: null };
  private ready = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const prog = link(gl, DOME_VS, DOME_FS);
    const uv = new Float32Array((GRID + 1) * (GRID + 1) * 2);
    for (let y = 0, k = 0; y <= GRID; y++)
      for (let x = 0; x <= GRID; x++) {
        uv[k++] = x / GRID;
        uv[k++] = y / GRID;
      }
    const idx = new Uint32Array(GRID * GRID * 6);
    for (let y = 0, k = 0; y < GRID; y++)
      for (let x = 0; x < GRID; x++) {
        const a = y * (GRID + 1) + x;
        const b = a + GRID + 1;
        idx.set([a, b, a + 1, a + 1, b, b + 1], k);
        k += 6;
      }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.dome = { prog, vao, count: idx.length, u: uniforms(gl, prog, ['u_proj', 'u_view', 'u_span', 'u_crop', 'u_depth', 'u_texel', 'u_tex', 'u_bottom', 'u_ready']) };

    const pprog = link(gl, PANEL_VS, PANEL_FS);
    const pvao = gl.createVertexArray()!;
    gl.bindVertexArray(pvao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.panel = { prog: pprog, vao: pvao, u: uniforms(gl, pprog, ['u_proj', 'u_view', 'u_model', 'u_size', 'u_tex']), tex: newTexture(gl), size: null };
    this.hud = { tex: newTexture(gl), size: null, place: 'center', key: '' };

    this.tex = newTexture(gl);
  }

  setPicture(p: DomePicture) {
    this.pic = p;
  }

  /** Whether drawing with depth is possible for this picture. */
  get hasDepth(): boolean {
    const d = this.pic.depth;
    return !!d && d.rows > 0 && d.rows < this.pic.height && d.near > 0 && d.far > d.near;
  }

  /** Takes the video's current frame. Throws if the browser can't (a video from a site that doesn't allow it). */
  upload(video: HTMLVideoElement) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
    this.ready = true;
  }

  /** A message on a panel in front of the viewer (fixed in the picture's space), or none. */
  setPanel(lines: string[] | null) {
    if (!lines || !lines.length) {
      this.panel.size = null;
      return;
    }
    const c = paintPanel(lines);
    this.texImage(this.panel.tex, c);
    this.panel.size = [1.4, (1.4 * c.height) / c.width];
  }

  /**
   * A message that stays in view wherever the viewer looks (it moves with the head), or none:
   * in the middle, with an optional bar for a hold's progress (0..1); or at the left or right
   * edge with an arrow pointing that way. Repeated calls with the same content cost nothing.
   */
  setHud(lines: string[] | null, place: 'center' | 'left' | 'right' = 'center', progress: number | null = null) {
    const key = lines && lines.length ? JSON.stringify([lines, place, progress === null ? null : Math.round(progress * 20)]) : '';
    if (key === this.hud.key) return;
    this.hud.key = key;
    if (!key) {
      this.hud.size = null;
      return;
    }
    const c = paintPanel(lines!, { progress, arrow: place === 'center' ? null : place });
    this.texImage(this.hud.tex, c);
    const w = place === 'center' ? 1.2 : 0.6;
    this.hud.size = [w, (w * c.height) / c.width];
    this.hud.place = place;
  }

  private texImage(tex: WebGLTexture, c: HTMLCanvasElement) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  }

  /** Draws the head-locked message for one eye; `eye` maps the head's space to that eye's. */
  drawHud(proj: ArrayLike<number>, eye: ArrayLike<number>) {
    if (!this.hud.size) return;
    const place = this.hud.place;
    const model = place === 'center' ? translate(0, -0.08, -1.6) : translate(place === 'left' ? -0.42 : 0.42, -0.18, -1.5);
    this.drawQuad(this.hud.tex, this.hud.size, proj, eye, model);
  }

  private drawQuad(tex: WebGLTexture, size: [number, number], proj: ArrayLike<number>, view: ArrayLike<number>, model: Mat4) {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.panel.prog);
    const pu = this.panel.u;
    gl.uniformMatrix4fv(pu.u_proj, false, proj as Float32Array);
    gl.uniformMatrix4fv(pu.u_view, false, view as Float32Array);
    gl.uniformMatrix4fv(pu.u_model, false, model);
    gl.uniform2f(pu.u_size, size[0], size[1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(pu.u_tex, 0);
    gl.bindVertexArray(this.panel.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /**
   * Draws the dome (and the panel, 2 m ahead of the dome's centre) for one eye. `view` maps
   * the dome's space to the eye's. With `depth` off, pass a view without its move
   * (withoutMove), so the picture sits at infinity for both eyes.
   */
  draw(proj: ArrayLike<number>, view: ArrayLike<number>, depth: boolean) {
    const gl = this.gl;
    const p = this.pic;
    const crop = this.hasDepth ? (p.height - p.depth!.rows) / p.height : 1;
    const texel = 1 / Math.max(1, p.height);
    const hSpan = (Math.min(p.span, 360) * Math.PI) / 180;
    const vSpan = Math.min(Math.PI, (hSpan * (p.height * crop)) / Math.max(1, p.width));
    const useDepth = depth && this.hasDepth;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.dome.prog);
    const u = this.dome.u;
    gl.uniformMatrix4fv(u.u_proj, false, proj as Float32Array);
    gl.uniformMatrix4fv(u.u_view, false, view as Float32Array);
    gl.uniform2f(u.u_span, hSpan, vSpan);
    gl.uniform1f(u.u_crop, crop);
    if (useDepth) {
      const d = p.depth!;
      gl.uniform3f(u.u_depth, 1, 1 / d.far, 1 / d.near - 1 / d.far);
    } else gl.uniform3f(u.u_depth, 0, 0, 0);
    gl.uniform1f(u.u_texel, texel);
    gl.uniform1f(u.u_bottom, crop < 1 ? crop - SEAM * texel : 1);
    gl.uniform1f(u.u_ready, this.ready ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(u.u_tex, 0);
    gl.bindVertexArray(this.dome.vao);
    gl.drawElements(gl.TRIANGLES, this.dome.count, gl.UNSIGNED_INT, 0);

    gl.bindVertexArray(null);
    if (this.panel.size) this.drawQuad(this.panel.tex, this.panel.size, proj, view, translate(0, 0, -2));
  }
}

/** Breaks a text into rows no wider than `max` in the context's font, about equally long. */
function wrap(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const fit = (width: number) => {
    const rows: string[] = [];
    let row = '';
    for (const word of text.split(' ')) {
      const longer = row ? `${row} ${word}` : word;
      if (row && g.measureText(longer).width > width) {
        rows.push(row);
        row = word;
      } else row = longer;
    }
    return row ? [...rows, row] : rows;
  };
  const n = fit(max).length;
  // The narrowest width that needs no more rows leaves no lonely word on the last one.
  let narrow = 0;
  let wide = max;
  while (n > 1 && wide - narrow > 8) {
    const mid = (narrow + wide) / 2;
    if (fit(mid).length > n) narrow = mid;
    else wide = mid;
  }
  return fit(wide);
}

/**
 * A panel's picture: dark rounded box, the first line bold. Optionally a bar showing a
 * hold's progress, or an arrow at one side pointing that way.
 */
function paintPanel(lines: string[], opts: { progress?: number | null; arrow?: 'left' | 'right' | null } = {}): HTMLCanvasElement {
  const arrow = opts.arrow ?? null;
  const bar = typeof opts.progress === 'number';
  const W = arrow ? 640 : 1024;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = (i: number) => `${i === 0 ? 600 : 400} ${i === 0 ? (arrow ? 44 : 52) : 40}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  // Without an arrow, long lines wrap: rows of one line sit closer together than lines.
  const rows: { text: string; line: number; y: number }[] = [];
  if (!arrow)
    lines.forEach((line, i) => {
      g.font = font(i);
      wrap(g, line, W - 100).forEach((text, k) => {
        const last = rows[rows.length - 1];
        rows.push({ text, line: i, y: last ? last.y + (k ? (i ? 54 : 64) : 76) : 80 });
      });
    });
  const H = (arrow ? 130 + 76 * (lines.length - 1) : rows[rows.length - 1].y + 80) + (bar ? 56 : 0);
  c.width = W;
  c.height = H;
  g.fillStyle = 'rgba(18, 22, 28, 0.88)';
  const r = 36;
  g.beginPath();
  g.moveTo(r, 0);
  g.arcTo(W, 0, W, H, r);
  g.arcTo(W, H, 0, H, r);
  g.arcTo(0, H, 0, 0, r);
  g.arcTo(0, 0, W, 0, r);
  g.fill();
  g.fillStyle = '#f4f6f8';
  g.textBaseline = 'middle';
  if (arrow) {
    // ‹ text   or   text ›
    g.font = `700 88px system-ui, -apple-system, "Segoe UI", sans-serif`;
    g.textAlign = 'center';
    g.fillText(arrow === 'left' ? '‹' : '›', arrow === 'left' ? 60 : W - 60, H / 2 - 6);
    g.textAlign = arrow === 'left' ? 'left' : 'right';
    lines.forEach((line, i) => {
      g.font = font(i);
      g.fillText(line, arrow === 'left' ? 120 : W - 120, H / 2 + 76 * (i - (lines.length - 1) / 2), W - 160);
    });
  } else {
    g.textAlign = 'center';
    for (const r of rows) {
      g.font = font(r.line);
      g.fillText(r.text, W / 2, r.y, W - 80);
    }
  }
  if (bar) {
    const y = H - 52;
    const x0 = 120;
    const w = W - 240;
    g.fillStyle = 'rgba(244, 246, 248, 0.22)';
    g.fillRect(x0, y, w, 12);
    g.fillStyle = '#7fd1c1';
    g.fillRect(x0, y, w * Math.max(0, Math.min(1, opts.progress!)), 12);
  }
  return c;
}

function newTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
  return p;
}

function uniforms(gl: WebGL2RenderingContext, p: WebGLProgram, names: string[]) {
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const n of names) u[n] = gl.getUniformLocation(p, n);
  return u;
}
