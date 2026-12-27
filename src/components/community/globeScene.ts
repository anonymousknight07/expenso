import * as THREE from "three";
import { LAND, type Figure, type Spot } from "./placePeople";

export interface GlobeScene {
  setPeople(figures: Figure[]): void;
  /** Turns the globe to a country and marks it with a ring. */
  spotlight(code: string): void;
  dispose(): void;
}

interface Options {
  /** Turned towards the viewer first. */
  facing: Spot;
  reducedMotion: boolean;
  /** Country under the pointer (or null) and where to put its label, in pixels. */
  onHover(code: string | null, x: number, y: number): void;
}

const RADIUS = 1;
const FIGURE_HEIGHT = 0.105;
const CLOTHES = ["#ea5a0c", "#fbd29a", "#ffffff", "#f97f36", "#d13a05", "#ffe6d3"];
const SKIN = ["#f1c9a5", "#c68863", "#8d5524", "#e0ac69", "#5c3a26"];
const LAND_QUIET = new THREE.Color("#5b4a40");
const LAND_LIVELY = new THREE.Color("#f28a45");

const rad = Math.PI / 180;
const onSphere = ({ lat, lon }: Spot, r = RADIUS) =>
  new THREE.Vector3(Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad), Math.cos(lat * rad) * Math.cos(lon * rad)).multiplyScalar(r);
const easeOutBack = (k: number) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
/** A repeatable number from 0 to 1 for item `i`, so people keep their looks. */
const scatter = (i: number) => (Math.sin(i * 127.1 + 11.7) * 43758.5453) % 1 + (Math.sin(i * 127.1 + 11.7) < 0 ? 1 : 0);

