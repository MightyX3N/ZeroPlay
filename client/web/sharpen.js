// "Sharpen picture" in browsers: AMD FidelityFX Super Resolution 1 on a WebGL2 canvas laid over
// the video. The same EASU and RCAS shaders as the Android player (Sharpen.kt): a GLSL ES port
// of ffx_fsr1.h (the 32-bit float paths) from https://github.com/GPUOpen-Effects/FidelityFX-FSR:
//
// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without
// restriction, including without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions: The above copyright notice
// and this permission notice shall be included in all copies or substantial portions of the
// Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE
// AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
(() => {
  const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
  const EASU = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 inSize;
uniform vec2 outSize;
out vec4 color;

vec3 tap(ivec2 p) { return texelFetch(src, clamp(p, ivec2(0), ivec2(inSize) - 1), 0).rgb; }
float rcpLo(float x) { return 1.0 / x; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void easuTap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c) {
  vec2 v;
  v.x = (off.x * ( dir.x)) + (off.y * dir.y);
  v.y = (off.x * (-dir.y)) + (off.y * dir.x);
  v *= len;
  float d2 = v.x * v.x + v.y * v.y;
  d2 = min(d2, clp);
  float wB = (2.0 / 5.0) * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = (25.0 / 16.0) * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  aC += c * w;
  aW += w;
}

void easuSet(inout vec2 dir, inout float len, vec2 pp, int corner, float lA, float lB, float lC, float lD, float lE) {
  float w = 0.0;
  if (corner == 0) w = (1.0 - pp.x) * (1.0 - pp.y);
  if (corner == 1) w = pp.x * (1.0 - pp.y);
  if (corner == 2) w = (1.0 - pp.x) * pp.y;
  if (corner == 3) w = pp.x * pp.y;
  float dc = lD - lC;
  float cb = lC - lB;
  float lenX = max(abs(dc), abs(cb));
  lenX = rcpLo(lenX);
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX *= lenX;
  len += lenX * w;
  float ec = lE - lC;
  float ca = lC - lA;
  float lenY = max(abs(ec), abs(ca));
  lenY = rcpLo(lenY);
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY *= lenY;
  len += lenY * w;
}

void main() {
  // Output pixel (top row first, as the shader's maths expects).
  vec2 ip = vec2(gl_FragCoord.x - 0.5, outSize.y - gl_FragCoord.y - 0.5);
  vec2 pp = ip * (inSize / outSize) + (0.5 * inSize / outSize - 0.5);
  vec2 fp = floor(pp);
  pp -= fp;
  ivec2 f0 = ivec2(fp);
  // Input rows are bottom-up in the texture.
  #define T(DX, DY) tap(ivec2(f0.x + (DX), int(inSize.y) - 1 - (f0.y + (DY))))
  vec3 b = T(0, -1), c = T(1, -1);
  vec3 e = T(-1, 0), f = T(0, 0), g = T(1, 0), h = T(2, 0);
  vec3 i = T(-1, 1), j = T(0, 1), k = T(1, 1), l = T(2, 1);
  vec3 n = T(0, 2), o = T(1, 2);
  float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(f), gL = luma(g), hL = luma(h);
  float iL = luma(i), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(o);
  vec2 dir = vec2(0.0);
  float len = 0.0;
  easuSet(dir, len, pp, 0, bL, eL, fL, gL, jL);
  easuSet(dir, len, pp, 1, cL, fL, gL, hL, kL);
  easuSet(dir, len, pp, 2, fL, iL, jL, kL, nL);
  easuSet(dir, len, pp, 3, gL, jL, kL, lL, oL);
  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < (1.0 / 32768.0);
  dirR = inversesqrt(dirR);
  dirR = zro ? 1.0 : dirR;
  dir.x = zro ? 1.0 : dir.x;
  dir *= vec2(dirR);
  len = len * 0.5;
  len *= len;
  float stretch = (dir.x * dir.x + dir.y * dir.y) * rcpLo(max(abs(dir.x), abs(dir.y)));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = rcpLo(lob);
  vec3 min4 = min(min(min(f, g), j), k);
  vec3 max4 = max(max(max(f, g), j), k);
  vec3 aC = vec3(0.0);
  float aW = 0.0;
  easuTap(aC, aW, vec2( 0.0, -1.0) - pp, dir, len2, lob, clp, b);
  easuTap(aC, aW, vec2( 1.0, -1.0) - pp, dir, len2, lob, clp, c);
  easuTap(aC, aW, vec2(-1.0,  1.0) - pp, dir, len2, lob, clp, i);
  easuTap(aC, aW, vec2( 0.0,  1.0) - pp, dir, len2, lob, clp, j);
  easuTap(aC, aW, vec2( 0.0,  0.0) - pp, dir, len2, lob, clp, f);
  easuTap(aC, aW, vec2(-1.0,  0.0) - pp, dir, len2, lob, clp, e);
  easuTap(aC, aW, vec2( 1.0,  1.0) - pp, dir, len2, lob, clp, k);
  easuTap(aC, aW, vec2( 2.0,  1.0) - pp, dir, len2, lob, clp, l);
  easuTap(aC, aW, vec2( 2.0,  0.0) - pp, dir, len2, lob, clp, h);
  easuTap(aC, aW, vec2( 1.0,  0.0) - pp, dir, len2, lob, clp, g);
  easuTap(aC, aW, vec2( 1.0,  2.0) - pp, dir, len2, lob, clp, o);
  easuTap(aC, aW, vec2( 0.0,  2.0) - pp, dir, len2, lob, clp, n);
  color = vec4(min(max4, max(min4, aC * (1.0 / aW))), 1.0);
}`;
  const RCAS = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform float sharpness;
uniform float outH;
out vec4 color;
#define FSR_RCAS_LIMIT (0.25 - (1.0 / 16.0))
vec3 at(ivec2 p) { return texelFetch(src, clamp(p, ivec2(0), textureSize(src, 0) - 1), 0).rgb; }
float min3(float a, float b, float c) { return min(a, min(b, c)); }
float max3(float a, float b, float c) { return max(a, max(b, c)); }
void main() {
  ivec2 sp = ivec2(gl_FragCoord.xy);
  // Texture rows go up: "above" is +1.
  vec3 b = at(sp + ivec2(0, 1));
  vec3 d = at(sp + ivec2(-1, 0));
  vec3 e = at(sp);
  vec3 f = at(sp + ivec2(1, 0));
  vec3 h = at(sp + ivec2(0, -1));
  float mn4R = min(min3(b.r, d.r, f.r), h.r);
  float mn4G = min(min3(b.g, d.g, f.g), h.g);
  float mn4B = min(min3(b.b, d.b, f.b), h.b);
  float mx4R = max(max3(b.r, d.r, f.r), h.r);
  float mx4G = max(max3(b.g, d.g, f.g), h.g);
  float mx4B = max(max3(b.b, d.b, f.b), h.b);
  vec2 peakC = vec2(1.0, -1.0 * 4.0);
  float hitMinR = min(mn4R, e.r) * (1.0 / (4.0 * mx4R));
  float hitMinG = min(mn4G, e.g) * (1.0 / (4.0 * mx4G));
  float hitMinB = min(mn4B, e.b) * (1.0 / (4.0 * mx4B));
  float hitMaxR = (peakC.x - max(mx4R, e.r)) * (1.0 / (4.0 * mn4R + peakC.y));
  float hitMaxG = (peakC.x - max(mx4G, e.g)) * (1.0 / (4.0 * mn4G + peakC.y));
  float hitMaxB = (peakC.x - max(mx4B, e.b)) * (1.0 / (4.0 * mn4B + peakC.y));
  float lobeR = max(-hitMinR, hitMaxR);
  float lobeG = max(-hitMinG, hitMaxG);
  float lobeB = max(-hitMinB, hitMaxB);
  float lobe = max(-FSR_RCAS_LIMIT, min(max3(lobeR, lobeG, lobeB), 0.0)) * sharpness;
  float rcpL = 1.0 / (4.0 * lobe + 1.0);
  color = vec4((lobe * b + lobe * d + lobe * h + lobe * f + e) * rcpL, 1.0);
}`;
  // When the screen is not larger than the stream there is nothing to upscale: a plain copy.
  const COPY = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 outSize;
out vec4 color;
void main() { color = texture(src, gl_FragCoord.xy / outSize); }`;

  function program(gl, f) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, f]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
    return p;
  }

  function texture(gl, filter) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Starts drawing [stream] sharpened onto [canvas]. Returns a function that stops it, or null without WebGL2. */
  function start(canvas, stream) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, desynchronized: true });
    if (!gl) return null;
    const easu = program(gl, EASU), rcas = program(gl, RCAS), copy = program(gl, COPY);
    const src = texture(gl, gl.LINEAR), mid = texture(gl, gl.NEAREST);
    const fbo = gl.createFramebuffer();
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = stream;
    video.play().catch(() => {});
    let w = 0, h = 0, stopped = false;

    function draw() {
      if (stopped) return;
      next();
      const inW = video.videoWidth, inH = video.videoHeight;
      if (!inW || !inH) return;
      const dpr = window.devicePixelRatio || 1;
      const outW = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const outH = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== outW || canvas.height !== outH) { canvas.width = outW; canvas.height = outH; }
      if (w !== outW || h !== outH) {
        w = outW; h = outH;
        gl.bindTexture(gl.TEXTURE_2D, mid);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mid, 0);
      }
      // The stream's picture, rows bottom-up like the Android player's copy pass.
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
      // 1. EASU: upscale to the screen's size (or a plain copy when it isn't larger).
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h);
      const up = w > inW || h > inH ? easu : copy;
      gl.useProgram(up);
      gl.uniform1i(gl.getUniformLocation(up, 'src'), 0);
      if (up === easu) gl.uniform2f(gl.getUniformLocation(up, 'inSize'), inW, inH);
      gl.uniform2f(gl.getUniformLocation(up, 'outSize'), w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // 2. RCAS: sharpen onto the canvas, at AMD's default strength.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(rcas);
      gl.bindTexture(gl.TEXTURE_2D, mid);
      gl.uniform1i(gl.getUniformLocation(rcas, 'src'), 0);
      gl.uniform1f(gl.getUniformLocation(rcas, 'sharpness'), Math.pow(2, -0.2));
      gl.uniform1f(gl.getUniformLocation(rcas, 'outH'), h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
    }
    let frames = 0;
    // A new picture as soon as the browser has one, where it can say so.
    const next = 'requestVideoFrameCallback' in video
      ? () => video.requestVideoFrameCallback(draw)
      : () => requestAnimationFrame(draw);
    next();
    canvas.zpFrames = () => frames;
    return () => {
      stopped = true;
      video.srcObject = null;
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    };
  }

  window.zpSharpen = { start };
})();
