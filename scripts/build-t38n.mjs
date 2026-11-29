/**
 * Builds public/models/t-38n.glb: a procedural T-38N Talon (NASA's upgraded T-38) in the
 * NASA-style white scheme with a blue fuselage stripe. Insignia are deliberately left off.
 *
 * Units are meters (real dimensions: 14.14 m long, 7.70 m span, 3.92 m tall); the app
 * normalizes size anyway. The nose points +Z, up is +Y, wheels rest on y = 0.
 *
 *   node scripts/build-t38n.mjs
 */
import { writeFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// --- Node polyfill: GLTFExporter reads Blobs through FileReader. ---
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onload?.({ target: this });
    this.onloadend?.({ target: this });
  }
  async readAsDataURL(blob) {
    const buf = Buffer.from(await blob.arrayBuffer());
    this.result = `data:${blob.type || "application/octet-stream"};base64,${buf.toString("base64")}`;
    this.onload?.({ target: this });
    this.onloadend?.({ target: this });
  }
};

const WHITE = new THREE.Color("#eef0f2");
const BLUE = new THREE.Color("#1d3f8f");

const mat = {
  paint: new THREE.MeshStandardMaterial({ name: "Paint", color: 0xffffff, vertexColors: true, roughness: 0.45, metalness: 0.05 }),
  white: new THREE.MeshStandardMaterial({ name: "Paint white", color: WHITE, roughness: 0.45, metalness: 0.05 }),
  canopy: new THREE.MeshStandardMaterial({ name: "Canopy", color: "#1c2a38", roughness: 0.08, metalness: 0.6 }),
  frame: new THREE.MeshStandardMaterial({ name: "Canopy frame", color: "#3a3f45", roughness: 0.5, metalness: 0.3 }),
  nozzle: new THREE.MeshStandardMaterial({ name: "Exhaust nozzle", color: "#55504a", roughness: 0.35, metalness: 0.85 }),
  dark: new THREE.MeshStandardMaterial({ name: "Intake / nozzle interior", color: "#111214", roughness: 0.9, metalness: 0 }),
  strut: new THREE.MeshStandardMaterial({ name: "Gear strut", color: "#b8bcc2", roughness: 0.3, metalness: 0.8 }),
  tire: new THREE.MeshStandardMaterial({ name: "Tire", color: "#1a1a1a", roughness: 0.9, metalness: 0 }),
  hub: new THREE.MeshStandardMaterial({ name: "Wheel hub", color: "#9a9ea4", roughness: 0.4, metalness: 0.7 }),
  probe: new THREE.MeshStandardMaterial({ name: "Pitot probe", color: "#c9ccd0", roughness: 0.3, metalness: 0.9 }),
};

/** Smooth scalar interpolation through stations [x, v] (Catmull-Rom via a 3D curve). */
function profile(stations) {
  const curve = new THREE.CatmullRomCurve3(
    stations.map(([x, v]) => new THREE.Vector3(x, v, 0)),
    false,
    "centripetal",
  );
  const samples = curve.getSpacedPoints(600);
  return (x) => {
    // samples are monotonic in x (stations are), so binary search
    let lo = 0, hi = samples.length - 1;
    if (samples[0].x > samples[hi].x) {
      // descending
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m].x > x) lo = m; else hi = m; }
    } else {
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m].x < x) lo = m; else hi = m; }
    }
    const a = samples[lo], b = samples[hi];
    const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
    return a.y + (b.y - a.y) * Math.min(1, Math.max(0, t));
  };
}

/**
 * Connects rings (arrays of Vector3 with equal length, closed loops) into a surface,
 * optionally capping the first/last ring. Caps get their own vertices for crisp shading.
 * `colorAt(p)` gives per-vertex colors when set.
 */
function loft(rings, { capStart = false, capEnd = false, colorAt } = {}) {
  const n = rings[0].length;
  const pos = [], idx = [];
  for (const r of rings) for (const p of r) pos.push(p.x, p.y, p.z);
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + ((j + 1) % n), c = (i + 1) * n + j, d = (i + 1) * n + ((j + 1) % n);
      idx.push(a, c, b, b, c, d);
    }
  }
  const cap = (ring, flip) => {
    const base = pos.length / 3;
    const center = ring.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(ring.length);
    for (const p of ring) pos.push(p.x, p.y, p.z);
    pos.push(center.x, center.y, center.z);
    for (let j = 0; j < n; j++) {
      const a = base + j, b = base + ((j + 1) % n), c = base + n;
      flip ? idx.push(a, b, c) : idx.push(b, a, c);
    }
  };
  if (capStart) cap(rings[0], false);
  if (capEnd) cap(rings[rings.length - 1], true);

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  orientOutward(g);
  g.computeVertexNormals();
  if (colorAt) {
    const col = [];
    for (let i = 0; i < pos.length; i += 3) {
      const c = colorAt(new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2]));
      col.push(c.r, c.g, c.b);
    }
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  }
  return g;
}