export function createGlobe(host: HTMLElement, { facing, reducedMotion, onHover }: Options): GlobeScene {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:pan-y;cursor:grab";
  canvas.setAttribute("aria-hidden", "true");
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  camera.position.z = 4.45;
  scene.add(new THREE.HemisphereLight("#fff4ec", "#3a1505", 1.9));
  const sun = new THREE.DirectionalLight("#ffffff", 2.1);
  sun.position.set(-2, 2.6, 3.4);
  scene.add(sun);

  const globe = new THREE.Group();
  scene.add(globe);
  const trash: { dispose(): void }[] = [renderer];
  const keep = <T extends { dispose(): void }>(thing: T): T => (trash.push(thing), thing);

  const ball = new THREE.Mesh(
    keep(new THREE.SphereGeometry(RADIUS * 0.996, 64, 48)),
    keep(new THREE.MeshStandardMaterial({ color: "#241a15", roughness: 0.85 }))
  );
  globe.add(ball);

  // ── Land ───────────────────────────────────────────────────────────
  const dots = Object.entries(LAND).flatMap(([code, flat]) =>
    Array.from({ length: flat.length / 2 }, (_, i) => ({ code, lat: flat[i * 2], lon: flat[i * 2 + 1] }))
  );
  const land = new THREE.InstancedMesh(
    keep(new THREE.CircleGeometry(0.0105, 8)),
    keep(new THREE.MeshBasicMaterial({ color: "#ffffff" })),
    dots.length
  );
  keep(land);
  const helper = new THREE.Object3D();
  dots.forEach((dot, i) => {
    helper.position.copy(onSphere(dot, RADIUS * 1.0005));
    helper.lookAt(helper.position.clone().multiplyScalar(2));
    helper.updateMatrix();
    land.setMatrixAt(i, helper.matrix);
    land.setColorAt(i, LAND_QUIET);
  });
  globe.add(land);

  // ── People: a body and a head, standing upright on the ground ──────
  const profile = [[0, 0], [0.15, 0], [0.17, 0.05], [0.19, 0.4], [0.24, 0.6], [0.2, 0.68], [0.08, 0.72], [0, 0.72]];
  const bodyShape = keep(new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 14));
  const headShape = keep(new THREE.SphereGeometry(0.155, 14, 10).translate(0, 0.86, 0));
  const matter = keep(new THREE.MeshStandardMaterial({ roughness: 0.6 }));
  let bodies: THREE.InstancedMesh | null = null;
  let heads: THREE.InstancedMesh | null = null;
  let people: { key: string; code: string; at: THREE.Vector3; size: number; born: number }[] = [];
  const upright = new THREE.Vector3(0, 1, 0);

  const ring = new THREE.Mesh(
    keep(new THREE.RingGeometry(0.9, 1, 48)),
    keep(new THREE.MeshBasicMaterial({ color: "#ffa668", transparent: true, opacity: 0, side: THREE.DoubleSide }))
  );
  globe.add(ring);
  let ringStart = -Infinity;

  // ── Movement ───────────────────────────────────────────────────────
  const tilt = (lat: number) => Math.max(-0.7, Math.min(0.7, lat * rad));
  let yaw = -facing.lon * rad;
  let pitch = tilt(facing.lat * 0.75);
  let spin = 0;
  let target: { yaw: number; pitch: number } | null = null;
  let grabbed: { x: number; y: number } | null = null;
  let idleUntil = 0;
  let visible = true;
  let frame = 0;
  let last = performance.now();
  let dirty = true;

  const standPeople = (now: number) => {
    if (!bodies || !heads) return false;
    let growing = false;
    people.forEach((p, i) => {
      const k = reducedMotion ? 1 : Math.max(0, Math.min(1, (now - p.born) / 650));
      if (k < 1) growing = true;
      helper.position.copy(p.at);
      helper.quaternion.setFromUnitVectors(upright, p.at.clone().normalize());
      helper.scale.setScalar(Math.max(0.0001, p.size * easeOutBack(k)));
      helper.updateMatrix();
      bodies!.setMatrixAt(i, helper.matrix);
      heads!.setMatrixAt(i, helper.matrix);
    });
    helper.scale.setScalar(1);
    bodies.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = true;
    return growing;
  };

  let growing = false;
  const draw = (now: number) => {
    frame = 0;
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (target) {
      const k = 1 - Math.exp(-dt * 4);
      yaw += (target.yaw - yaw) * k;
      pitch += (target.pitch - pitch) * k;
      dirty = true;
      if (Math.abs(target.yaw - yaw) + Math.abs(target.pitch - pitch) < 0.002) target = null;
    } else if (!grabbed) {
      if (Math.abs(spin) > 0.01) {
        yaw += spin * dt;
        spin *= Math.exp(-dt * 2.5);
        dirty = true;
      } else if (!reducedMotion && now > idleUntil) {
        yaw += dt * 0.09;
        dirty = true;
      }
    }
    if (growing) {
      growing = standPeople(now);
      dirty = true;
    }
    const age = (now - ringStart) / 1400;
    const ringOn = age >= 0 && age < 1 && !reducedMotion;
    if (ringOn || ring.visible) dirty = true;
    ring.visible = ringOn;
    if (ringOn) {
      ring.scale.setScalar(0.03 + 0.2 * (1 - (1 - age) ** 3));
      ring.material.opacity = 1 - age;
    }
    if (dirty) {
      globe.rotation.set(pitch, yaw, 0, "XYZ");
      renderer.render(scene, camera);
      dirty = false;
    }
    if (visible && !document.hidden) frame = requestAnimationFrame(draw);
  };
  const wake = () => {
    if (!frame && visible && !document.hidden) {
      last = performance.now();
      frame = requestAnimationFrame(draw);
    }
  };

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Keep the whole globe in view on narrow screens
    camera.fov = w >= h ? 30 : (2 * Math.atan(Math.tan(15 * rad) * (h / w))) / rad;
    camera.updateProjectionMatrix();
    dirty = true;
  };

  // ── Pointer ────────────────────────────────────────────────────────
  const ray = new THREE.Raycaster();
  const hover = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    ray.setFromCamera(new THREE.Vector2((x / box.width) * 2 - 1, 1 - (y / box.height) * 2), camera);
    const hit = ray.intersectObject(ball)[0];
    if (!hit) return onHover(null, 0, 0);
    const spot = globe.worldToLocal(hit.point.clone()).normalize();
    let best: string | null = null;
    let near = Math.cos(5 * rad);
    for (const p of people) {
      const cos = p.at.dot(spot) / p.at.length();
      if (cos <= near) continue;
      near = cos;
      best = p.code;
    }
    // Hold still while someone reads the label
    if (best) idleUntil = performance.now() + 2500;
    onHover(best, x, y);
  };
  const down = (e: PointerEvent) => {
    grabbed = { x: e.clientX, y: e.clientY };
    target = null;
    spin = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
    hover(e);
  };
  const move = (e: PointerEvent) => {
    if (!grabbed) return hover(e);
    const perPixel = 2.6 / Math.max(1, canvas.clientHeight);
    const dx = (e.clientX - grabbed.x) * perPixel;
    yaw += dx;
    pitch = Math.max(-1, Math.min(1, pitch + (e.clientY - grabbed.y) * perPixel));
    spin = dx * 40;
    grabbed = { x: e.clientX, y: e.clientY };
    dirty = true;
    if (Math.abs(dx) > 0.004) onHover(null, 0, 0);
  };
  const up = () => {
    grabbed = null;
    idleUntil = performance.now() + 2500;
    canvas.style.cursor = "grab";
  };
  const leave = () => onHover(null, 0, 0);
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("pointerleave", leave);
  document.addEventListener("visibilitychange", wake);

  const sizeWatch = new ResizeObserver(resize);
  sizeWatch.observe(host);
  const viewWatch = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  });
  viewWatch.observe(host);
  resize();
  wake();

  return {
    setPeople(figures) {
      const known = new Map(people.map((p) => [p.key, p.born]));
      const now = performance.now();
      const perCountry: Record<string, number> = {};
      let fresh = 0;
      people = figures.map((f) => {
        const nth = (perCountry[f.code] = (perCountry[f.code] ?? 0) + 1);
        const key = `${f.code}#${nth}`;
        const seed = nth * 13 + f.code.charCodeAt(0) * 31 + f.code.charCodeAt(1);
        // The first crowd walks on one after another; later arrivals pop up at once.
        const born = known.get(key) ?? now + (known.size ? 0 : Math.min(1800, 250 + fresh++ * 35));
        return { key, code: f.code, at: onSphere(f), size: FIGURE_HEIGHT * (0.9 + 0.2 * scatter(seed)), born };
      });

      for (const mesh of [bodies, heads]) {
        mesh?.removeFromParent();
        mesh?.dispose();
      }
      bodies = heads = null;
      if (people.length) {
        bodies = new THREE.InstancedMesh(bodyShape, matter, people.length);
        heads = new THREE.InstancedMesh(headShape, matter, people.length);
        const colour = new THREE.Color();
        people.forEach((p, i) => {
          const seed = i * 7 + p.code.charCodeAt(1);
          bodies!.setColorAt(i, colour.set(CLOTHES[Math.floor(scatter(seed) * CLOTHES.length)]));
          heads!.setColorAt(i, colour.set(SKIN[Math.floor(scatter(seed + 3) * SKIN.length)]));
        });
        // Instances move after the first draw, so three.js must not skip them by their old bounds
        bodies.frustumCulled = heads.frustumCulled = false;
        globe.add(bodies, heads);
      }
      const lively = new Set(people.map((p) => p.code));
      dots.forEach((dot, i) => land.setColorAt(i, lively.has(dot.code) ? LAND_LIVELY : LAND_QUIET));
      if (land.instanceColor) land.instanceColor.needsUpdate = true;
      growing = standPeople(now);
      dirty = true;
      wake();
    },
    spotlight(code) {
      const flat = LAND[code];
      if (!flat) return;
      const spot = { lat: flat[0], lon: flat[1] };
      ring.position.copy(onSphere(spot, RADIUS * 1.004));
      ring.lookAt(globe.localToWorld(onSphere(spot, 3)));
      ringStart = performance.now() + (reducedMotion ? 0 : 500);
      const turn = -spot.lon * rad;
      target = { yaw: turn + Math.round((yaw - turn) / (2 * Math.PI)) * 2 * Math.PI, pitch: tilt(spot.lat * 0.75) };
      if (reducedMotion) {
        ({ yaw, pitch } = target);
        target = null;
      }
      idleUntil = performance.now() + 4000;
      dirty = true;
      wake();
    },
    dispose() {
      visible = false;
      cancelAnimationFrame(frame);
      sizeWatch.disconnect();
      viewWatch.disconnect();
      document.removeEventListener("visibilitychange", wake);
      for (const mesh of [bodies, heads]) mesh?.dispose();
      for (const thing of trash) thing.dispose();
      canvas.remove();
    },
  };
}
