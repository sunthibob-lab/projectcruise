import * as THREE from 'three';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function finish(c, anisotropy = 8) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

/** One facade cell = one floor x one bay. Tinted by vertex color. */
export function facadeTexture(style = 'office') {
  const c = canvas(128, 128);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  if (style === 'office') {
    g.fillStyle = '#e8e8e8';
    g.fillRect(0, 0, 128, 10);
    const grd = g.createLinearGradient(0, 18, 0, 118);
    grd.addColorStop(0, '#5d7d99');
    grd.addColorStop(1, '#2c3e52');
    g.fillStyle = grd;
    g.fillRect(10, 18, 108, 98);
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.fillRect(14, 22, 30, 90);
    g.fillStyle = '#d8d8d8';
    g.fillRect(62, 18, 4, 98);
  } else {
    // residential: smaller window with frame
    g.fillStyle = '#f2f2f2';
    g.fillRect(30, 26, 68, 70);
    const grd = g.createLinearGradient(0, 30, 0, 92);
    grd.addColorStop(0, '#6f8fa8');
    grd.addColorStop(1, '#34485c');
    g.fillStyle = grd;
    g.fillRect(36, 32, 56, 58);
    g.fillStyle = '#f2f2f2';
    g.fillRect(62, 32, 4, 58);
    g.fillStyle = '#cfcfcf';
    g.fillRect(26, 96, 76, 6);
  }
  return finish(c);
}

export function asphaltTexture() {
  const c = canvas(256, 256);
  const g = c.getContext('2d');
  g.fillStyle = '#7a7d82';
  g.fillRect(0, 0, 256, 256);
  const img = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 34;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return finish(c, 16);
}

export function grassTexture() {
  const c = canvas(256, 256);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 256, 256);
  const img = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 50;
    img.data[i] = 225 + n;
    img.data[i + 1] = 235 + n;
    img.data[i + 2] = 215 + n;
  }
  g.putImageData(img, 0, 0);
  return finish(c, 16);
}

export function concreteTexture() {
  const c = canvas(128, 128);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  const img = g.getImageData(0, 0, 128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 18;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  // Paving slab joints
  g.fillStyle = 'rgba(0,0,0,0.18)';
  g.fillRect(0, 0, 128, 2);
  g.fillRect(0, 0, 2, 128);
  return finish(c);
}
