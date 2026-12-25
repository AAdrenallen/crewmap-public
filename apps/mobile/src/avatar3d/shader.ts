import * as THREE from 'three';
import { FINISHES, type FinishId } from '@crewmap/shared/avatar';
import { FINISH_BODY, FINISH_HEAD } from './finishes';

/**
 * The kit's one material. Everything a character needs sits in a single vertex/fragment program: rig (joint matrices,
 * elbow and knee bends), per-material colours and surface numbers in uniform arrays (recolouring touches no
 * geometry), and the studio light, so editor and sprites look the same and three.js light setup is skipped.
 */
export const MAX_MATERIALS = 28;
/** `skirt` turns by the mean of both legs: it follows a seated rider's lap and hangs still in a stride. */
export const JOINTS = ['root', 'headP', 'legL', 'legR', 'armL', 'armR', 'skirt'] as const;
const NJ = JOINTS.length;

/**
 * Pose of one character, shared by all its parts' materials. Flat arrays: three.js uploads them as they are.
 * uJoint: joint matrices (pivot space to character space); uPivot: rest pivots; uBend: elbow/knee angles per joint;
 * uBendAt: height below the pivot, front offset, half length of the bending zone. uSkull: skull centre from the head
 * pivot; uFit: how much of what stands off the skull is kept (side, front, back, up), 1 = all of it.
 */
export interface PoseUniforms {
  uJoint: { value: Float32Array };
  uPivot: { value: Float32Array };
  uBend: { value: Float32Array };
  uBendAt: { value: Float32Array };
  uSkull: { value: Float32Array };
  uFit: { value: Float32Array };
  /** Iris centre (side, height) and radius in rest space, for multicolour eyes. */
  uEye: { value: Float32Array };
}

/** Half sizes of the bare head (side, front, back, up): only what reaches past them is squeezed. Same numbers in pack.py. */
export const BARE_HEAD = [0.165, 0.205, 0.185, 0.175] as const;

export function restPose(): PoseUniforms {
  const joints = new Float32Array(NJ * 16);
  const bendAt = new Float32Array(NJ * 3);
  for (let j = 0; j < NJ; j++) {
    for (let k = 0; k < 16; k += 5) joints[j * 16 + k] = 1;
    bendAt.set([-0.1, 0, 0.04], j * 3);
  }
  return { uJoint: { value: joints }, uPivot: { value: new Float32Array(NJ * 3) }, uBend: { value: new Float32Array(NJ) }, uBendAt: { value: bendAt }, uSkull: { value: new Float32Array(3) }, uFit: { value: new Float32Array([1, 1, 1, 1]) }, uEye: { value: new Float32Array([0, 0, 1]) } };
}

/**
 * Display curve: colours pass unchanged up to 0.86, then roll off to white (Khronos PBR Neutral's shape), so a chosen
 * colour stays that colour.
 */
export const TONE_GLSL = /* glsl */ `
vec3 studioTone(vec3 c) {
  float peak = max(c.r, max(c.g, c.b));
  if (peak < 0.86) return c;
  float np = 1.0 - 0.0196 / (peak - 0.72);
  c *= np / peak;
  float g = 1.0 - 1.0 / (0.15 * (peak - np) + 1.0);
  return mix(c, vec3(np), g);
}
vec3 studioSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}`;

/** Exposure of the studio light below; lit skin lands on its swatch. */
export const EXPOSURE = 1.24;

const VERT = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform vec4 uQuant;
uniform float uTuck;
uniform mat4 uJoint[${NJ}];
uniform vec3 uPivot[${NJ}];
uniform float uBend[${NJ}];
uniform vec3 uBendAt[${NJ}];
uniform vec3 uSkull;
uniform vec4 uFit;
uniform vec3 uEye;
uniform float uFinTime;
uniform vec4 uColor[${MAX_MATERIALS}];
uniform vec4 uStudio[${MAX_MATERIALS}];
uniform vec3 uExtra[${MAX_MATERIALS}];
in vec4 aPos;
in vec4 aNormal;
in vec4 aColor;
out vec3 vWorldN;
out vec3 vViewPos;
out vec4 vColor;
out vec4 vStudio;
out vec3 vExtra;
#ifdef FINISH
uniform vec4 uFinBox;
out vec3 vFinPos;
#endif
vec3 eyeHue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
/**
 * Multicolour irises (D157, numbers = EYE_FX), worked out per vertex: the disc is fine enough, so they cost no fragment
 * work and no extra program. e: position on the iris, radius 1. The baked pupil, rim and shading stay on top. Only the
 * live editor advances uFinTime; sprites keep the still frame.
 */