/** Flips the winding if most faces point toward the shape's centroid (closed shapes only). */
function orientOutward(g) {
  const p = g.attributes.position, idx = g.index.array;
  const centroid = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) centroid.add(new THREE.Vector3().fromBufferAttribute(p, i));
  centroid.divideScalar(p.count);
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  let score = 0;
  for (let i = 0; i < idx.length; i += 3) {
    A.fromBufferAttribute(p, idx[i]); B.fromBufferAttribute(p, idx[i + 1]); C.fromBufferAttribute(p, idx[i + 2]);
    const nrm = new THREE.Vector3().crossVectors(B.clone().sub(A), C.clone().sub(A));
    const mid = A.clone().add(B).add(C).divideScalar(3).sub(centroid);
    score += Math.sign(nrm.dot(mid)) * nrm.length();
  }
  if (score < 0) {
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  }
}

/** Ring of a superellipse cross-section in the XY plane at depth z. */
function ellipseRing(z, cx, cy, hw, hh, segs = 64, exp = 2.2) {
  const ring = [];
  for (let j = 0; j < segs; j++) {
    const a = (j / segs) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    const x = Math.sign(c) * Math.abs(c) ** (2 / exp);
    const y = Math.sign(s) * Math.abs(s) ** (2 / exp);
    ring.push(new THREE.Vector3(cx + x * Math.max(hw, 0.004), cy + y * Math.max(hh, 0.004), z));
  }
  return ring;
}

/** Symmetric airfoil loop (NACA 00xx thickness), chord along -Z from the leading edge. */
function airfoilLoop(le, chord, thickness, place, pts = 28) {
  const t = (c) => 5 * thickness * (0.2969 * Math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4);
  const loop = [];
  for (let i = 0; i < pts; i++) { const c = (1 - Math.cos(Math.PI * (1 - i / pts))) / 2; loop.push([c, t(c)]); } // TE -> LE (upper)
  for (let i = 0; i < pts; i++) { const c = (1 - Math.cos(Math.PI * (i / pts))) / 2; loop.push([c, -t(c)]); } // LE -> TE (lower)
  return loop.map(([c, y]) => place(le - c * chord, y * chord));
}

/** Lofted lifting surface between sections {span, le, chord, t} placed by `place(s, z, thick)`. */
function surface(sections, place) {
  const rings = sections.map((s) => airfoilLoop(s.le, s.chord, s.t, (z, th) => place(s.span, z, th)));
  return loft(rings, { capStart: true, capEnd: true });
}

const parts = [];
const add = (geo, material, name, tf) => {
  const m = new THREE.Mesh(geo, material);
  m.name = name;
  tf?.(m);
  parts.push(m);
  return m;
};

// ---------------- Fuselage ----------------
const NOSE = 7.07, TAIL = -6.85;
// [z, value] stations; z descending from nose to tail. Coke-bottle waist behind the wing (area rule).
const halfW = profile([[NOSE, 0.01], [6.4, 0.17], [5.4, 0.36], [4.4, 0.5], [3.4, 0.58], [2.2, 0.62], [1.0, 0.66], [0, 0.7], [-1.5, 0.66], [-3.2, 0.7], [-5.0, 0.74], [-6.2, 0.72], [TAIL, 0.68]]);
const halfH = profile([[NOSE, 0.01], [6.4, 0.18], [5.4, 0.38], [4.4, 0.54], [3.4, 0.64], [2.2, 0.68], [1.0, 0.66], [0, 0.64], [-1.5, 0.62], [-3.2, 0.6], [-5.0, 0.56], [-6.2, 0.5], [TAIL, 0.46]]);
const centerY = profile([[NOSE, 1.36], [5.4, 1.42], [3.4, 1.5], [1.0, 1.52], [-3.2, 1.52], [TAIL, 1.5]]);

/** NASA-style scheme: white with a blue band along each side from the nose back to the tail. */
const stripe = (p) => {
  if (p.z > 6.2 || p.z < -6.3) return WHITE;
  const cy = centerY(p.z), hh = halfH(p.z);
  const rel = (p.y - cy) / hh; // -1 bottom .. 1 top
  const side = Math.abs(p.x) > halfW(p.z) * 0.35;
  return side && rel > -0.2 && rel < 0.25 ? BLUE : WHITE;
};

