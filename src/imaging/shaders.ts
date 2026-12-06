/**
 * WebGL2 (GLSL ES 3.00) 着色器源码。
 * 打光成像模型与 src/core/renderCpu.ts 的 CPU 参考实现保持同一套公式族：
 *  - 背景片元：实验台 / 玻璃皿环(高光弧) / 琼脂(顶光方向光、底光透射、暗场)
 *  - 菌落实例片元：顶光=穹顶漫反射+Blinn高光+接触阴影；底光=厚度透射剪影；暗场=加性光晕+亮菌体
 *  - 纤维实例片元：线段距离覆盖抗锯齿
 *  - 照片片元：导入照片的三种打光风格化成像
 *  - 后处理：亮度/对比度 + 颗粒
 * 坐标约定：顶点把"左上原点、y 向下"的像素坐标映射到裁剪空间；
 * 片元内用 gl_FragCoord 还原左上像素坐标 p=(q.x, H-q.y)。
 */

export const FULLSCREEN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vClip;
void main() {
  vClip = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const HASH_GLSL = `
uint hashU(ivec2 p, uint seed) {
  uint h = uint(p.x) * 374761393u ^ uint(p.y) * 668265263u ^ seed * 2246822519u;
  h = (h ^ (h >> 13)) * 1274126177u;
  h ^= h >> 16;
  return h;
}
float hash21(vec2 p, float seed) {
  return float(hashU(ivec2(floor(p)), uint(seed))) / 4294967295.0;
}
float vnoise(vec2 p, float seed) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i, seed);
  float b = hash21(i + vec2(1.0, 0.0), seed);
  float c = hash21(i + vec2(0.0, 1.0), seed);
  float d = hash21(i + vec2(1.0, 1.0), seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float sstep(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;

export const BACKGROUND_FS = `#version 300 es
precision highp float;
precision highp int;
${HASH_GLSL}
out vec4 outColor;
uniform vec2 uSize;
uniform vec2 uCenter;
uniform float uOuterR;
uniform float uAgarR;
uniform vec3 uAgar;
uniform int uMode;   // 0=top 1=bottom 2=dark
uniform float uSeed;
void main() {
  vec2 q = gl_FragCoord.xy;
  vec2 p = vec2(q.x, uSize.y - q.y);
  vec2 d = p - uCenter;
  float dist = length(d);
  vec3 table = uMode == 2 ? vec3(12.0, 13.0, 17.0) : vec3(54.0, 58.0, 64.0);
  vec3 glass = vec3(214.0, 224.0, 232.0);
  vec3 col;
  if (dist > uOuterR) {
    float corner = min(1.0, length(d) / (uSize.x * 0.72));
    float n = (hash21(p, uSeed + 11.0) - 0.5) * 7.0;
    float grad = uMode == 2 ? 1.0 - corner * 0.4 : 1.02 - corner * 0.16;
    col = table * grad + vec3(n, n, n + 2.0);
  } else if (dist > uAgarR) {
    float uu = (dist - uAgarR) / (uOuterR - uAgarR);
    float ang = atan(d.y, d.x);
    float arc = pow(max(0.0, cos(ang - -2.35)), 8.0);
    float edgeGlow = pow(abs(uu - 0.55) * 2.0, 3.0);
    float baseMix = 0.18 + 0.35 * uu + 0.25 * edgeGlow;
    vec3 ringBase = mix(table, glass, uMode == 2 ? baseMix * 0.5 : baseMix);
    float highlight = arc * (uMode == 2 ? 70.0 : 95.0) * (0.4 + 0.6 * uu);
    float meniscus = uu < 0.12 ? -18.0 * (1.0 - uu / 0.12) : 0.0;
    float n = (hash21(p, uSeed + 23.0) - 0.5) * 5.0;
    col = ringBase + vec3(highlight + meniscus + n, highlight + meniscus + n, highlight + meniscus + n + 3.0);
  } else {
    float rn = dist / uAgarR;
    float mottle = (vnoise(p / 72.0, uSeed + 5.0) - 0.5) * 13.0;
    float fine = (hash21(p, uSeed + 31.0) - 0.5) * 4.5;
    if (uMode == 2) {
      vec3 tint = uAgar * 0.10;
      float glow = (1.0 - rn * rn) * 12.0;
      col = tint + vec3(6.0 + glow + mottle * 0.25 + fine * 0.5,
                        7.0 + glow * 0.9 + mottle * 0.25 + fine * 0.5,
                        10.0 + glow * 0.8 + mottle * 0.25 + fine * 0.5);
    } else if (uMode == 1) {
      float illum = 1.075 - 0.13 * rn * rn;
      col = uAgar * illum + vec3(mottle + fine);
    } else {
      float dir = (d.x * -0.45 + d.y * -0.55) / uAgarR;
      float illum = 1.0 + 0.05 * dir - 0.07 * rn * rn;
      col = uAgar * illum + vec3(mottle + fine);
    }
  }
  outColor = vec4(clamp(col, 0.0, 255.0) / 255.0, 1.0);
}`;

export const POST_FS = `#version 300 es
precision highp float;
precision highp int;
${HASH_GLSL}
out vec4 outColor;
uniform sampler2D uScene;
uniform vec2 uSize;
uniform float uSeed;
uniform float uBrightness;
uniform float uContrast;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = texture(uScene, uv).rgb * 255.0;
  float g = (hash21(gl_FragCoord.xy, uSeed + 777.0) - 0.5) * 2.0 * 3.2;
  c = c * uBrightness;
  c = c * uContrast + 128.0 * (1.0 - uContrast);
  c += g;
  outColor = vec4(clamp(c, 0.0, 255.0) / 255.0, 1.0);
}`;

export const COLONY_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec2 aCenter;
layout(location = 2) in float aRadius;
layout(location = 3) in vec3 aColor;
layout(location = 4) in float aSeed;
layout(location = 5) in float aKind;   // 0 colony 1 speck
layout(location = 6) in float aAlpha;
uniform vec2 uSize;
uniform int uMode;
uniform int uPass;                    // 0 shadow(仅顶光) 1 body
out vec2 vLocal;
out vec2 vPix;
out vec3 vColor;
out float vSeed;
out float vKind;
out float vAlpha;
out float vRadius;
void main() {
  vec2 c = aCenter;
  float r = aRadius;
  if (uPass == 0) {
    c += vec2(3.0, 4.0);
    r *= 1.02;
  }
  float pad = uMode == 2 ? r * 1.6 + 8.0 : r + 4.0;
  vec2 local = aQuad * pad;
  vec2 pix = c + local;
  vLocal = local;
  vPix = pix;
  vColor = aColor;
  vSeed = aSeed;
  vKind = aKind;
  vAlpha = aAlpha;
  vRadius = r;
  vec2 clip = vec2(pix.x / uSize.x * 2.0 - 1.0, 1.0 - pix.y / uSize.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

export const COLONY_FS = `#version 300 es
precision highp float;
precision highp int;
${HASH_GLSL}
out vec4 outColor;
uniform int uMode;   // 0 top 1 bottom 2 dark
uniform int uPass;
uniform vec3 uAgar;
in vec2 vLocal;
in vec2 vPix;
in vec3 vColor;
in float vSeed;
in float vKind;
in float vAlpha;
in float vRadius;