vec3 eyeTint(int fx, vec2 e, vec3 base) {
  float turn = atan(e.y, e.x + 1e-5) / 6.2831853, r = clamp(length(e), 0.0, 1.0);
  if (fx == 1) return 2.1 * mix(vec3(0.03), vec3(1.0), pow(eyeHue(turn - uFinTime * 0.12), vec3(1.4)));
  if (fx == 2) { vec3 c = pow(vec3(0.5) + 0.5 * cos(6.2831853 * (turn - uFinTime * 0.25 - vec3(0.0, 1.0, 2.0) / 3.0)), vec3(2.2)); return 2.3 * c / max(max(c.r, c.g), c.b); }
  if (fx == 3) { float s = 0.5 + 0.5 * sin(turn * 12.566 + r * 5.0 - uFinTime * 0.5); return mix(vec3(0.10, 0.05, 0.75), vec3(1.7, 0.22, 1.5), s * s) + vec3(0.1, 0.55, 0.9) * pow(1.0 - s, 4.0); }
  if (fx == 4) return mix(vec3(2.4, 1.5, 0.12), vec3(1.9, 0.10, 0.03), smoothstep(0.5, 0.95, r + 0.10 * sin(turn * 44.0 + uFinTime * 2.0)));
  if (fx == 5) return mix(vec3(0.35, 2.0, 1.55), vec3(0.03, 0.22, 1.5), smoothstep(0.5, 0.95, r + 0.06 * sin(turn * 25.13 - uFinTime)));
  if (fx == 6) return mix(vec3(1.7, 0.75, 0.08), base, smoothstep(0.58, 0.80, r));
  return base * (0.85 + 0.15 * sin(uFinTime * 3.0));
}
/** Bends a straight limb hanging down -Y by b about X, along an arc of half length at.z. */
vec4 limbArc(vec3 p, float b, vec3 at) {
  float r = at.z, y0 = at.x + r;
  float t = clamp((y0 - p.y) / (2.0 * r), 0.0, 1.0);
  float k = abs(b) < 1e-3 ? 1e-3 : b;
  float a = k * t, R = 2.0 * r / k;
  float up = max(p.y - y0, 0.0), rest = max(at.x - r - p.y, 0.0);
  float ca = cos(a), sa = sin(a), z = p.z - at.y;
  return vec4(p.x, y0 + up - R * sa - rest * ca - z * sa, -R * (1.0 - ca) - rest * sa + z * ca + at.y, a);
}
void main() {
  int j = int(aNormal.w * 127.0 + 0.5);
  int m = int(aColor.w * 255.0 + 0.5);
  vec3 p = aPos.xyz * uQuant.w + uQuant.xyz;
  vec3 n = aNormal.xyz;
  vec4 tint = uColor[m];
  int eye = int(0.5 - uExtra[m].z);
  if (eye > 0) tint.rgb = eyeTint(eye, (p.xy - vec2(sign(p.x) * uEye.x, uEye.y)) / uEye.z, tint.rgb);
#ifdef FINISH
  vFinPos = (p - uFinBox.xyz) * uFinBox.w;
#endif
  // a top worn under overalls: its hem is drawn in
  if (j == 0) p.xz *= 1.0 - uTuck * (1.0 - smoothstep(0.47, 0.59, p.y));
  p -= uPivot[j];
  if (j == 1) {
    // hats and big hair in a closed car: flattened to the room there is; the face never moves
    vec3 q = p - uSkull;
    vec3 bare = vec3(${BARE_HEAD[0]}, ${BARE_HEAD[3]}, q.z > 0.0 ? ${BARE_HEAD[1]} : ${BARE_HEAD[2]});
    vec3 keep = vec3(uFit.x, q.y > 0.0 ? uFit.w : 1.0, q.z > 0.0 ? uFit.y : uFit.z);
    p -= sign(q) * max(abs(q) - bare, 0.0) * (1.0 - keep);
  }
  if (j > 1 && j < 6) {
    vec4 q = limbArc(p, uBend[j], uBendAt[j]);
    p = q.xyz;
    float c = cos(q.w), s = sin(q.w);
    n.yz = vec2(n.y * c - n.z * s, n.y * s + n.z * c);
  }
  mat4 M = modelMatrix * uJoint[j];
  vec4 view = viewMatrix * (M * vec4(p, 1.0));
  vWorldN = mat3(M) * n;
  vViewPos = -view.xyz;
  vColor = vec4(tint.rgb * aColor.rgb, tint.a * (1.0 - aPos.w));
  vStudio = uStudio[m];
  vExtra = uExtra[m];
  gl_Position = projectionMatrix * view;
}`;

/** World-space studio: key up front on the left, cool fill, rim from behind, sky over a warm floor. */
const light = (hex: string, k: number): string => {
  const c = new THREE.Color(hex);
  return `vec3(${[c.r, c.g, c.b].map((v) => ((v * k) / Math.PI).toFixed(4)).join(', ')})`;
};
const dir = (x: number, y: number, z: number): string => {
  const v = new THREE.Vector3(x, y, z).normalize();
  return `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;
};