const fusRings = [];
for (let i = 0; i <= 140; i++) {
  const z = NOSE - (i / 140) * (NOSE - TAIL);
  fusRings.push(ellipseRing(z, 0, centerY(z), halfW(z), halfH(z)));
}
add(loft(fusRings, { capEnd: true, colorAt: stripe }), mat.paint, "Fuselage");

// Pitot probe at the nose tip
add(new THREE.CylinderGeometry(0.018, 0.03, 0.6, 12).rotateX(Math.PI / 2), mat.probe, "Pitot probe", (m) => m.position.set(0, 1.36, NOSE + 0.25));

// Dorsal spine behind the canopy, blending into the fin
{
  const rings = [];
  for (let i = 0; i <= 40; i++) {
    const z = 1.4 - (i / 40) * 6.6;
    const k = Math.sin((i / 40) * Math.PI) ** 0.6;
    const top = centerY(z) + halfH(z);
    rings.push(ellipseRing(z, 0, top - 0.12, 0.26 * k + 0.01, 0.2 * k + 0.01, 32, 2));
  }
  add(loft(rings, { capStart: true, capEnd: true }), mat.white, "Dorsal spine");
}

// Tandem canopy (student front, instructor rear, rear seat raised)
{
  const rings = [];
  const N = 60, z0 = 4.55, z1 = 0.9;
  for (let i = 0; i <= N; i++) {
    const u = i / N, z = z0 - u * (z0 - z1);
    const k = Math.sin(u * Math.PI) ** 0.45;
    const top = centerY(z) + halfH(z);
    const rise = 0.42 + 0.08 * u; // rear cockpit sits a little higher
    rings.push(ellipseRing(z, 0, top - 0.05, 0.46 * k + 0.005, rise * k + 0.005, 48, 2));
  }
  add(loft(rings, { capStart: true, capEnd: true }), mat.canopy, "Canopy");
  // Canopy frames: windscreen bow, mid bow between the two cockpits, rear bow
  for (const [z, r] of [[4.05, 0.03], [2.75, 0.04], [1.25, 0.03]]) {
    const u = (z0 - z) / (z0 - z1), k = Math.sin(u * Math.PI) ** 0.45;
    const top = centerY(z) + halfH(z);
    const rise = (0.42 + 0.08 * u) * k;
    const hw = 0.46 * k;
    const curve = new THREE.EllipseCurve(0, 0, hw + 0.01, rise + 0.01, 0, Math.PI, false);
    const pts = curve.getPoints(24).map((p) => new THREE.Vector3(p.x, top - 0.05 + p.y, z));
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, r, 6), mat.frame, "Canopy frame");
  }
}

// Intakes: half-round ducts on each side ahead of the wing root
for (const s of [1, -1]) {
  const rings = [];
  const zLip = 1.85, zEnd = -1.6;
  for (let i = 0; i <= 30; i++) {
    const u = i / 30, z = zLip - u * (zLip - zEnd);
    const r = 0.34 * (1 - u * 0.55);
    const x = s * (halfW(z) * 0.82);
    rings.push(ellipseRing(z, x, centerY(z) - 0.05, r * 0.85, r, 40, 2.3));
  }
  add(loft(rings, { capStart: true, capEnd: true, colorAt: () => WHITE }), mat.paint, s > 0 ? "Left intake" : "Right intake");
  add(new THREE.CircleGeometry(0.25, 32), mat.dark, "Intake opening", (m) => {
    m.position.set(s * halfW(zLip) * 0.82, centerY(zLip) - 0.05, zLip + 0.005);
    m.scale.set(0.85, 1.05, 1);
  });
}

// Twin J85 exhaust nozzles
for (const s of [1, -1]) {
  const geo = new THREE.CylinderGeometry(0.3, 0.32, 0.55, 40, 1, true).rotateX(Math.PI / 2);
  add(geo, mat.nozzle, "Exhaust nozzle", (m) => m.position.set(s * 0.34, centerY(TAIL), TAIL - 0.2));
  add(new THREE.CircleGeometry(0.29, 32).rotateY(Math.PI), mat.dark, "Nozzle interior", (m) => m.position.set(s * 0.34, centerY(TAIL), TAIL - 0.3));
}

