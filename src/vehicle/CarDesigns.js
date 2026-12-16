/**
 * Body designs for the garage cars. All coordinates are in vehicle body space:
 * +x right, +y up, -z forward. Side profiles are [forward, up] pairs (forward = -z)
 * and get extruded across the car's width.
 *
 * Each design lists its shell, cabin, lights, exhausts, wheel style and a
 * function that adds the details that make the car recognisable.
 */
export const DESIGNS = {
  coupe: {
    lower: [[-2.15, -0.3], [2.08, -0.3], [2.18, -0.04], [2.02, 0.13], [1.0, 0.24], [-1.7, 0.27], [-2.14, 0.22], [-2.2, -0.06]],
    lowerWidth: 1.78,
    cabin: [[1.0, 0.23], [0.3, 0.64], [-0.72, 0.66], [-1.62, 0.27]],
    cabinWidth: 1.5,
    roof: { y: 0.665, len: 1.0, z: 0.2, w: 1.42 },
    bPillars: [0.15],
    interior: { dy: 0, dz: 0 },
    headlights: [{ x: 0.64, y: 0.06, z: -2.135, w: 0.36, h: 0.08, tilt: -0.4 }],
    taillights: [{ x: 0.6, y: 0.1, z: 2.215, w: 0.42, h: 0.1 }],
    reverse: [{ x: 0.25, y: 0.1, z: 2.22 }],
    exhausts: [[0.55, -0.27, 2.17]],
    exhaustRadius: 0.045,
    wheel: { style: 'spoke', rim: 0xb8bcc4, caliper: 0xd4a017 },
    details(b) {
      b.box(1.0, 0.14, 0.04, 'dark', 0, -0.1, -2.21);
      b.box(1.7, 0.16, 0.1, 'trim', 0, -0.2, 2.2);
      b.mirror(0.95, 0.33, -0.55);
      b.box(1.5, 0.04, 0.22, 'trim', 0, 0.36, 1.98);
    },
  },

  street: {
    lower: [[-2.05, -0.36], [2.0, -0.38], [2.12, -0.14], [2.02, 0.06], [0.95, 0.16], [-1.6, 0.21], [-2.06, 0.17], [-2.12, -0.1]],
    lowerWidth: 1.8,
    cabin: [[0.95, 0.15], [0.2, 0.52], [-0.75, 0.54], [-1.58, 0.2]],
    cabinWidth: 1.48,
    roof: { y: 0.545, len: 0.9, z: 0.27, w: 1.38 },
    bPillars: [0.2],
    interior: { dy: -0.12, dz: 0.05 },
    headlights: [{ x: 0.62, y: 0.0, z: -2.08, w: 0.4, h: 0.07, tilt: -0.5 }],
    taillights: [{ x: 0.62, y: 0.08, z: 2.09, w: 0.44, h: 0.08 }],
    reverse: [{ x: 0.3, y: 0.08, z: 2.1 }],
    exhausts: [[-0.12, -0.28, 2.1], [0.12, -0.28, 2.1]],
    exhaustRadius: 0.06,
    wheel: { style: 'multi', rim: 0xc79a4a, caliper: 0xe02020 },
    details(b) {
      b.box(1.76, 0.04, 0.22, 'dark', 0, -0.37, -1.98); // splitter
      b.box(1.2, 0.12, 0.04, 'dark', 0, -0.2, -2.12); // intake
      for (const s of [-1, 1]) {
        b.box(0.08, 0.08, 2.5, 'dark', s * 0.91, -0.33, 0); // side skirts
        b.box(0.28, 0.02, 0.26, 'dark', s * 0.32, 0.13, -1.45, -0.093); // hood vents
        b.box(0.05, 0.28, 0.1, 'trim', s * 0.55, 0.34, 1.9); // wing stalks
        b.box(0.03, 0.16, 0.36, 'dark', s * 0.86, 0.47, 1.92); // end plates
      }
      b.box(1.72, 0.04, 0.32, 'accent', 0, 0.48, 1.92); // rear wing
      b.box(1.3, 0.1, 0.06, 'dark', 0, -0.3, 2.08); // diffuser
      b.mirror(0.93, 0.3, -0.5);
    },
    accent: 0x16181d,
  },

  muscle: {
    lower: [[-2.45, -0.32], [2.38, -0.34], [2.5, -0.12], [2.46, 0.14], [2.3, 0.22], [0.55, 0.27], [-1.85, 0.29], [-2.4, 0.25], [-2.5, -0.05]],
    lowerWidth: 1.9,
    cabin: [[0.55, 0.26], [-0.15, 0.68], [-1.0, 0.68], [-2.0, 0.29]],
    cabinWidth: 1.52,
    roof: { y: 0.685, len: 0.86, z: 0.575, w: 1.44 },
    bPillars: [0.6],
    interior: { dy: 0.02, dz: 0.45 },
    headlights: [{ x: 0.78, y: 0.05, z: -2.49, r: 0.075 }, { x: 0.56, y: 0.05, z: -2.49, r: 0.075 }],
    taillights: [{ x: 0.55, y: 0.12, z: 2.48, w: 0.6, h: 0.1 }],
    reverse: [{ x: 0.12, y: 0.12, z: 2.49 }],
    exhausts: [[-0.62, -0.3, 2.49], [0.62, -0.3, 2.49]],
    exhaustRadius: 0.055,
    wheel: { style: 'five', rim: 0xd9dde3, caliper: 0x333333, rearWidthScale: 1.18 },
    details(b) {
      b.box(1.86, 0.12, 0.1, 'chrome', 0, -0.2, -2.47); // bumpers
      b.box(1.86, 0.12, 0.1, 'chrome', 0, -0.2, 2.47);
      b.box(1.3, 0.22, 0.04, 'dark', 0, 0.03, -2.495); // grille
      b.box(0.44, 0.1, 0.78, 'accent', 0, 0.3, -1.3, -0.029); // hood scoop
      b.box(0.36, 0.06, 0.03, 'dark', 0, 0.32, -1.69);
      for (const s of [-1, 1]) {
        b.box(0.16, 0.012, 1.74, 'accent', s * 0.13, 0.252, -1.43, -0.029); // racing stripes
        b.box(0.16, 0.01, 0.86, 'accent', s * 0.13, 0.724, 0.575);
        b.box(0.16, 0.01, 0.42, 'accent', s * 0.13, 0.292, 2.18, 0.07);
      }
      b.box(1.6, 0.05, 0.16, 'paint', 0, 0.32, 2.36); // ducktail
      b.mirror(0.98, 0.36, -0.3);
    },
    accent: 0xf4f4f4,
  },

  super: {
    lower: [[-2.3, -0.46], [2.15, -0.48], [2.32, -0.3], [2.22, -0.1], [1.0, 0.06], [-0.2, 0.12], [-1.9, 0.17], [-2.3, 0.12], [-2.36, -0.2]],
    lowerWidth: 1.96,
    cabin: [[1.0, 0.05], [0.1, 0.4], [-0.75, 0.41], [-1.8, 0.16]],
    cabinWidth: 1.38,
    roof: { y: 0.415, len: 0.8, z: 0.32, w: 1.3 },
    bPillars: [],
    fenders: { y: -0.06, top: 0.16, len: 1.1, w: 0.4, x: 0.79 },
    interior: { dy: -0.19, dz: 0.08 },
    headlights: [{ x: 0.66, y: -0.12, z: -2.23, w: 0.46, h: 0.05, tilt: -0.55 }],
    taillights: [{ x: 0, y: 0.07, z: 2.31, w: 1.7, h: 0.05, center: true }],
    reverse: [{ x: 0.45, y: -0.05, z: 2.33 }],
    exhausts: [[-0.3, -0.3, 2.34], [-0.14, -0.3, 2.34], [0.14, -0.3, 2.34], [0.3, -0.3, 2.34]],
    exhaustRadius: 0.045,
    wheel: { style: 'turbine', rim: 0x1c1d21, caliper: 0xe0201b },
    details(b) {
      b.box(1.9, 0.03, 0.26, 'dark', 0, -0.47, -2.12); // splitter
      b.box(1.6, 0.12, 0.3, 'dark', 0, -0.41, 2.18); // diffuser
      for (let k = -2; k <= 2; k++) b.box(0.02, 0.14, 0.3, 'trim', k * 0.3, -0.4, 2.19);
      for (const s of [-1, 1]) {
        b.box(0.06, 0.2, 0.62, 'dark', s * 0.99, -0.1, 0.62); // side intakes
        b.box(0.05, 0.18, 0.1, 'dark', s * 0.52, 0.24, 2.02); // wing stalks
      }
      b.box(1.9, 0.04, 0.34, 'dark', 0, 0.35, 2.04); // wing
      for (let k = 0; k < 4; k++) b.box(0.9, 0.02, 0.06, 'dark', 0, 0.16 + k * 0.004, 1.0 + k * 0.16); // engine cover slats
      b.mirror(1.0, 0.22, -0.55);
    },
  },

  suv: {
    lower: [[-2.3, -0.3], [2.3, -0.3], [2.42, -0.02], [2.38, 0.3], [2.2, 0.4], [1.2, 0.46], [-2.25, 0.48], [-2.36, 0.32], [-2.38, -0.1]],
    lowerWidth: 1.92,
    cabin: [[1.2, 0.45], [0.72, 1.0], [-2.0, 1.02], [-2.22, 0.47]],
    cabinWidth: 1.68,
    roof: { y: 1.03, len: 2.6, z: 0.66, w: 1.62 },
    bPillars: [0.15, 1.15],
    interior: { dy: 0.36, dz: -0.12 },
    headlights: [{ x: 0.72, y: 0.22, z: -2.405, w: 0.32, h: 0.14, tilt: 0 }],
    taillights: [{ x: 0.86, y: 0.46, z: 2.37, w: 0.12, h: 0.36 }],
    reverse: [{ x: 0.86, y: 0.2, z: 2.37 }],
    exhausts: [[0.55, -0.33, 2.3]],
    exhaustRadius: 0.05,
    wheel: { style: 'steel', rim: 0x8a8f96, caliper: 0x2a2a2a, tread: true },
    details(b) {
      b.box(1.2, 0.3, 0.04, 'dark', 0, 0.12, -2.415); // grille
      for (let k = 0; k < 4; k++) b.box(1.1, 0.025, 0.02, 'trim', 0, 0.02 + k * 0.07, -2.44);
      // bull bar
      for (const s of [-1, 1]) b.box(0.06, 0.5, 0.06, 'metal', s * 0.45, 0.05, -2.52);
      b.box(1.1, 0.06, 0.06, 'metal', 0, 0.3, -2.53);
      b.box(1.1, 0.06, 0.06, 'metal', 0, -0.14, -2.53);
      b.box(1.3, 0.06, 0.45, 'metal', 0, -0.33, -2.1); // skid plate
      // roof rack
      for (const s of [-1, 1]) b.box(0.05, 0.06, 2.4, 'dark', s * 0.72, 1.08, 0.66);
      for (const z of [-0.2, 0.6, 1.4]) b.box(1.5, 0.04, 0.05, 'dark', 0, 1.11, z);
      // cladding + fender flares
      for (const s of [-1, 1]) {
        b.box(0.06, 0.2, 2.1, 'dark', s * 0.97, -0.2, 0);
        for (const z of [-1.42, 1.4]) b.box(0.14, 0.1, 1.0, 'dark', s * 0.97, 0.08, z);
      }
      b.box(1.86, 0.12, 0.12, 'dark', 0, -0.22, 2.36); // rear bumper
      b.spareWheel(0, 0.55, 2.5, 0.36, 0.22);
      b.mirror(1.02, 0.7, -0.95, 1.4);
    },
  },
};