const fragment = (): string => /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform bool isOrthographic;
in vec3 vWorldN;
in vec3 vViewPos;
in vec4 vColor;
in vec4 vStudio;
in vec3 vExtra;
out vec4 outColor;
#define vViewPosition vViewPos
#ifdef FINISH
in vec3 vFinPos;
uniform float uFinTime;
${FINISH_HEAD}
#endif
${TONE_GLSL}
vec3 lit(vec3 n, vec3 l) {
  float d = dot(n, l);
  float w = clamp((d + 0.32) / 1.32, 0.0, 1.0);
  w = mix(w, w * w * (3.0 - 2.0 * w), 0.6);
  return vec3(w) + vExtra.x * vec3(0.16, 0.025, 0.0) * smoothstep(-0.45, 0.05, d) * (1.0 - smoothstep(0.05, 0.65, d));
}
/** Reflected studio in view space: warm floor, bright horizon, blue sky and a soft box up on the left. */
vec3 studioEnv(vec3 r, float blur) {
  vec3 c = mix(vec3(0.2, 0.19, 0.2), vec3(0.62, 0.66, 0.74), smoothstep(-0.25 - blur, 0.1 + blur, r.y));
  c = mix(c, vec3(0.42, 0.56, 0.82), smoothstep(0.15, 0.95, r.y));
  vec2 b = abs(vec2(dot(r, vec3(0.8, 0.12, 0.58)) + 0.18, dot(r, vec3(-0.25, 0.78, -0.3)) - 0.55)) - vec2(0.3, 0.16);
  float box = 1.0 - smoothstep(-0.05 - blur * 0.3, 0.05 + blur * 0.5, max(b.x, b.y));
  return c + vec3(1.0, 0.97, 0.92) * box * step(0.0, r.z + 0.4) * 1.1;
}
void main() {
  vec3 wn = normalize(gl_FrontFacing ? vWorldN : -vWorldN);
  vec3 normal = normalize(mat3(viewMatrix) * wn);
  vec4 diffuseColor = vColor;
  vec3 totalEmissiveRadiance = vColor.rgb * vExtra.y;
#ifdef FINISH
  if (vExtra.z > 0.5) {
${FINISH_BODY}
  }
#endif
  vec3 c = diffuseColor.rgb * (
    lit(wn, ${dir(-2.2, 4, 3.2)}) * ${light('#fff1e0', 2.0)} +
    lit(wn, ${dir(3, 1.5, 2)}) * ${light('#c9d8ff', 0.5)} +
    lit(wn, ${dir(0.8, 2.5, -4)}) * ${light('#ffffff', 1.2)} +
    mix(${light('#8f8578', 0.9)}, ${light('#e4ecff', 0.9)}, wn.y * 0.5 + 0.5));
  c += totalEmissiveRadiance;
  vec3 sv = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPos);
  float edge = 1.0 - clamp(dot(normal, sv), 0.0, 1.0);
  vec3 r = reflect(-sv, normal);
  float gloss = vStudio.x;
  if (vStudio.y > 0.5) c = mix(c * 0.25, diffuseColor.rgb * (studioEnv(r, 1.0 - gloss) * 1.25 + 0.08), 0.85) + totalEmissiveRadiance;
  float s = max(dot(r, vec3(-0.4205, 0.7209, 0.5507)), 0.0);
  c += gloss * gloss * (0.55 * pow(s, mix(4.0, 60.0, gloss * gloss))) * mix(vec3(1.0), diffuseColor.rgb, 0.35);
  if (vStudio.z > 0.0) c += vStudio.z * studioEnv(r, 0.06) * (0.07 + 0.75 * pow(edge, 4.0));
  c += vStudio.w * (diffuseColor.rgb * 0.8 + 0.05) * pow(edge, 2.6) * (0.55 + 0.45 * normal.y);
  c += vExtra.x * vec3(0.26, 0.11, 0.07) * diffuseColor.rgb * pow(edge, 2.2);
#ifdef DISPLAY
  c = studioSRGB(studioTone(c * ${EXPOSURE.toFixed(2)}));
#endif
  outColor = vec4(c, diffuseColor.a);
}`;

let fragCache: string | null = null;

export interface PartUniforms {
  uQuant: { value: THREE.Vector4 };
  /** How far the hem of a top is drawn in (0 = as made). */
  uTuck: { value: number };
  /** Linear rgb + opacity per material. */
  uColor: { value: Float32Array };
  /** gloss, metal, coat, fuzz per material. */
  uStudio: { value: Float32Array };
  /** skin glow, own light, and 1 = finish or -n = eye effect n, per material. */
  uExtra: { value: Float32Array };
}

/** Material of one part: `display` writes screen colours (editor), otherwise linear light for the sprite composite. */
export function studioMaterial(part: PartUniforms, pose: PoseUniforms, o: { display: boolean; glass: boolean; finish?: FinishId; finBox?: THREE.Vector4; clock: { value: number } }): THREE.RawShaderMaterial {
  const finish = o.finish ? FINISHES.indexOf(o.finish) : 0;
  const defines: Record<string, number> = {};
  if (o.display) defines.DISPLAY = 1;
  if (finish > 0) defines.FINISH = finish;
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERT,
    fragmentShader: (fragCache ??= fragment()),
    defines,
    uniforms: { ...part, ...pose, uFinBox: { value: o.finBox ?? new THREE.Vector4(0, 0, 0, 1) }, uFinTime: o.clock } as unknown as Record<string, THREE.IUniform>,
    transparent: o.glass,
    depthWrite: !o.glass,
    side: o.glass ? THREE.DoubleSide : THREE.FrontSide,
    toneMapped: false,
  });
}