// ---------------- Wings ----------------
// Thin (4.8%) low-mid wing, ~32° leading-edge sweep, 7.70 m span.
const WING_Y = 1.3;
for (const s of [1, -1]) {
  add(
    surface(
      [
        { span: 0.3, le: 1.25, chord: 3.9, t: 0.05 },
        { span: 3.85, le: -1.15, chord: 0.95, t: 0.045 },
      ],
      (span, z, th) => new THREE.Vector3(s * span, WING_Y + th, z),
    ),
    mat.white,
    s > 0 ? "Left wing" : "Right wing",
  );
}

// All-moving horizontal stabilator
for (const s of [1, -1]) {
  add(
    surface(
      [
        { span: 0.4, le: -4.75, chord: 2.0, t: 0.06 },
        { span: 2.2, le: -5.95, chord: 0.85, t: 0.05 },
      ],
      (span, z, th) => new THREE.Vector3(s * span, 1.42 + th - (span - 0.4) * 0.02, z),
    ),
    mat.white,
    s > 0 ? "Left stabilator" : "Right stabilator",
  );
}

// Vertical fin + rudder, with a blue band near the top
{
  const finRoot = centerY(-4.5) + halfH(-4.5) - 0.15;
  const g = surface(
    [
      { span: finRoot, le: -2.9, chord: 3.75, t: 0.06 },
      { span: 3.92, le: -5.75, chord: 1.15, t: 0.05 },
    ],
    (span, z, th) => new THREE.Vector3(th, span, z),
  );
  const p = g.attributes.position, col = [];
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const c = y > 3.35 && y < 3.6 ? BLUE : WHITE;
    col.push(c.r, c.g, c.b);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  add(g, mat.paint, "Vertical fin");
}

// ---------------- Landing gear (tricycle) ----------------
function wheel(x, y, z, r, w, name) {
  add(new THREE.CylinderGeometry(r, r, w, 32).rotateZ(Math.PI / 2), mat.tire, `${name} tire`, (m) => m.position.set(x, y, z));
  add(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 24).rotateZ(Math.PI / 2), mat.hub, `${name} hub`, (m) => m.position.set(x, y, z));
}
function strut(from, to, r, name) {
  const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
  const len = a.distanceTo(b);
  const geo = new THREE.CylinderGeometry(r, r, len, 12);
  add(geo, mat.strut, name, (m) => {
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  });
}
// Nose gear
wheel(0, 0.24, 4.7, 0.24, 0.14, "Nose wheel");
strut([0, 0.24, 4.7], [0, centerY(4.6) - halfH(4.6) + 0.05, 4.55], 0.05, "Nose gear strut");
// Main gear (3.3 m track)
for (const s of [1, -1]) {
  wheel(s * 1.65, 0.3, -1.45, 0.3, 0.17, s > 0 ? "Left main wheel" : "Right main wheel");
  strut([s * 1.55, 0.3, -1.45], [s * 1.4, WING_Y, -1.25], 0.06, "Main gear strut");
  // Gear door
  add(new THREE.BoxGeometry(0.03, 0.75, 0.9), mat.white, "Main gear door", (m) => m.position.set(s * 1.33, 0.85, -1.4));
}

// ---------------- Export ----------------
const scene = new THREE.Scene();
const root = new THREE.Group();
root.name = "T-38N Talon";
// Merge by material to keep the file small and draw calls low, but keep named nodes for major parts.
const byMat = new Map();
for (const m of parts) {
  m.updateMatrixWorld(true);
  const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
  if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
  for (const k of Object.keys(g.attributes)) if (!["position", "normal", "color"].includes(k)) g.deleteAttribute(k);
  if (m.material === mat.paint && !g.attributes.color) throw new Error(`${m.name} needs vertex colors`);
  const key = m.material.name;
  if (!byMat.has(key)) byMat.set(key, { material: m.material, geos: [] });
  byMat.get(key).geos.push(g);
}
for (const { material, geos } of byMat.values()) {
  const merged = mergeGeometries(geos, false);
  const mesh = new THREE.Mesh(merged, material);
  mesh.name = material.name;
  root.add(mesh);
}
scene.add(root);

const out = new URL("../public/models/t-38n.glb", import.meta.url);
const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
writeFileSync(out, Buffer.from(glb));
const box = new THREE.Box3().setFromObject(root);
const size = box.getSize(new THREE.Vector3());
console.log(`wrote ${out.pathname} (${(glb.byteLength / 1024).toFixed(0)} KB), size ${size.x.toFixed(2)} x ${size.y.toFixed(2)} x ${size.z.toFixed(2)} m`);
