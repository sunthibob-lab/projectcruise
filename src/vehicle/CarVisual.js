import * as THREE from 'three';
import { DamageVisual } from './DamageVisual.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DESIGNS } from './CarDesigns.js';
import { restHeight } from './Cars.js';

export function extrudeProfile(points, width, bevel = 0.04) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 1,
  });
  geo.translate(0, 0, -(width - bevel * 2) / 2);
  geo.rotateY(Math.PI / 2); // shape +x -> forward (-z)
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
//  Wheels
// ---------------------------------------------------------------------------
const merge = (geos) => {
  const g = mergeGeometries(geos.map((x) => (x.index ? x.toNonIndexed() : x)));
  for (const x of geos) x.dispose();
  return g;
};
const axleCyl = (r, w, seg) => new THREE.CylinderGeometry(r, r, w, seg).rotateZ(Math.PI / 2);
/** A spoke from radius r0 to r1 at `angle` around the axle (x axis). */
const spoke = (r0, r1, thick, width, angle, xOff = 0) =>
  new THREE.BoxGeometry(thick, r1 - r0, width).translate(xOff, (r0 + r1) / 2, 0).rotateX(angle);

/** Builds the spinning part of a wheel. Returns merged geometries per material. */
function wheelGeometry(style, r, w) {
  const tire = [axleCyl(r, w, 18)];
  const rim = [];
  const dark = [axleCyl(0.05, w + 0.03, 6)];
  const face = w / 2 + 0.006; // outer face offset (both sides: wheels are symmetric)
  switch (style) {
    case 'multi': {
      rim.push(axleCyl(r * 0.72, w + 0.006, 20));
      dark.push(axleCyl(r * 0.62, w + 0.012, 16));
      for (let k = 0; k < 10; k++) rim.push(spoke(0.05, r * 0.66, w + 0.02, 0.035, (k * Math.PI * 2) / 10));
      break;
    }
    case 'five': {
      rim.push(axleCyl(r * 0.7, w + 0.006, 18));
      dark.push(axleCyl(r * 0.58, w + 0.012, 14));
      for (let k = 0; k < 5; k++) rim.push(spoke(0.04, r * 0.6, w + 0.02, 0.11, (k * Math.PI * 2) / 5));
      rim.push(axleCyl(0.09, w + 0.03, 10));
      break;
    }
    case 'turbine': {
      rim.push(axleCyl(r * 0.76, w + 0.006, 20));
      dark.push(axleCyl(r * 0.68, w + 0.012, 16));
      for (let k = 0; k < 5; k++) {
        const a = (k * Math.PI * 2) / 5;
        rim.push(spoke(0.05, r * 0.7, w + 0.02, 0.035, a - 0.13));
        rim.push(spoke(0.05, r * 0.7, w + 0.02, 0.035, a + 0.13));
      }
      break;
    }
    case 'steel': {
      rim.push(axleCyl(r * 0.6, w + 0.008, 12));
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI * 2) / 6;
        for (const side of [-1, 1]) {
          dark.push(axleCyl(0.035, 0.012, 6).translate(side * face, Math.cos(a) * r * 0.38, Math.sin(a) * r * 0.38));
        }
      }
      // Chunky all-terrain tread blocks.
      for (let k = 0; k < 18; k++) {
        const a = (k * Math.PI * 2) / 18;
        for (const side of [-1, 1]) {
          tire.push(new THREE.BoxGeometry(w * 0.42, 0.05, 0.09).translate(side * w * 0.24, r + 0.012, (k % 2) * 0.03).rotateX(a));
        }
      }
      break;
    }
    default: {
      // 'spoke': the original six-spoke design
      rim.push(axleCyl(r * 0.66, w + 0.012, 10));
      for (let k = 0; k < 3; k++) rim.push(new THREE.BoxGeometry(w + 0.02, r * 1.2, 0.06).rotateX((k * Math.PI) / 3));
    }
  }
  return { tire: merge(tire), rim: merge(rim), dark: merge(dark) };
}

