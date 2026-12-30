import { useEffect, useRef } from 'react';
import {
  ACESFilmicToneMapping, AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, DynamicDrawUsage, FogExp2,
  HalfFloatType, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator,
  PointLight, Points, PointsMaterial, Quaternion, Scene as ThreeScene, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

const BLADE = { w: 2.5, h: 0.27, d: 2.5, gap: 0.1 };
const STEP = BLADE.h + BLADE.gap;
const GRID = 5.4;
const NIGHT = 0x0f0826;
const GLOW = [0x9b7bff, 0x673de6, 0xff7ac8, 0x43e0d0];

/** Where the camera stands and what it looks at, for each page. */
const VIEWS = {
  home: { from: [15, 8.2, 17], at: [-5.2, 2.6, 0], sway: 1 },
  login: { from: [-13.5, 8.4, 15.5], at: [0, 3, 0], sway: 0.5 },
  signup: { from: [13, 15, -12], at: [0, 2.4, 0], sway: 0.5 },
};

// Small repeatable random numbers, so the city looks the same on every visit.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const easeOut = (t) => 1 - (1 - t) ** 4;

/** Server towers. The middle one is tall, the others get lower and rarer towards the edge. */
function planTowers(rand, reach) {
  const towers = [];
  for (let x = -reach; x <= reach; x++) {
    for (let z = -reach; z <= reach; z++) {
      const far = Math.hypot(x, z);
      if (far && rand() < 0.12 + far * 0.05) continue;
      towers.push({ x: x * GRID, z: z * GRID, far, blades: far ? Math.max(3, Math.round(14 - far * 1.7 + rand() * 6 - 3)) : 21 });
    }
  }
  return towers;
}

function glowTexture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const ctx = canvas.getContext('2d');
  const fill = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  fill.addColorStop(0, 'rgba(255,255,255,1)');
  fill.addColorStop(0.3, 'rgba(255,255,255,.55)');
  fill.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 64, 64);
  return new CanvasTexture(canvas);
}

