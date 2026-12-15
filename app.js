// AR Companion Booth - prototype v2
// A fixed booth camera means no SLAM is needed: the guest's feet define the floor,
// and the companion is placed on that same floor line next to them.
//
// Companion can be:
//   * a 3D model (.glb)                      -> ?model=./models/x.glb   (or drag & drop)
//   * a real person filmed on green screen   -> ?video=./models/man.mp4&key=green
//     (or a WebM with transparency)          -> ?video=./models/man.webm&key=alpha
//
// Layout: landscape 16:9 or portrait 9:16 (centre-cropped from the camera), switchable at runtime.
//
// Keys: SPACE photo | O portrait/landscape | R rotate camera 90deg | , . pan the crop | [ ] companion height
//       <- -> distance from guest | S side auto/L/R | 1-9 animation | G floor guide | K key mode | H debug

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const q = new URLSearchParams(location.search);
const store = {
  get(k, d) { try { const v = localStorage.getItem('arb_' + k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('arb_' + k, v); } catch (e) {} }
};

const CFG = {
  model: q.get('model') || './models/Soldier.glb',
  video: q.get('video') || '',
  keyMode: q.get('key') || 'green',            // green | alpha | off (for video companions)
  camW: +(q.get('w') || 1920),
  camH: +(q.get('h') || 1080),
  heightRatio: +(q.get('height') || 1.04),     // companion height relative to guest (same depth)
  gap: +(q.get('gap') || 0.0),                 // gap between shoulders, in companion heights (negative = overlap)
  yawDeg: +(q.get('yaw') || 18),               // 3D model turns toward the guest
  modelYawFix: q.get('fixyaw') !== null ? +q.get('fixyaw') : (q.get('model') ? 0 : 180),
  complexity: +(q.get('complexity') || 1),     // 0 = lite, 1 = full pose model
  side: q.get('side') || 'auto',               // auto | left | right
  soft: +(q.get('soft') || 0.7),               // px of blur on the companion to match webcam softness
  flip: q.get('flip') === '1'
};
let orient = q.get('orient') || store.get('orient', 'landscape');    // landscape | portrait
let rotateDeg = +(q.get('rotate') || store.get('rotate', 0));         // camera mounted sideways: 0/90/180/270
let panX = +(q.get('pan') || 0);                                       // -1..1 shift of the portrait crop

const $ = (id) => document.getElementById(id);
const stage = $('stage'), ctx = stage.getContext('2d');
const msg = $('msg'), hud = $('hud');
const video = document.createElement('video');
video.playsInline = true; video.muted = true;

// ---------------------------------------------------------------- layout (camera -> output canvas)
let W = 1280, H = 720, vw = 1280, vh = 720, ew = 1280, eh = 720;
let cropX = 0, cropY = 0, cropW = 1280, cropH = 720, srcScale = 1;
const srcCanvas = document.createElement('canvas');   // un-mirrored camera frame, rotated + cropped
const srcCtx = srcCanvas.getContext('2d');
const maskCanvas = document.createElement('canvas');  // mirrored person mask
const maskCtx = maskCanvas.getContext('2d');
const cutCanvas = document.createElement('canvas');   // mirrored camera * mask
const cutCtx = cutCanvas.getContext('2d');

function computeLayout() {
  const sideways = rotateDeg % 180 !== 0;
  ew = sideways ? vh : vw; eh = sideways ? vw : vh;
  const A = orient === 'portrait' ? 9 / 16 : 16 / 9;
  cropW = ew; cropH = eh;
  if (ew / eh > A) cropW = Math.round(eh * A); else cropH = Math.round(ew / A);
  const slackX = ew - cropW;
  cropX = slackX * (0.5 - 0.5 * panX);            // panX > 0 moves the (mirrored) view to the visual right
  cropY = (eh - cropH) / 2;
  srcScale = Math.min(1, 1920 / Math.max(cropW, cropH));
  W = Math.max(2, Math.round(cropW * srcScale / 2) * 2);
  H = Math.max(2, Math.round(cropH * srcScale / 2) * 2);
}

function drawSource() {
  srcCtx.setTransform(1, 0, 0, 1, 0, 0);
  srcCtx.clearRect(0, 0, W, H);
  srcCtx.scale(srcScale, srcScale);
  srcCtx.translate(-cropX, -cropY);
  if (rotateDeg === 90) { srcCtx.translate(ew, 0); srcCtx.rotate(Math.PI / 2); }
  else if (rotateDeg === 180) { srcCtx.translate(ew, eh); srcCtx.rotate(Math.PI); }
  else if (rotateDeg === 270) { srcCtx.translate(0, eh); srcCtx.rotate(-Math.PI / 2); }
  srcCtx.drawImage(video, 0, 0, vw, vh);
}

// ---------------------------------------------------------------- three.js (3D companion)
const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
renderer.setPixelRatio(1);
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(0, W, H, 0, -2000, 2000); // 1 unit = 1 output pixel, y up
camera.position.z = 1000;
const hemi = new THREE.HemisphereLight(0xffffff, 0x666666, 1.1);
const key = new THREE.DirectionalLight(0xffffff, 2.0);
key.position.set(-300, 900, 800);
scene.add(hemi, key);

const rig = new THREE.Group();   // origin = feet on the floor
scene.add(rig);
let mixer = null, clips = [], currentAction = null;
let modelH0 = 1;

function playClip(i, fade = 0.25) {
  if (!mixer || !clips[i]) return;
  const next = mixer.clipAction(clips[i]);
  if (currentAction && currentAction !== next) { next.reset().play(); currentAction.crossFadeTo(next, fade, false); }
  else next.reset().play();
  currentAction = next;
  next.setLoop(THREE.LoopRepeat, Infinity);
}

function loadModel(url) {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(url, (gltf) => {
      while (rig.children.length) rig.remove(rig.children[0]);
      const model = gltf.scene;
      model.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      const holder = new THREE.Group();
      holder.add(model);
      holder.rotation.y = THREE.MathUtils.degToRad(CFG.modelYawFix);
      rig.add(holder);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const centre = box.getCenter(new THREE.Vector3());
      model.position.set(-centre.x, -box.min.y, -centre.z);
      modelH0 = size.y || 1;
      clips = gltf.animations || [];
      mixer = clips.length ? new THREE.AnimationMixer(model) : null;
      currentAction = null;
      if (clips.length) {
        const idle = clips.findIndex((c) => /idle|stand|breath/i.test(c.name));
        playClip(idle >= 0 ? idle : 0, 0);
      }
      comp.mode = 'model';
      console.log('model loaded', url, { height: modelH0, clips: clips.map((c) => c.name) });
      resolve(gltf);
    }, undefined, reject);
  });
}

