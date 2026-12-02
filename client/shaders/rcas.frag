// FSR 1 RCAS (no denoise) for Windows and Linux (see NOTICE.txt), run after easu.frag.
#version 460 core
#include <flutter/runtime_effect.glsl>
precision highp float;

uniform vec2 uSize;       // set by Flutter: the picture's size on screen, in pixels
uniform float sharpness;  // AMD's default: 2^-0.2
uniform sampler2D uTexture;
out vec4 fragColor;

vec3 at(vec2 p) {
  p = clamp(p, vec2(0.0), uSize - 1.0);
  return texture(uTexture, (p + 0.5) / uSize).rgb;
}
float lo3(float a, float b, float c) { return min(a, min(b, c)); }
float hi3(float a, float b, float c) { return max(a, max(b, c)); }

void main() {
  vec2 sp = floor(FlutterFragCoord().xy);
  vec3 b = at(sp + vec2(0.0, -1.0));
  vec3 d = at(sp + vec2(-1.0, 0.0));
  vec3 e = at(sp);
  vec3 f = at(sp + vec2(1.0, 0.0));
  vec3 h = at(sp + vec2(0.0, 1.0));
  float mn4R = min(lo3(b.r, d.r, f.r), h.r);
  float mn4G = min(lo3(b.g, d.g, f.g), h.g);
  float mn4B = min(lo3(b.b, d.b, f.b), h.b);
  float mx4R = max(hi3(b.r, d.r, f.r), h.r);
  float mx4G = max(hi3(b.g, d.g, f.g), h.g);
  float mx4B = max(hi3(b.b, d.b, f.b), h.b);
  float hitMinR = min(mn4R, e.r) / (4.0 * mx4R);
  float hitMinG = min(mn4G, e.g) / (4.0 * mx4G);
  float hitMinB = min(mn4B, e.b) / (4.0 * mx4B);
  float hitMaxR = (1.0 - max(mx4R, e.r)) / (4.0 * mn4R - 4.0);
  float hitMaxG = (1.0 - max(mx4G, e.g)) / (4.0 * mn4G - 4.0);
  float hitMaxB = (1.0 - max(mx4B, e.b)) / (4.0 * mn4B - 4.0);
  float lobeR = max(-hitMinR, hitMaxR);
  float lobeG = max(-hitMinG, hitMaxG);
  float lobeB = max(-hitMinB, hitMaxB);
  float lobe = max(-(0.25 - (1.0 / 16.0)), min(hi3(lobeR, lobeG, lobeB), 0.0)) * sharpness;
  float rcpL = 1.0 / (4.0 * lobe + 1.0);
  fragColor = vec4((lobe * b + lobe * d + lobe * h + lobe * f + e) * rcpL, 1.0);
}