function build(canvas, { still, small }) {
  const renderer = new WebGLRenderer({ canvas, antialias: !small, powerPreference: 'high-performance' });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const scene = new ThreeScene();
  scene.background = new Color(NIGHT);
  scene.fog = new FogExp2(NIGHT, 0.026);
  const camera = new PerspectiveCamera(42, 1, 0.1, 160);
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.32;

  const key = new DirectionalLight(0xcfc2ff, 1.5);
  key.position.set(8, 14, 6);
  const violet = new PointLight(0x7b4dff, 170, 44, 1.6);
  const pink = new PointLight(0xff5fb8, 90, 36, 1.6);
  const teal = new PointLight(0x25d6c4, 70, 36, 1.6);
  scene.add(key, violet, pink, teal);

  const rand = random(20);
  const towers = planTowers(rand, small ? 3 : 5);

  // Every blade and every status light is one instance, so thousands of them cost only two draw calls.
  const blades = towers.flatMap((t) => Array.from({ length: t.blades }, (_, level) => ({ t, level, delay: t.far * 0.16 + level * 0.035, turn: rand() * 0.02 - 0.01 })));
  const bodies = new InstancedMesh(new RoundedBoxGeometry(BLADE.w, BLADE.h, BLADE.d, 2, 0.05), new MeshStandardMaterial({ color: 0xffffff, metalness: 0.72, roughness: 0.34 }), blades.length);
  bodies.instanceMatrix.setUsage(DynamicDrawUsage);
  const steel = [new Color(0x3b2f6b), new Color(0x2c2453), new Color(0x4a3a86)];
  const hero = new Color(0x7a55f0);
  blades.forEach((b, i) => bodies.setColorAt(i, b.t.far ? steel[Math.floor(rand() * 3)] : hero.clone().lerp(steel[2], b.level / 40)));
  bodies.frustumCulled = false;
  scene.add(bodies);

  const LIGHTS = 5;
  const lamps = new InstancedMesh(new BoxGeometry(0.1, 0.055, 0.02), new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), blades.length * LIGHTS * 2);
  lamps.instanceMatrix.setUsage(DynamicDrawUsage);
  lamps.frustumCulled = false;
  const bright = [new Color(0x6ff5e2).multiplyScalar(1.7), new Color(0xa98bff).multiplyScalar(2), new Color(0xff8fd0).multiplyScalar(1.6)];
  const dim = new Color(0x2a2150);
  const lampColor = () => (rand() < 0.42 ? dim : bright[rand() < 0.5 ? 0 : rand() < 0.75 ? 1 : 2]);
  for (let i = 0; i < lamps.count; i++) lamps.setColorAt(i, lampColor());
  scene.add(lamps);

  const place = new Matrix4();
  const at = new Vector3();
  const turn = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const one = new Vector3(1, 1, 1);
  const side = new Quaternion();
  const edge = new Vector3();
  const layBlades = (time) => {
    blades.forEach((b, i) => {
      const landed = still ? 1 : easeOut(Math.min(1, Math.max(0, (time - b.delay) / 1.1)));
      // Blades of the main tower slide out one after another, like drawers.
      const wave = b.t.far ? 0 : Math.max(0, Math.sin(time * 0.9 - b.level * 0.42)) ** 6;
      const lift = b.t.far ? 0 : Math.sin(time * 0.6) * 0.05 * b.level;
      at.set(b.t.x + wave * 0.75, 0.2 + b.level * STEP + lift + (1 - landed) * (9 + b.level * 0.4), b.t.z);
      turn.setFromAxisAngle(up, b.turn + (1 - landed) * 1.1);
      bodies.setMatrixAt(i, place.compose(at, turn, one.setScalar(landed || 0.0001)));
      one.setScalar(1);
      const { x, y, z } = at;
      side.setFromAxisAngle(up, Math.PI / 2).premultiply(turn);
      for (let n = 0; n < LIGHTS; n++) {
        const shift = -BLADE.w / 2 + 0.24 + n * 0.17;
        lamps.setMatrixAt((i * LIGHTS + n) * 2, place.compose(edge.set(shift, 0, BLADE.d / 2 + 0.005).applyQuaternion(turn).add(at.set(x, y, z)), turn, one.setScalar(landed || 0.0001)));
        lamps.setMatrixAt((i * LIGHTS + n) * 2 + 1, place.compose(edge.set(BLADE.w / 2 + 0.005, 0, -shift).applyQuaternion(turn).add(at.set(x, y, z)), side, one));
        one.setScalar(1);
      }
    });
    bodies.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
  };

  const floor = new Mesh(new PlaneGeometry(200, 200), new MeshStandardMaterial({ color: 0x1a1140, metalness: 0.55, roughness: 0.42 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  // Network cables run along the grid, half a cell away from the towers. Data travels on them.
  const reach = small ? 4 : 7;
  const half = GRID / 2;
  const cables = [];
  for (let i = -reach; i < reach; i++) {
    const c = i * GRID + half;
    cables.push(-reach * GRID, 0.03, c, reach * GRID, 0.03, c, c, 0.03, -reach * GRID, c, 0.03, reach * GRID);
  }
  const wires = new BufferGeometry();
  wires.setAttribute('position', new BufferAttribute(new Float32Array(cables), 3));
  scene.add(new LineSegments(wires, new LineBasicMaterial({ color: 0x5a3fc4, transparent: true, opacity: 0.55 })));

  const TRAIL = 34;
  const packets = Array.from({ length: small ? 18 : 46 }, () => ({
    alongX: rand() < 0.5, lane: (Math.floor(rand() * reach * 2) - reach) * GRID + half, speed: (5 + rand() * 9) * (rand() < 0.5 ? -1 : 1), offset: rand() * 100, color: new Color(GLOW[Math.floor(rand() * GLOW.length)]),
  }));
  const path = new Float32Array(packets.length * TRAIL * 3);
  const tint = new Float32Array(packets.length * TRAIL * 3);
  packets.forEach((p, i) => { for (let n = 0; n < TRAIL; n++) p.color.clone().multiplyScalar(2.2 * (1 - n / TRAIL) ** 2).toArray(tint, (i * TRAIL + n) * 3); });
  const traffic = new BufferGeometry();
  traffic.setAttribute('position', new BufferAttribute(path, 3).setUsage(DynamicDrawUsage));
  traffic.setAttribute('color', new BufferAttribute(tint, 3));
  const dot = glowTexture();
  const stream = new Points(traffic, new PointsMaterial({ size: 0.42, map: dot, vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false }));
  stream.frustumCulled = false;
  scene.add(stream);
  const span = reach * GRID * 2;
  const movePackets = (time) => {
    packets.forEach((p, i) => {
      for (let n = 0; n < TRAIL; n++) {
        const raw = p.offset + p.speed * (time - n * 0.009);
        const along = (((raw % span) + span) % span) - span / 2;
        const o = (i * TRAIL + n) * 3;
        path[o] = p.alongX ? along : p.lane;
        path[o + 1] = 0.07;
        path[o + 2] = p.alongX ? p.lane : along;
      }
    });
    traffic.attributes.position.needsUpdate = true;
  };

  const composer = small ? null : new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 }));
  if (composer) {
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new UnrealBloomPass(new Vector2(512, 512), 0.5, 0.5, 0.86));
    composer.addPass(new OutputPass());
  }

  const position = new Vector3(...VIEWS.home.from).multiplyScalar(1.5);
  const focus = new Vector3(...VIEWS.home.at);
  const pointer = new Vector2();
  const lean = new Vector2();
  const goal = new Vector3();
  let view = VIEWS.home;
  let scroll = 0;
  let wide = true;

  return {
    setView(name) { view = VIEWS[name]; },
    setPointer(x, y) { pointer.set(x, y); },
    setScroll(value) { scroll = value; },
    resize(width, height) {
      wide = width / height > 1.1;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.5 : 1.6));
      renderer.setSize(width, height, false);
      composer?.setPixelRatio(renderer.getPixelRatio());
      composer?.setSize(width, height);
      camera.aspect = width / height;
      camera.fov = wide ? 42 : 58;
      camera.updateProjectionMatrix();
    },
    frame(time, delta) {
      layBlades(time);
      movePackets(time);
      if (!still) for (let i = 0; i < 26; i++) lamps.setColorAt(Math.floor(rand() * lamps.count), lampColor());
      lamps.instanceColor.needsUpdate = true;
      violet.position.set(Math.sin(time * 0.35) * 9, 9.5, Math.cos(time * 0.35) * 9);
      pink.position.set(Math.cos(time * 0.27) * 13, 7, Math.sin(time * 0.31) * 12);
      teal.position.set(Math.sin(time * 0.22 + 2) * 14, 6.4, Math.cos(time * 0.26 + 1) * 13);

      const follow = still ? 1 : 1 - Math.exp(-delta * 1.9);
      lean.lerp(pointer, still ? 0 : 1 - Math.exp(-delta * 3));
      const angle = Math.sin(time * 0.11) * 0.22 * view.sway + scroll * 0.75;
      goal.set(...view.from).applyAxisAngle(up, angle);
      goal.y += scroll * 9;
      position.lerp(goal, follow);
      goal.set(wide ? view.at[0] : 0, view.at[1] + (wide ? 0 : 1.6), view.at[2]);
      if (view !== VIEWS.home) goal.set(...view.at);
      focus.lerp(goal, follow);
      camera.position.copy(position);
      camera.position.x += lean.x * 0.9;
      camera.position.y += lean.y * 0.6;
      camera.lookAt(focus);
      if (composer) composer.render(delta);
      else renderer.render(scene, camera);
    },
    dispose() {
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); o.dispose?.(); });
      room.dispose();
      environment.dispose();
      pmrem.dispose();
      dot.dispose();
      composer?.passes.forEach((p) => p.dispose?.());
      composer?.dispose();
      renderer.dispose();
    },
  };
}