// ---------------------------------------------------------------- video companion (real person on green screen)
const comp = { mode: 'model', vid: null, can: document.createElement('canvas'), crop: null, acc: null, frames: 0, keyMode: CFG.keyMode };
const compCtx = comp.can.getContext('2d', { willReadFrequently: true });

async function loadVideoCompanion(url) {
  const v = document.createElement('video');
  v.src = url; v.loop = true; v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous';
  await v.play();
  const ph = Math.min(v.videoHeight, 720);
  comp.can.height = ph; comp.can.width = Math.round(v.videoWidth * ph / v.videoHeight);
  comp.vid = v; comp.crop = null; comp.acc = null; comp.frames = 0; comp.mode = 'video';
  console.log('video companion loaded', url, comp.can.width + 'x' + comp.can.height, 'key=' + comp.keyMode);
}

function updateVideoCompanion() {
  const v = comp.vid; if (!v || v.readyState < 2) return false;
  const pw = comp.can.width, ph = comp.can.height;
  compCtx.clearRect(0, 0, pw, ph);
  compCtx.drawImage(v, 0, 0, pw, ph);
  const needData = comp.keyMode === 'green' || !comp.crop;
  if (!needData) return true;
  const img = compCtx.getImageData(0, 0, pw, ph);
  const d = img.data;
  if (comp.keyMode === 'green') {
    const T0 = 18, T1 = 58;                       // how "green" a pixel must be to become transparent
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const m = r > b ? r : b;
      const diff = g - m;
      if (diff > T0) { const a = 255 * (1 - (diff - T0) / (T1 - T0)); d[i + 3] = a > 0 ? a : 0; }
      if (diff > 0) d[i + 1] = m;                 // de-spill: remove green fringe on the edges
    }
    compCtx.putImageData(img, 0, 0);
  }
  if (!comp.crop) {                               // find the figure's bounding box over the first frames
    let minX = pw, maxX = -1, minY = ph, maxY = -1;
    for (let y = 0; y < ph; y += 3) for (let x = 0; x < pw; x += 3) {
      if (d[(y * pw + x) * 4 + 3] > 140) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    if (maxX >= 0) comp.acc = comp.acc ? { minX: Math.min(comp.acc.minX, minX), maxX: Math.max(comp.acc.maxX, maxX), minY: Math.min(comp.acc.minY, minY), maxY: Math.max(comp.acc.maxY, maxY) } : { minX, maxX, minY, maxY };
    if (++comp.frames >= 8 && comp.acc) {
      const a = comp.acc, padX = 6, padY = 3;
      const sx = Math.max(0, a.minX - padX), sy = Math.max(0, a.minY - padY);
      comp.crop = { sx, sy, sw: Math.min(pw, a.maxX + padX) - sx, sh: Math.min(ph, a.maxY + padY) - sy };
      console.log('video companion crop', comp.crop);
    }
  }
  return true;
}

