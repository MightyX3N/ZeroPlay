package dk.zeroplay.app

import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES30
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import java.util.concurrent.CountDownLatch

/**
 * "Sharpen picture": AMD FidelityFX Super Resolution 1 between the decoder and the screen.
 *
 * The decoder draws into [input]. Each picture then goes through three passes on the GPU:
 * a copy into a normal texture, EASU (edge-adaptive upscaling to the screen's size) and RCAS
 * (contrast-adaptive sharpening) onto the SurfaceView.
 *
 * The EASU and RCAS shaders are a GLSL ES port of ffx_fsr1.h (the 32-bit float paths) from
 * https://github.com/GPUOpen-Effects/FidelityFX-FSR:
 *
 * Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions: The above copyright notice
 * and this permission notice shall be included in all copies or substantial portions of the
 * Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE
 * AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
class Sharpen(private val window: Surface, private val outW: Int, private val outH: Int) {
    private val thread = HandlerThread("zeroplay-sharpen").apply { start() }
    private val gl = Handler(thread.looper)
    lateinit var input: Surface
        private set
    private lateinit var texture: SurfaceTexture
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var context: EGLContext = EGL14.EGL_NO_CONTEXT
    private var surface: EGLSurface = EGL14.EGL_NO_SURFACE
    private var oes = 0
    private var copyProg = 0
    private var easuProg = 0
    private var rcasProg = 0
    private val fbo = IntArray(2)
    private val tex = IntArray(2)
    private var inW = 1920
    private var inH = 1080
    private val matrix = FloatArray(16)

    init {
        val ready = CountDownLatch(1)
        var failed: Throwable? = null
        gl.post {
            try {
                setup()
            } catch (e: Throwable) {
                failed = e
                cleanup()
            } finally {
                ready.countDown()
            }
        }
        ready.await()
        // Without a working GPU path the player shows the picture unsharpened.
        failed?.let { throw RuntimeException("sharpen", it) }
    }

    private fun setup() {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        val v = IntArray(2)
        EGL14.eglInitialize(display, v, 0, v, 1)
        val attrs = intArrayOf(
            EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR, EGL14.EGL_NONE,
        )
        val configs = arrayOfNulls<EGLConfig>(1)
        val n = IntArray(1)
        EGL14.eglChooseConfig(display, attrs, 0, configs, 0, 1, n, 0)
        context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0)
        surface = EGL14.eglCreateWindowSurface(display, configs[0], window, intArrayOf(EGL14.EGL_NONE), 0)
        EGL14.eglMakeCurrent(display, surface, surface, context)
        // Show each picture as soon as it is ready, not at the next vsync's leisure.
        EGL14.eglSwapInterval(display, 0)

        val t = IntArray(1)
        GLES30.glGenTextures(1, t, 0)
        oes = t[0]
        GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oes)
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST)
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST)
        texture = SurfaceTexture(oes)
        texture.setDefaultBufferSize(inW, inH)
        texture.setOnFrameAvailableListener({ draw() }, gl)
        input = Surface(texture)

        copyProg = program(VERTEX, COPY)
        easuProg = program(VERTEX, EASU)
        rcasProg = program(VERTEX, RCAS)
        GLES30.glGenFramebuffers(2, fbo, 0)
        GLES30.glGenTextures(2, tex, 0)
        allocate()
    }

    /** The decoded picture's size changed (the stream's resolution). */
    fun inputSize(w: Int, h: Int) = gl.post {
        if (w == inW && h == inH) return@post
        inW = w; inH = h
        texture.setDefaultBufferSize(w, h)
        allocate()
    }

    private fun allocate() {
        val sizes = arrayOf(Pair(inW, inH), Pair(outW, outH))
        for (i in 0..1) {
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex[i])
            GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, sizes[i].first, sizes[i].second, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST)
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo[i])
            GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, tex[i], 0)
        }
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    }

    private fun draw() {
        texture.updateTexImage()
        texture.getTransformMatrix(matrix)
        // 1. Copy the decoder's picture into a normal texture.
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo[0])
        GLES30.glViewport(0, 0, inW, inH)
        GLES30.glUseProgram(copyProg)
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
        GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oes)
        GLES30.glUniformMatrix4fv(GLES30.glGetUniformLocation(copyProg, "st"), 1, false, matrix, 0)
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
        // 2. EASU: upscale to the screen's size.
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo[1])
        GLES30.glViewport(0, 0, outW, outH)
        GLES30.glUseProgram(easuProg)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex[0])
        GLES30.glUniform2f(GLES30.glGetUniformLocation(easuProg, "inSize"), inW.toFloat(), inH.toFloat())
        GLES30.glUniform2f(GLES30.glGetUniformLocation(easuProg, "outSize"), outW.toFloat(), outH.toFloat())
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
        // 3. RCAS: sharpen onto the screen.
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
        GLES30.glViewport(0, 0, outW, outH)
        GLES30.glUseProgram(rcasProg)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex[1])
        // AMD's default strength: 0.2 stops below the maximum.
        GLES30.glUniform1f(GLES30.glGetUniformLocation(rcasProg, "sharpness"), Math.pow(2.0, -0.2).toFloat())
        GLES30.glUniform1f(GLES30.glGetUniformLocation(rcasProg, "outH"), outH.toFloat())
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
        EGL14.eglSwapBuffers(display, surface)
    }

    private fun shader(type: Int, source: String): Int {
        val s = GLES30.glCreateShader(type)
        GLES30.glShaderSource(s, source)
        GLES30.glCompileShader(s)
        val ok = IntArray(1)
        GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0)
        if (ok[0] == 0) throw RuntimeException("shader: " + GLES30.glGetShaderInfoLog(s))
        return s
    }

    private fun program(v: String, f: String): Int {
        val p = GLES30.glCreateProgram()
        GLES30.glAttachShader(p, shader(GLES30.GL_VERTEX_SHADER, v))
        GLES30.glAttachShader(p, shader(GLES30.GL_FRAGMENT_SHADER, f))
        GLES30.glLinkProgram(p)
        return p
    }

    fun release() {
        gl.post { cleanup() }
    }

    /** On the GL thread: gives the window back (so the decoder can draw on it) and stops. */
    private fun cleanup() {
        if (::input.isInitialized) input.release()
        if (::texture.isInitialized) texture.release()
        if (display != EGL14.EGL_NO_DISPLAY) {
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface)
            if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
            EGL14.eglTerminate(display)
        }
        thread.quitSafely()
    }

    companion object {
        /** One triangle covering the screen; uv 0..1 over it. */
        const val VERTEX = """#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}"""

        const val COPY = """#version 300 es
#extension GL_OES_EGL_image_external_essl3 : require
precision highp float;
uniform samplerExternalOES src;
uniform mat4 st;
in vec2 uv;
out vec4 color;
void main() { color = texture(src, (st * vec4(uv, 0.0, 1.0)).xy); }"""

        /** FsrEasuF, with textureGather written as four texelFetch calls (ES 3.0 has no gather). */
        const val EASU = """#version 300 es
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
}"""

        /** FsrRcasF (no denoise). */
        const val RCAS = """#version 300 es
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
}"""
    }
}