/** A living data centre behind the public pages. Without WebGL the plain night colour stays. */
export default function Scene({ view }) {
  const holder = useRef(null);
  const world = useRef(null);

  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canvas = document.createElement('canvas');
    canvas.className = 'block size-full';
    holder.current.append(canvas);
    let instance;
    try {
      instance = build(canvas, { still, small: window.matchMedia('(max-width: 760px), (pointer: coarse)').matches });
    } catch {
      canvas.remove();
      return undefined;
    }
    world.current = instance;
    let handle = 0;
    let last = performance.now();
    let time = 0;
    const draw = (now) => {
      const delta = Math.min(0.05, (now - last) / 1000);
      last = now;
      time += delta;
      instance.frame(still ? 6 : time, delta);
      if (!still) handle = requestAnimationFrame(draw);
    };
    const redraw = () => { if (still) requestAnimationFrame(draw); };
    const resize = () => {
      instance.resize(window.innerWidth, window.innerHeight);
      redraw();
    };
    const visibility = () => {
      cancelAnimationFrame(handle);
      last = performance.now();
      if (!document.hidden) handle = requestAnimationFrame(draw);
    };
    const pointer = (e) => instance.setPointer((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2);
    const scroll = () => instance.setScroll(window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
    resize();
    handle = requestAnimationFrame(draw);
    canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: still ? 0 : 900, easing: 'ease-out' });
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', pointer, { passive: true });
    window.addEventListener('scroll', scroll, { passive: true });
    document.addEventListener('visibilitychange', visibility);
    instance.redraw = redraw;
    return () => {
      cancelAnimationFrame(handle);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', pointer);
      window.removeEventListener('scroll', scroll);
      document.removeEventListener('visibilitychange', visibility);
      instance.dispose();
      canvas.remove();
      world.current = null;
    };
  }, []);

  useEffect(() => {
    world.current?.setView(view);
    world.current?.redraw();
  }, [view]);

  return <div ref={holder} aria-hidden className="fixed inset-0 bg-night" />;
}
