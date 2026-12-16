import * as THREE from 'three';
import { SURFACES } from '../physics/PhysicsWorld.js';

/**
 * Low-poly roadside props: speed-limit signs (50 km/h), yield signs at the
 * unsignalised T-junctions of the outer ring, "BUS" stop signs and bus shelters.
 * Everything is instanced; each prop has a small static collider.
 */
function signTexture(draw) {
  if (typeof document === 'undefined') return null; // headless tests
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const speedTex = () => signTexture((g) => {
  g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#d4181c'; g.lineWidth = 14;
  g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#111'; g.font = 'bold 54px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('50', 64, 68);
});
const yieldTex = () => signTexture((g) => {
  g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#d4181c';
  g.beginPath(); g.moveTo(6, 16); g.lineTo(122, 16); g.lineTo(64, 118); g.closePath(); g.fill();
  g.fillStyle = '#fff';
  g.beginPath(); g.moveTo(30, 30); g.lineTo(98, 30); g.lineTo(64, 90); g.closePath(); g.fill();
});
const busTex = () => signTexture((g) => {
  g.fillStyle = '#1d62c9'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#fff'; g.font = 'bold 44px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('BUS', 64, 66);
  g.strokeStyle = '#fff'; g.lineWidth = 6; g.strokeRect(6, 6, 116, 116);
});

/**
 * Bus stops: the shelter stands on the sidewalk, the bus stops in the outer lane beside it.
 * Shared by the props, the AI routes and the tests.
 * @returns [{ axis, r, dir, lane: 1, along, x, z }] where `along` is the bus's centre coordinate along its road
 */
export function computeBusStops(L, roadWidth) {
  const R = roadWidth / 2, n = L.length, out = [];
  for (let a = 1; a < n - 1; a += 2) {
    for (let b = 0; b < n - 1; b += 2) {
      const mid = (L[b] + L[b + 1]) / 2;
      out.push({ axis: 'z', r: a, dir: -1, lane: 1, along: mid + 8, x: L[a] + R + 2.2, z: mid + 8, yaw: -Math.PI / 2, signAt: [L[a] + R + 0.7, mid + 8 + 6, 0] });
    }
  }
  for (let a = 1; a < n - 1; a += 2) {
    for (let b = 1; b < n - 1; b += 2) {
      const mid = (L[b] + L[b + 1]) / 2;
      out.push({ axis: 'x', r: a, dir: 1, lane: 1, along: mid - 8, x: mid - 8, z: L[a] + R + 2.2, yaw: Math.PI, signAt: [mid - 8 - 6, L[a] + R + 0.7, -Math.PI / 2] });
    }
  }
  return out;
}

export class RoadProps {
  constructor(scene, physics, roadLines, roadWidth, curb, half, marking = null) {
    const bayColor = new THREE.Color(0xf2c418);
    this.mesh = [];
    const L = roadLines, R = roadWidth / 2;
    const pole = new THREE.MeshStandardMaterial({ color: 0x8a9096, roughness: 0.5, metalness: 0.5 });
    const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6).translate(0, 1.2 + curb, 0);
    const signGeoRound = new THREE.CylinderGeometry(0.34, 0.34, 0.04, 20).rotateX(Math.PI / 2).translate(0, 2.2 + curb, 0.05);
    const signGeoTri = new THREE.BoxGeometry(0.7, 0.7, 0.04).translate(0, 2.2 + curb, 0.05);
    const signGeoBus = new THREE.BoxGeometry(0.55, 0.55, 0.04).translate(0, 2.2 + curb, 0.05);
    const sets = { speed: [], yield: [], bus: [] };
    const poles = [];
    const dummy = new THREE.Object3D();
    const add = (kind, x, z, yaw) => {
      dummy.position.set(x, 0, z); dummy.rotation.set(0, yaw, 0); dummy.updateMatrix();
      sets[kind].push(dummy.matrix.clone());
      poles.push(dummy.matrix.clone());
      physics.addStaticCylinder(x, curb + 1.2, z, 1.2, 0.07, SURFACES.default);
    };
    // Speed limit: on both sides of every road, facing the oncoming driver, once per block.
    const n = L.length;
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n - 1; b++) {
        const mid = (L[b] + L[b + 1]) / 2;
        const off = R + 0.7;
        const q = mid - 22;
        // road along z at x=L[a]: northbound (-z travel, lane x>L[a]) → sign on east side facing +z (yaw 0)
        add('speed', L[a] + off, q + 44, 0);
        add('speed', L[a] - off, q, Math.PI);
        // road along x at z=L[a]: eastbound (+x travel) drives on south side (z>L[a]) in this city
        add('speed', q, L[a] + off, -Math.PI / 2);
        add('speed', q + 44, L[a] - off, Math.PI / 2);
      }
    }
    // Yield signs on the outer ring approaches into the first inner road.
    this.shelterSpots = [];
    const sh = [];
    this.busStops = computeBusStops(L, roadWidth);
    for (const bs of this.busStops) {
      sh.push({ x: bs.x, z: bs.z, yaw: bs.yaw });
      add('bus', bs.signAt[0], bs.signAt[1], bs.signAt[2]);
      this.shelterSpots.push({ x: bs.x, z: bs.z });
      // Painted bus bay: two yellow bars across the outer lane, 7 m either side of the shelter.
      if (marking) {
        const c = L[bs.r], cross = bs.axis === 'z' ? c - bs.dir * 6 : c + bs.dir * 6;
        for (const sgn of [-1, 1]) {
          const al = bs.along + sgn * 7.5;
          if (bs.axis === 'z') marking.flat(cross, 0.012, al, 3.6, 0.25, bayColor);
          else marking.flat(al, 0.012, cross, 0.25, 3.6, bayColor);
        }
      }
    }
    // Yield signs where a side street meets the (unsignalised) outer ring: right of the approach lane,
    // beside the give-way line, facing the oncoming driver.
    const last = n - 1;
    for (let b = 1; b < last; b++) {
      const sgn = (hx, hz) => Math.atan2(-hx, -hz);
      // z road x=L[b]: heading -z to the low ring (lane x = c+off) and +z to the high ring (lane x = c-off)
      add('yield', L[b] + R + 0.7, L[0] + R + 4.0, sgn(0, -1));
      add('yield', L[b] - R - 0.7, L[last] - R - 4.0, sgn(0, 1));
      // x road z=L[b]: heading -x (lane z = c-off) and +x (lane z = c+off)
      add('yield', L[0] + R + 4.0, L[b] - R - 0.7, sgn(-1, 0));
      add('yield', L[last] - R - 4.0, L[b] + R + 0.7, sgn(1, 0));
    }

    const plateMat = (tex) => (tex ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 }) : new THREE.MeshStandardMaterial({ color: 0xdddddd }));
    const mk = (geo, mat, list) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
      list.forEach((mx, i) => m.setMatrixAt(i, mx));
      m.count = list.length;
      m.castShadow = true;
      scene.add(m);
      return m;
    };
    mk(poleGeo, pole, poles);
    mk(signGeoRound, plateMat(speedTex()), sets.speed);
    mk(signGeoTri, plateMat(yieldTex()), sets.yield);
    mk(signGeoBus, plateMat(busTex()), sets.bus);
    this.count = poles.length;

    // ---- Bus shelters (glass + roof + bench) ----
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x2c5f9e, roughness: 0.6 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fd6e8, roughness: 0.1, transparent: true, opacity: 0.35 });
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.8 });
    const roofG = new THREE.BoxGeometry(3.6, 0.12, 1.7).translate(0, curb + 2.5, 0);
    const backG = new THREE.BoxGeometry(3.6, 2.1, 0.06).translate(0, curb + 1.4, -0.8);
    const benchG = new THREE.BoxGeometry(2.4, 0.1, 0.45).translate(0, curb + 0.5, -0.5);
    const postG = new THREE.BoxGeometry(0.08, 2.4, 0.08);
    const posts = [], roofs = [], backs = [], benches = [];
    for (const s of sh) {
      dummy.position.set(s.x, 0, s.z); dummy.rotation.set(0, s.yaw, 0); dummy.updateMatrix();
      const m = dummy.matrix;
      roofs.push(m.clone()); backs.push(m.clone()); benches.push(m.clone());
      for (const px of [-1.75, 1.75]) posts.push(m.clone().multiply(new THREE.Matrix4().makeTranslation(px, curb + 1.2, 0.8)));
      // Collider for the back panel + roof post area: one box sized in world axes.
      const swap = Math.abs(Math.sin(s.yaw)) > 0.5;
      physics.addStaticBox(s.x, curb + 1.2, s.z, swap ? 0.9 : 1.8, 1.2, swap ? 1.8 : 0.9, SURFACES.default);
    }
    mk(roofG, roofMat, roofs);
    mk(backG, glassMat, backs);
    mk(benchG, benchMat, benches);
    mk(postG, pole, posts);
  }
}