void emitPremul(vec3 body01, float alpha01) {
  outColor = vec4(clamp(body01 * alpha01, 0.0, 1.0), clamp(alpha01, 0.0, 1.0));
}

void main() {
  float d = length(vLocal);

  // 顶光接触阴影 pass
  if (uPass == 0) {
    if (uMode != 0 || vKind > 0.5) discard;
    float sd = d / vRadius;
    float sA = 0.16 * (1.0 - sstep(0.65, 1.25, sd));
    if (sA <= 0.004) discard;
    emitPremul(vec3(28.0, 24.0, 18.0) / 255.0, sA);
    return;
  }

  // 尘点
  if (vKind > 0.5) {
    float cov = 1.0 - sstep(vRadius - 0.5, vRadius + 0.8, d);
    float A = cov * vAlpha;
    if (A <= 0.004) discard;
    emitPremul(vColor / 255.0, A);
    return;
  }

  float ang = atan(vLocal.y, vLocal.x);
  float wobble = 1.0 + 0.045 * sin(ang * 3.0 + mod(vSeed, 97.0))
                     + 0.028 * sin(ang * 7.0 + mod(vSeed, 53.0));
  float tt = d / (vRadius * wobble);
  vec3 col = vColor; // 0..255

  if (uMode == 2) {
    // 暗场：加性光晕 + 明亮菌体（预乘输出把 glow 并入 rgb、A=coreAlpha）
    float glow = exp(-tt * 1.5) * (1.0 - sstep(1.5, 2.5, tt));
    vec3 glowAdd = (col / 255.0) * glow * 0.5;
    float coreCov = 1.0 - sstep(0.82, 1.06, tt);
    float centerBoost = 1.05 + 0.4 * clamp(1.0 - tt, 0.0, 1.0);
    float tex = 1.0 + (hash21(vPix, vSeed) - 0.5) * 0.12;
    vec3 body = mix(col / 255.0, vec3(1.0), 0.16);
    body = clamp(body * centerBoost * tex, 0.0, 1.0);
    float A = coreCov * 0.95;
    outColor = vec4(clamp(body * A + glowAdd, 0.0, 1.0), clamp(A, 0.0, 1.0));
    return;
  }

  if (uMode == 1) {
    // 底光透射：菌落阻挡透射光，整体呈深色剪影（与 renderCpu.ts 同公式）
    float th = pow(clamp(1.0 - tt * tt, 0.0, 1.0), 0.55);
    float k = 0.62 - 0.34 * th;
    k += (hash21(vPix, vSeed) - 0.5) * 0.08;
    vec3 shaded = col * k; // col 为 0..255
    vec3 darkNeutral = vec3(42.0, 40.0, 38.0);
    vec3 body = mix(shaded, darkNeutral, 0.18);
    float rim = sstep(0.75, 1.0, tt) * (1.0 - sstep(1.0, 1.07, tt));
    body = mix(body, uAgar, rim * 0.12);
    float cov = 1.0 - sstep(0.9, 1.07, tt);
    emitPremul(clamp(body, 0.0, 255.0) / 255.0, cov * 0.98);
    return;
  }

  // 顶光：穹顶漫反射 + Blinn 高光 + 边缘暗化
  float tClamp = min(tt, 1.0);
  float nz = sqrt(max(0.0, 1.0 - tClamp * tClamp));
  vec2 nxy = vLocal / vRadius;
  vec3 L = normalize(vec3(-0.42, -0.55, 0.72));
  float diff = max(0.0, nxy.x * L.x + nxy.y * L.y + nz * L.z);
  float k = 0.7 + 0.44 * diff;
  vec3 H = normalize(vec3(L.x, L.y, L.z + 1.0));
  float ndh = max(0.0, dot(vec3(nxy, nz), H));
  float spec = pow(ndh, 26.0) * 52.0; // 0..52 (0..255 量纲)
  float edgeDark = 1.0 - 0.22 * sstep(0.62, 1.0, tt);
  float tex = 1.0 + (hash21(vPix, vSeed + 3.0) - 0.5) * 0.10;
  vec3 body = col * k * edgeDark * tex / 255.0;
  body += vec3(spec / 255.0);
  float cov = 1.0 - sstep(0.9, 1.07, tt);
  emitPremul(clamp(body, 0.0, 1.0), cov * 0.96);
}`;

export const FIBER_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec2 aP0;
layout(location = 2) in vec2 aP1;
layout(location = 3) in float aWidth;
layout(location = 4) in vec3 aColor;
layout(location = 5) in float aAlpha;
uniform vec2 uSize;
out vec2 vPix;
out vec2 vP0;
out vec2 vP1;
out float vWidth;
out vec3 vColor;
out float vAlpha;
void main() {
  vec2 dir = aP1 - aP0;
  float len = length(dir);
  vec2 dn = len > 0.001 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dn.y, dn.x);
  float halfW = aWidth * 0.5 + 1.6;
  vec2 pix = (aP0 + aP1) * 0.5 + dn * (aQuad.x * len * 0.5) + nrm * (aQuad.y * halfW);
  vPix = pix; vP0 = aP0; vP1 = aP1; vWidth = aWidth;
  vColor = aColor; vAlpha = aAlpha;
  vec2 clip = vec2(pix.x / uSize.x * 2.0 - 1.0, 1.0 - pix.y / uSize.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

export const FIBER_FS = `#version 300 es
precision highp float;
out vec4 outColor;
in vec2 vPix;
in vec2 vP0;
in vec2 vP1;
in float vWidth;
in vec3 vColor;
in float vAlpha;
void main() {
  vec2 v = vP1 - vP0;
  float len2 = dot(v, v);
  float t = clamp(dot(vPix - vP0, v) / max(len2, 0.0001), 0.0, 1.0);
  vec2 closest = vP0 + v * t;
  float dist = length(vPix - closest);
  float cov = 1.0 - smoothstep(vWidth * 0.5 - 0.4, vWidth * 0.5 + 0.8, dist);
  float A = vAlpha * cov;
  if (A <= 0.004) discard;
  outColor = vec4(vColor / 255.0 * A, A);
}`;

export const PHOTO_FS = `#version 300 es
precision highp float;
precision highp int;
${HASH_GLSL}
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uSize;
uniform vec2 uImgSize;   // 源图像素尺寸
uniform int uMode;
uniform float uBrightness;
uniform float uContrast;
uniform float uSeed;
void main() {
  vec2 q = gl_FragCoord.xy;
  vec2 p = vec2(q.x, uSize.y - q.y); // 左上像素坐标
  // contain 映射：把源图等比放进 uSize 方形
  float scale = min(uSize.x / uImgSize.x, uSize.y / uImgSize.y);
  vec2 disp = uImgSize * scale;
  vec2 origin = (uSize - disp) * 0.5;
  vec2 local = p - origin;
  vec3 col;
  if (local.x < 0.0 || local.y < 0.0 || local.x > disp.x || local.y > disp.y) {
    col = vec3(40.0, 42.0, 47.0); // 留白台面
  } else {
    // 源纹理未开 flip：左上原点采样 uv=(srcPx/imgSize)，这里把 local 换回源像素
    vec2 srcPx = local / scale;
    vec2 uv = vec2(srcPx.x / uImgSize.x, srcPx.y / uImgSize.y);
    col = texture(uTex, uv).rgb * 255.0;
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    if (uMode == 1) {
      // 底光/透射风格：强对比度明度曲线，压暗菌落
      float lc = clamp((l / 255.0 - 0.5) * 1.45 + 0.5, 0.0, 1.0) * 255.0;
      col = mix(vec3(lc), col, 0.35);
    } else if (uMode == 2) {
      // 暗场风格：压暗背景、提亮高反光菌落
      float l01 = l / 255.0;
      col *= smoothstep(0.12, 0.65, l01) * 1.25;
      col += pow(l01, 3.0) * 90.0;
    } else {
      // 顶光：轻微对比/饱和增强 + 左上光向
      float lc = clamp((l / 255.0 - 0.5) * 1.08 + 0.5, 0.0, 1.0) * 255.0;
      col = mix(col, vec3(lc), 0.25);
      vec2 dn = (p - uSize * 0.5) / uSize;
      col *= 1.0 + 0.05 * (dn.x * -0.5 + dn.y * -0.6);
    }
  }
  float g = (hash21(p, uSeed + 9.0) - 0.5) * 3.0;
  col = col * uBrightness;
  col = col * uContrast + 128.0 * (1.0 - uContrast);
  col += g;
  outColor = vec4(clamp(col, 0.0, 255.0) / 255.0, 1.0);
}`;