// ---------------------------------------------------------------- guest tracking
const small = document.createElement('canvas'); small.width = 192; small.height = 108;
const smallCtx = small.getContext('2d', { willReadFrequently: true });
const vsmall = document.createElement('canvas'); vsmall.width = 48; vsmall.height = 27;
const vsmallCtx = vsmall.getContext('2d', { willReadFrequently: true });

const guest = { present: false, lastSeen: 0, cx: 0, left: 0, right: 0, top: 0, feetY: 0, height: 0, feetVisible: false };
let maskAlphaMode = null;
let poseBusy = false, poseFps = 0, poseCount = 0, poseT0 = performance.now();
const lerp = (a, b, t) => a + (b - a) * t;

function resetGuest() {
  Object.assign(guest, { present: false, cx: W * 0.35, left: W * 0.25, right: W * 0.45, top: H * 0.15, feetY: H * 0.93, height: H * 0.75, feetVisible: false });
}

function onPoseResults(res) {
  poseCount++;
  const now = performance.now();
  if (now - poseT0 > 1000) { poseFps = poseCount * 1000 / (now - poseT0); poseCount = 0; poseT0 = now; }
  if (!res.segmentationMask) return;
  if (res.image && (res.image.width !== W || res.image.height !== H)) return; // stale result from before a layout change

  maskCtx.save();
  maskCtx.clearRect(0, 0, W, H);
  maskCtx.translate(W, 0); maskCtx.scale(-1, 1);
  maskCtx.filter = 'blur(1.5px)';
  maskCtx.drawImage(res.segmentationMask, 0, 0, W, H);
  maskCtx.restore();

  smallCtx.clearRect(0, 0, 192, 108);
  smallCtx.drawImage(maskCanvas, 0, 0, 192, 108);
  const d = smallCtx.getImageData(0, 0, 192, 108).data;
  if (maskAlphaMode === null) {
    let transparent = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) transparent++;
    maskAlphaMode = transparent > d.length / 4 * 0.02;
    console.log('mask mode:', maskAlphaMode ? 'alpha' : 'red channel');
  }
  let minX = 999, maxX = -1, minY = 999, maxY = -1, count = 0;
  for (let y = 0; y < 108; y++) for (let x = 0; x < 192; x++) {
    const i = (y * 192 + x) * 4, v = maskAlphaMode ? d[i + 3] : d[i];
    if (v > 140) { count++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (count <= 192 * 108 * 0.012) { guest.present = false; return; }

  const sx = W / 192, sy = H / 108;
  const left = minX * sx, right = (maxX + 1) * sx, top = minY * sy, bottom = (maxY + 1) * sy;
  let feetY = bottom, feetVisible = bottom < H * 0.985;
  const lm = res.poseLandmarks;
  if (lm) {
    const pts = [27, 28, 29, 30, 31, 32].map((i) => lm[i]).filter((p) => p && p.visibility > 0.5 && p.y < 0.99);
    if (pts.length >= 2) { feetY = Math.max(...pts.map((p) => p.y)) * H; feetVisible = true; }
  }
  const wasPresent = guest.present;
  guest.present = true; guest.lastSeen = performance.now();
  const k = wasPresent ? 0.35 : 1;
  guest.left = lerp(guest.left, left, k); guest.right = lerp(guest.right, right, k);
  guest.cx = (guest.left + guest.right) / 2;
  guest.top = lerp(guest.top, top, k);
  guest.feetY = lerp(guest.feetY, Math.min(feetY, H), k);
  guest.feetVisible = feetVisible;
  guest.height = Math.max(40, guest.feetY - guest.top);
}

async function startPose() {
  const pose = new Pose({ locateFile: (f) => `./vendor/mediapipe/${f}` });
  pose.setOptions({ modelComplexity: CFG.complexity, smoothLandmarks: true, enableSegmentation: true,
                    smoothSegmentation: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  pose.onResults(onPoseResults);
  await pose.initialize();
  const loop = async () => {
    if (video.readyState >= 2 && !poseBusy) {
      poseBusy = true;
      try { await pose.send({ image: srcCanvas }); } catch (e) { console.warn('pose error', e); }
      poseBusy = false;
    }
    setTimeout(loop, 0);
  };
  loop();
}

// ---------------------------------------------------------------- placement
const place = { x: 0, feetY: 0, h: 0, side: 1, yaw: 0 };
let heightRatio = CFG.heightRatio, gapK = CFG.gap, sideMode = CFG.side, sideLocked = false;

function resetPlace() { Object.assign(place, { x: W * 0.62, feetY: H * 0.93, h: H * 0.78 }); }

function companionAspect() { // width / height of the companion, used to keep it inside the frame
  if (comp.mode === 'video' && comp.crop) return comp.crop.sw / comp.crop.sh;
  return 0.36;
}

function updatePlacement(dt) {
  const seen = guest.present && performance.now() - guest.lastSeen < 700;
  let tx, tFeet, tH;
  if (seen) {
    if (!sideLocked) {
      const freeL = guest.left, freeR = W - guest.right;
      if (sideMode === 'left') place.side = -1;
      else if (sideMode === 'right') place.side = 1;
      else if (Math.abs(freeR - freeL) > W * 0.08) place.side = freeR >= freeL ? 1 : -1;
    }
    tH = guest.feetVisible ? guest.height * heightRatio : H * 0.78;
    tFeet = guest.feetVisible ? guest.feetY - H * 0.006 : H * 0.95;   // a hair "behind" so the guest overlaps in front
    const cw = tH * companionAspect();
    const gw = guest.right - guest.left;
    tx = guest.cx + place.side * (gw / 2 + cw / 2 + gapK * tH);
    tx = Math.min(Math.max(tx, cw / 2 + 6), W - cw / 2 - 6);          // if there is no room he stands slightly behind the guest
  } else {
    tx = W * 0.62; tFeet = H * 0.93; tH = H * 0.78;
  }
  const s = (1 - Math.pow(0.001, dt)) * 0.6;
  place.x = lerp(place.x, tx, s); place.feetY = lerp(place.feetY, tFeet, s); place.h = lerp(place.h, tH, s);
  place.yaw = lerp(place.yaw, THREE.MathUtils.degToRad(CFG.yawDeg) * -place.side, (1 - Math.pow(0.001, dt)));

  rig.scale.setScalar(place.h / modelH0);
  rig.position.set(place.x, H - place.feetY, 0);
  rig.rotation.y = place.yaw;
}

// ---------------------------------------------------------------- lighting / grading
let lumS = 0.5, lightTimer = 0;
function matchLighting() {
  vsmallCtx.drawImage(srcCanvas, 0, 0, 48, 27);
  const d = vsmallCtx.getImageData(0, 0, 48, 27).data;
  let r = 0, g = 0, b = 0; const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  r /= n * 255; g /= n * 255; b /= n * 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  lumS = lerp(lumS, lum, 0.2);
  hemi.color.lerp(new THREE.Color(0.55 + 0.45 * r, 0.55 + 0.45 * g, 0.55 + 0.45 * b), 0.1);
  hemi.intensity = lerp(hemi.intensity, 0.7 + 1.0 * lum, 0.1);
  key.intensity = lerp(key.intensity, 1.0 + 1.6 * lum, 0.1);
  renderer.toneMappingExposure = lerp(renderer.toneMappingExposure, 0.75 + 0.6 * lum, 0.1);
}

function drawShadow() {
  const rx = place.h * 0.26, ry = rx * 0.17;
  for (const [scale, alpha] of [[1.0, 0.38], [0.55, 0.45]]) {   // wide soft + tight dark contact shadow
    ctx.save();
    ctx.translate(place.x, place.feetY + ry * 0.12);
    ctx.scale(1, ry / rx);
    const R = rx * scale;
    const g = ctx.createRadialGradient(0, 0, R * 0.05, 0, 0, R);
    g.addColorStop(0, `rgba(0,0,0,${alpha})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}

function drawFloorGuide() {
  const hy = H * 0.38;                       // assumed horizon; purely a visual aid
  ctx.save();
  ctx.strokeStyle = 'rgba(0,255,255,0.35)'; ctx.lineWidth = 1.5;
  for (let k = 1; k <= 14; k++) { const y = hy + (H - hy) * Math.pow(k / 14, 1.9); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  for (let i = -10; i <= 10; i++) { ctx.beginPath(); ctx.moveTo(W / 2, hy); ctx.lineTo(W / 2 + i * W * 0.22, H); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(255,60,90,0.9)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, place.feetY); ctx.lineTo(W, place.feetY); ctx.stroke();   // companion's floor line
  ctx.restore();
}

// ---------------------------------------------------------------- main loop
const clock = new THREE.Clock();
let frames = 0, fps = 0, fpsT = performance.now();
let showHud = q.get('debug') === '1', showGrid = q.get('grid') === '1';

function frame() {
  requestAnimationFrame(frame);
  if (video.readyState < 2) return;
  const dt = Math.min(clock.getDelta(), 0.1);
  drawSource();
  if (mixer) mixer.update(dt);
  updatePlacement(dt);
  if ((lightTimer += dt) > 0.25) { lightTimer = 0; matchLighting(); }

  // 1) mirrored camera
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(srcCanvas, 0, 0, W, H); ctx.restore();
  if (showGrid) drawFloorGuide();
  // 2) shadow, then companion
  drawShadow();
  ctx.filter = `blur(${CFG.soft}px)`;
  if (comp.mode === 'video') {
    if (updateVideoCompanion() && comp.crop) {
      const c = comp.crop, dh = place.h, dw = dh * c.sw / c.sh;
      ctx.filter = `blur(${CFG.soft}px) brightness(${(0.82 + 0.36 * lumS).toFixed(3)})`;
      ctx.save();
      ctx.translate(place.x, 0);
      if (CFG.flip !== (place.side > 0)) ctx.scale(-1, 1);   // face the guest
      ctx.drawImage(comp.can, c.sx, c.sy, c.sw, c.sh, -dw / 2, place.feetY - dh, dw, dh);
      ctx.restore();
    }
  } else {
    renderer.render(scene, camera);
    ctx.drawImage(renderer.domElement, 0, 0, W, H);
  }
  ctx.filter = 'none';
  // 3) guest cut-out on top
  if (guest.present && performance.now() - guest.lastSeen < 700) {
    cutCtx.globalCompositeOperation = 'source-over';
    cutCtx.clearRect(0, 0, W, H);
    cutCtx.save(); cutCtx.translate(W, 0); cutCtx.scale(-1, 1); cutCtx.drawImage(srcCanvas, 0, 0, W, H); cutCtx.restore();
    cutCtx.globalCompositeOperation = 'destination-in';
    cutCtx.drawImage(maskCanvas, 0, 0, W, H);
    ctx.drawImage(cutCanvas, 0, 0, W, H);
  }

  frames++;
  const now = performance.now();
  if (now - fpsT > 1000) { fps = frames * 1000 / (now - fpsT); frames = 0; fpsT = now; }
  if (showHud) {
    hud.style.display = 'block';
    hud.textContent =
      `${orient} ${W}x${H} (camera ${vw}x${vh}, rotate ${rotateDeg})  render ${fps.toFixed(0)} fps | pose ${poseFps.toFixed(0)} fps\n` +
      `guest ${guest.present ? 'yes' : 'no'}  feet ${guest.feetVisible ? 'visible' : 'cropped'}  h ${guest.height.toFixed(0)}px\n` +
      `companion ${comp.mode}${comp.mode === 'video' ? ' key=' + comp.keyMode : ''}  x ${place.x.toFixed(0)} h ${place.h.toFixed(0)} side ${place.side > 0 ? 'R' : 'L'} (${sideMode})\n` +
      `ratio ${heightRatio.toFixed(2)}  gap ${gapK.toFixed(2)}  clips: ${clips.map((c, i) => (i + 1) + ':' + c.name).join(' ')}`;
    ctx.strokeStyle = '#0f0'; ctx.lineWidth = 2;
    if (guest.present) ctx.strokeRect(guest.left, guest.top, guest.right - guest.left, guest.feetY - guest.top);
  } else hud.style.display = 'none';
}

// ---------------------------------------------------------------- layout switching
function applyLayout() {
  computeLayout();
  for (const c of [stage, srcCanvas, maskCanvas, cutCanvas]) { c.width = W; c.height = H; }
  renderer.setSize(W, H, false);
  camera.left = 0; camera.right = W; camera.top = H; camera.bottom = 0; camera.updateProjectionMatrix();
  resetGuest(); resetPlace();
  $('orient').textContent = orient === 'portrait' ? 'Portrait  ->  Landscape' : 'Landscape  ->  Portrait';
  store.set('orient', orient); store.set('rotate', rotateDeg);
}
function toggleOrient() { orient = orient === 'portrait' ? 'landscape' : 'portrait'; applyLayout(); }
function rotateCamera() { rotateDeg = (rotateDeg + 90) % 360; applyLayout(); }
window.boothSetOrientation = (o) => { orient = o === 'portrait' ? 'portrait' : 'landscape'; applyLayout(); };

// ---------------------------------------------------------------- capture
let busyCapture = false;
async function takePhoto() {
  if (busyCapture) return;
  busyCapture = true; sideLocked = true; $('btn').style.display = 'none'; $('orient').style.display = 'none';
  const c = $('count'); c.style.display = 'flex';
  for (let n = 3; n >= 1; n--) { c.textContent = n; await new Promise((r) => setTimeout(r, 1000)); }
  c.style.display = 'none';
  const f = $('flash'); f.style.transition = 'none'; f.style.opacity = 1;
  const blob = await new Promise((res) => stage.toBlob(res, 'image/png'));
  requestAnimationFrame(() => { f.style.transition = 'opacity .35s'; f.style.opacity = 0; });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `ar-photo-${Date.now()}.png`; a.click();
  const t = $('thumb'); t.src = url; t.style.display = 'block';
  setTimeout(() => { t.style.display = 'none'; $('btn').style.display = 'block'; $('orient').style.display = 'block'; busyCapture = false; sideLocked = false; }, 3500);
  return blob;
}
window.boothCapture = takePhoto; // hook for the Electron app

// ---------------------------------------------------------------- input
$('btn').addEventListener('click', takePhoto);
$('orient').addEventListener('click', toggleOrient);
addEventListener('keydown', (e) => {
  const k = e.key;
  if (k === ' ') { e.preventDefault(); takePhoto(); }
  else if (k === '[') heightRatio = Math.max(0.6, heightRatio - 0.03);
  else if (k === ']') heightRatio = Math.min(1.5, heightRatio + 0.03);
  else if (k === 'ArrowLeft') gapK -= 0.02;
  else if (k === 'ArrowRight') gapK += 0.02;
  else if (k === 's' || k === 'S') sideMode = { auto: 'left', left: 'right', right: 'auto' }[sideMode];
  else if (k === 'h' || k === 'H') showHud = !showHud;
  else if (k === 'g' || k === 'G') showGrid = !showGrid;
  else if (k === 'o' || k === 'O') toggleOrient();
  else if (k === 'r' || k === 'R') rotateCamera();
  else if (k === ',') { panX = Math.max(-1, panX - 0.1); applyLayout(); }
  else if (k === '.') { panX = Math.min(1, panX + 0.1); applyLayout(); }
  else if (k === 'k' || k === 'K') { comp.keyMode = { green: 'alpha', alpha: 'off', off: 'green' }[comp.keyMode]; comp.crop = null; comp.acc = null; comp.frames = 0; }
  else if (/^[1-9]$/.test(k)) playClip(+k - 1);
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files[0]; if (!f) return;
  const url = URL.createObjectURL(f);
  if (/\.(glb|gltf)$/i.test(f.name)) await loadModel(url);
  else if (/\.(mp4|webm|mov|m4v)$/i.test(f.name)) { if (/\.webm$/i.test(f.name) && comp.keyMode === 'green') comp.keyMode = 'alpha'; await loadVideoCompanion(url); }
});

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: CFG.camW }, height: { ideal: CFG.camH } }, audio: false });
    video.srcObject = stream;
    await video.play();
    vw = video.videoWidth || 1280; vh = video.videoHeight || 720;
    applyLayout();
    drawSource();
    if (CFG.video) { if (/\.webm$/i.test(CFG.video) && !q.get('key')) comp.keyMode = 'alpha'; await loadVideoCompanion(CFG.video); }
    else await loadModel(CFG.model);
    await startPose();
    msg.style.display = 'none';
    frame();
  } catch (err) {
    console.error(err);
    msg.textContent = 'Could not start: ' + (err && err.message ? err.message : err);
  }
})();