// ---------------------------------------------------------------------------
//  Nitro exhaust flames
// ---------------------------------------------------------------------------
let glowTexture = null;
function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(160,210,255,0.8)');
  grd.addColorStop(0.6, 'rgba(255,120,40,0.25)');
  grd.addColorStop(1, 'rgba(255,80,20,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  glowTexture = new THREE.CanvasTexture(c);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

class ExhaustFlames {
  constructor(parent, exhausts, radius) {
    const fx = (color, opacity) => new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    this.outerMat = fx(0xff7a1a, 0.85);
    this.innerMat = fx(0x8fd0ff, 0.95);
    // Cones point backwards (+z) from the nozzle.
    const outerGeo = new THREE.ConeGeometry(radius * 1.7, 0.75, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.375);
    const innerGeo = new THREE.ConeGeometry(radius * 1.0, 0.42, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.21);
    const glowMat = new THREE.SpriteMaterial({ map: getGlowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
    this.glowMat = glowMat;
    this.items = exhausts.map(([x, y, z]) => {
      const g = new THREE.Group();
      g.position.set(x, y, z + 0.02);
      const outer = new THREE.Mesh(outerGeo, this.outerMat);
      const inner = new THREE.Mesh(innerGeo, this.innerMat);
      const glow = new THREE.Sprite(glowMat);
      glow.scale.setScalar(0.5);
      g.add(outer, inner, glow);
      g.visible = false;
      parent.add(g);
      return { g, outer, inner, glow };
    });
  }

  update(level) {
    const on = level > 0.02;
    for (const it of this.items) {
      it.g.visible = on;
      if (!on) continue;
      const f = 0.75 + Math.random() * 0.5;
      it.outer.scale.set(0.8 + level * 0.3, 0.8 + level * 0.3, level * f);
      it.inner.scale.set(1, 1, level * (0.8 + Math.random() * 0.4));
      it.glow.scale.setScalar((0.35 + 0.35 * level) * (0.9 + Math.random() * 0.2));
    }
    this.outerMat.opacity = 0.55 + 0.35 * level;
    this.glowMat.opacity = level;
  }
}

// ---------------------------------------------------------------------------
//  Car
// ---------------------------------------------------------------------------
/**
 * Low-poly car with interior. Built from a body design (CarDesigns.js) and the
 * physics config, and driven purely by the physics state (interpolated body
 * transform, suspension length, wheel spin and steer). Without a vehicle it can
 * show a static pose (garage preview).
 */
export class CarVisual {
  constructor(vehicle, color = 0xd8342c, cfgOverride = null) {
    this.vehicle = vehicle;
    const cfg = (this.cfg = cfgOverride || vehicle.cfg);
    const d = (this.design = DESIGNS[cfg.design || 'coupe']);
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);

    const std = (o) => new THREE.MeshStandardMaterial(o);
    const m = (this.materials = {
      paint: std({ color, roughness: 0.35, metalness: 0.3, flatShading: true }),
      accent: std({ color: d.accent ?? 0x16181d, roughness: 0.4, metalness: 0.2, flatShading: true }),
      dark: std({ color: 0x1b1d22, roughness: 0.8 }),
      trim: std({ color: 0x2a2c30, roughness: 0.6, metalness: 0.2 }),
      chrome: std({ color: 0xe8ecf0, roughness: 0.15, metalness: 1.0, flatShading: true }),
      metal: std({ color: 0x9aa0a8, roughness: 0.35, metalness: 0.8, flatShading: true }),
      glass: std({ color: 0x223344, roughness: 0.1, metalness: 0.6, transparent: true, opacity: 0.7, flatShading: true }),
    });
    this.paint = m.paint;

    const add = (mesh, shadow = true) => {
      mesh.castShadow = shadow;
      this.body.add(mesh);
      return mesh;
    };
    // Parts the damage visuals need to find again.
    const parts = (this.parts = { details: [], mirrors: [], heads: [], tails: [], windshield: null });
    let inDetails = false;
    // Helper API used by the designs' detail functions.
    const b = {
      box: (w, h, dd, mat, x, y, z, rx = 0) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), m[mat]);
        mesh.position.set(x, y, z);
        mesh.rotation.x = rx;
        if (inDetails) parts.details.push(mesh);
        return add(mesh, w * dd > 0.05);
      },
      mirror: (x, y, z, s = 1) => {
        for (const sx of [-1, 1]) {
          const mesh = b.box(0.16 * s, 0.09 * s, 0.1 * s, 'paint', sx * x, y, z);
          parts.details.pop();
          parts.mirrors.push({ mesh, side: sx });
        }
      },
      spareWheel: (x, y, z, r, w) => {
        const g = wheelGeometry('steel', r, w);
        const grp = new THREE.Group();
        grp.add(new THREE.Mesh(g.tire, this.tireMat), new THREE.Mesh(g.rim, this.rimMat), new THREE.Mesh(g.dark, m.trim));
        grp.rotation.y = Math.PI / 2;
        grp.position.set(x, y, z);
        this.body.add(grp);
      },
    };
    const wd = d.wheel;
    this.tireMat = std({ color: 0x18181a, roughness: 0.95, flatShading: true });
    this.rimMat = std({ color: wd.rim, roughness: 0.3, metalness: 0.8, flatShading: true });

    // ---- Shell ----
    const lower = add(new THREE.Mesh(extrudeProfile(d.lower, d.lowerWidth, 0.05), m.paint));
    lower.receiveShadow = true;
    this.cabin = add(new THREE.Mesh(extrudeProfile(d.cabin, d.cabinWidth, 0.03), m.glass));
    // Roof panel sits just above the glass cabin's top (they used to be coplanar and flickered).
    b.box(d.roof.w, 0.05, d.roof.len, 'paint', 0, d.roof.y + 0.008, d.roof.z);
    if (d.fenders) {
      const f = d.fenders;
      const arch = [[f.len / 2, f.y], [f.len * 0.36, f.top], [-f.len * 0.36, f.top], [-f.len / 2, f.y]];
      for (const [, , mz] of cfg.wheelMounts) {
        for (const sx of [-1, 1]) {
          const geo = extrudeProfile(arch, f.w, 0.03);
          const mesh = add(new THREE.Mesh(geo, m.paint));
          mesh.position.set(sx * f.x, 0, mz);
        }
      }
    }
    // Pillars: A (windshield) and C (rear window) follow the cabin profile.
    const [p0, p1, p2, p3] = d.cabin;
    const px = d.cabinWidth / 2 - 0.02;
    const pillar = (a, c) => {
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      for (const sx of [-1, 1]) {
        const mesh = b.box(0.06, len, 0.06, 'paint', sx * px, (a[1] + c[1]) / 2, -(a[0] + c[0]) / 2);
        mesh.rotation.x = -Math.atan2(c[0] - a[0], c[1] - a[1]);
      }
    };
    pillar(p0, p1);
    pillar(p3, p2);
    for (const z of d.bPillars) {
      const h = d.roof.y - p0[1];
      for (const sx of [-1, 1]) b.box(0.06, h, 0.08, 'paint', sx * px, p0[1] + h / 2, z);
    }
    inDetails = true;
    d.details(b);
    inDetails = false;
    {
      // Windshield plane (for the crack overlay): A-pillar line, just outside the glass.
      const a = new THREE.Vector3(0, p0[1], -p0[0]), c = new THREE.Vector3(0, p1[1], -p1[0]);
      const dir = c.clone().sub(a);
      const h = dir.length();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      const normal = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
      parts.windshield = { center: a.add(c).multiplyScalar(0.5).addScaledVector(normal, 0.012), quat, w: d.cabinWidth - 0.16, h: h * 0.92 };
    }

    // ---- Lights ----
    this.headMat = std({ color: 0xffffff, emissive: 0xfff3d0, emissiveIntensity: 1.2 });
    this.tailMat = std({ color: 0x550000, emissive: 0xff1010, emissiveIntensity: 0.4 });
    this.reverseMat = std({ color: 0x777777, emissive: 0xffffff, emissiveIntensity: 0 });
    for (const l of d.headlights) {
      for (const sx of [-1, 1]) {
        let mesh;
        if (l.r) {
          mesh = new THREE.Mesh(new THREE.CylinderGeometry(l.r, l.r, 0.05, 12).rotateX(Math.PI / 2), this.headMat);
        } else {
          mesh = new THREE.Mesh(new THREE.BoxGeometry(l.w, l.h, 0.06), this.headMat);
          mesh.rotation.x = l.tilt || 0;
        }
        mesh.position.set(sx * l.x, l.y, l.z);
        this.body.add(mesh);
        parts.heads.push(mesh);
      }
    }
    for (const l of d.taillights) {
      for (const sx of l.center ? [1] : [-1, 1]) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(l.w, l.h, 0.05), this.tailMat);
        mesh.position.set(sx * l.x, l.y, l.z);
        this.body.add(mesh);
        if (!l.center) parts.tails.push(mesh);
      }
    }
    for (const l of d.reverse) {
      for (const sx of [-1, 1]) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.05), this.reverseMat);
        mesh.position.set(sx * l.x, l.y, l.z);
        this.body.add(mesh);
      }
    }
    // Exhaust tips
    const pipeGeo = new THREE.CylinderGeometry(d.exhaustRadius, d.exhaustRadius, 0.14, 10, 1, true).rotateX(Math.PI / 2);
    for (const [x, y, z] of d.exhausts) {
      const pipe = new THREE.Mesh(pipeGeo, m.chrome);
      pipe.position.set(x, y, z - 0.04);
      this.body.add(pipe);
    }
    this.flames = new ExhaustFlames(this.body, d.exhausts, d.exhaustRadius);

    // ---- Interior (visible from the cockpit camera) ----
    const { dy, dz } = d.interior;
    this.interior = new THREE.Group();
    this.interior.position.set(0, dy, dz);
    const dashMat = std({ color: 0x15161a, roughness: 0.9 });
    const ibox = (w, h, dd, mat, x, y, z, rx = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), mat);
      mesh.position.set(x, y, z);
      mesh.rotation.x = rx;
      this.interior.add(mesh);
      return mesh;
    };
    ibox(Math.min(1.44, d.cabinWidth - 0.06), 0.16, 0.42, dashMat, 0, 0.2, -0.72);
    ibox(0.42, 0.09, 0.2, dashMat, -0.38, 0.31, -0.62);
    ibox(0.22, 0.22, 0.8, dashMat, 0, -0.02, -0.25);
    const seatMat = std({ color: 0x2b2b30, roughness: 1 });
    for (const sx of [-1, 1]) {
      ibox(0.5, 0.12, 0.5, seatMat, sx * 0.38, -0.08, 0.15);
      ibox(0.5, 0.6, 0.1, seatMat, sx * 0.38, 0.22, 0.45, 0.18);
    }
    this.steeringWheel = new THREE.Group();
    const rimMat = std({ color: 0x111111, roughness: 0.6 });
    this.steeringWheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.018, 6, 20), rimMat));
    this.steeringWheel.add(new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.02), rimMat));
    const spoke2 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.02), rimMat);
    spoke2.position.y = -0.08;
    this.steeringWheel.add(spoke2);
    const marker = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.025), new THREE.MeshBasicMaterial({ color: 0xff5522 }));
    marker.position.y = 0.17;
    this.steeringWheel.add(marker);
    this.steeringWheel.position.set(-0.38, 0.26, -0.42);
    this.steeringWheel.rotation.x = -0.35;
    this.interior.add(this.steeringWheel);
    const headliner = new THREE.Mesh(new THREE.PlaneGeometry(d.roof.w - 0.04, d.roof.len + 0.3), std({ color: 0x3a3c42, roughness: 1 }));
    headliner.rotation.x = Math.PI / 2;
    headliner.position.set(0, d.roof.y - 0.03 - dy, d.roof.z - dz);
    this.interior.add(headliner);
    this.body.add(this.interior);

    // Camera anchors (body space).
    this.driverEye = new THREE.Vector3(-0.38, 0.5 + dy, 0.1 + dz);
    const t = 0.55;
    this.hoodEye = new THREE.Vector3(0, p0[1] + (p1[1] - p0[1]) * t - 0.03, -(p0[0] + (p1[0] - p0[0]) * t));
    const front = Math.max(...d.lower.map((p) => p[0]));
    const rear = -Math.min(...d.lower.map((p) => p[0]));
    this.dims = { length: front + rear, roofY: d.roof.y, groundY: -restHeight(cfg), halfWidth: d.lowerWidth / 2 };

    // ---- Wheels ----
    const caliperMat = std({ color: wd.caliper, roughness: 0.5 });
    const r = cfg.wheelRadius;
    const brakeGeo = new THREE.BoxGeometry(0.06, r * 0.42, r * 0.48);
    const geos = {};
    const getGeo = (w) => (geos[w] ||= wheelGeometry(wd.style, r, w));
    this.wheelPivots = cfg.wheelMounts.map((mount, i) => {
      const isFront = i < 2, isLeft = i % 2 === 0;
      const w = cfg.wheelWidth * (isFront ? 1 : wd.rearWidthScale || 1);
      const g = getGeo(w);
      const pivot = new THREE.Group();
      const spin = new THREE.Group();
      const tire = new THREE.Mesh(g.tire, this.tireMat);
      tire.castShadow = true;
      spin.add(tire, new THREE.Mesh(g.rim, this.rimMat), new THREE.Mesh(g.dark, m.trim));
      pivot.add(spin);
      const caliper = new THREE.Mesh(brakeGeo, caliperMat);
      caliper.position.set(isLeft ? 0.02 : -0.02, r * 0.3, isFront ? r * 0.35 : -r * 0.35);
      pivot.add(caliper);
      this.group.add(pivot);
      return { pivot, spin };
    });
    this.staticPose();
    this._q = new THREE.Quaternion();
    this.damage = new DamageVisual(this, parts);
    const dmg = vehicle?.damage;
    if (dmg) this.damage.apply(dmg, dmg.revision);
  }

  setColor(hex) {
    this.paint.color.setHex(hex);
  }

  /** Wheels at static ride height (for previews, or before the first physics step). */
  staticPose() {
    const cfg = this.cfg;
    const comp = Math.min(cfg.suspensionMaxCompression, (cfg.mass * 9.81) / 4 / cfg.springRate[0]);
    cfg.wheelMounts.forEach((mt, i) => {
      this.wheelPivots[i].pivot.position.set(mt[0], mt[1] - (cfg.suspensionRestLength - comp), mt[2]);
    });
  }

  setCockpitMode(on) {
    // Hide the shell parts that would block the cockpit view.
    this.cabin.visible = !on;
  }

  update(alpha) {
    const v = this.vehicle;
    this.group.position.lerpVectors(v.prevPosition, v.position, alpha);
    this.group.quaternion.slerpQuaternions(v.prevQuaternion, v.quaternion, alpha);

    for (let i = 0; i < v.wheels.length; i++) {
      const w = v.wheels[i];
      const { pivot, spin } = this.wheelPivots[i];
      pivot.position.set(w.mount.x, w.mount.y - w.length, w.mount.z);
      pivot.rotation.y = w.steer;
      spin.rotation.x = -w.spin;
    }
    this.steeringWheel.rotation.z = (v.steerAngle / v.cfg.maxSteerAngle) * 2.4;

    const braking = v.brake > 0.05;
    this.tailMat.emissiveIntensity = braking ? 3.0 : 0.5;
    this.reverseMat.emissiveIntensity = v.drivetrain.gear === -1 ? 2.0 : 0;
    this.flames.update(v.nitro.level);
    if (v.damage) this.damage.apply(v.damage, v.damage.revision);
    this.damage.update();
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material && o.material.dispose) o.material.dispose();
    });
  }
}
