import { getPalette, pickScene, pickSeason, readLook, saveLook, type Look, type Season, type TimeOfDay } from "./palette";
import { townConfig } from "./config";
import { drawAmbient, drawAmbientFront } from "./ambient";
import meSheet from "./sprites/me.png";
import { drawStatic, drawFront, drawLights, drawSnowfall, drawMe, drawPlates, stampMe, loadArt, FRAMES, type Art, type Facing } from "./draw";
import {
  T, S, W, H, areas, arrival, byId, hrefFor, prettyName,
  type Area, type Building, type BuildingId, type Dog, type Exit, type Landmark, type Tile
} from "./map";
import {
  WORLD_H, WORLD_W, ZOOM_H, ZOOM_W, followCam, fullCamera, snapCam, tileFromViewport,
  type Camera
} from "./camera";

export interface TownHooks {
  /** Show a line in the dialogue box */
  talk(text: string): void;
  /** Highlight a shortcut under the map (or none) */
  mark(id: BuildingId | null): void;
  /** Leave the town for a page */
  navigate(href: string): void;
  /** The dog has been petted enough: open the Time Stone */
  secret(): void;
}

export interface TownHandle {
  /** Light up a building, e.g. while its shortcut link is hovered or focused */
  setHover(id: BuildingId | null): void;
  /** Walk to a building and go in, as if it was clicked on the map */
  visit(id: BuildingId): void;
  /** The time and season picked with the Time Stone */
  look(): Look;
  /** Change them, without reloading */
  setLook(look: Look): void;
  /** Toggle between the zoomed follow-camera (mobile) and the full map view */
  setZoom(zoomed: boolean): void;
  /** Pause or resume ambient town animations (WCAG 2.2.2) */
  setPaused(paused: boolean): void;
  /** Enable or disable global keyboard walking controls (WCAG 2.1.4) */
  setKeys(enabled: boolean): void;
  destroy(): void;
}

const STEP_MS = 130;
/* One line for each pet; the last one opens the Time Stone. */
const PETS = [
  "Who's a good dog? Woof!",
  "Its tail is going. It's digging at something by the doghouse...",
  "Good find! The dog dug up a glowing green stone. Is that... the Time Stone?"
];
/* Pixel pictures for over the dog's head: "#" is the colour, "o" the outline. */
const HEART = [".oo.oo.", "o##o##o", "o#####o", "o#####o", ".o###o.", "..o#o..", "...o..."];
const CURIOUS = [".ooooooo.", "o#######o", "o##ooo##o", "o#o###o#o", "o#####o#o", "o####o##o", "o###o###o", "o#######o", "o###o###o", "o#######o", ".ooo#ooo.", "...ooo..."];
/** How many steps from the dog he has to be for it to look up at him */
const DOG_NOTICES = 3;
const KEYS: Record<string, Tile> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0], W: [0, -1], S: [0, 1], A: [-1, 0], D: [1, 0]
};

/**
 * Runs the walkable town on a canvas: arrows or WASD to walk, Enter to go inside,
 * or click and tap to walk somewhere. The page's shortcut links work without any of this.
 * `plates` is a see-through canvas lying over the map, for the name plates.
 */
export function createTown(cv: HTMLCanvasElement, plates: HTMLCanvasElement, hooks: TownHooks, time?: TimeOfDay, initialZoom = false, initialPaused = false, initialKeys = true): TownHandle {
  const ctx = cv.getContext("2d")!;
  const names = plates.getContext("2d")!;
  ctx.setTransform(S, 0, 0, S, 0, 0);
  ctx.imageSmoothingEnabled = false;
  let look = readLook();
  const sceneNow = () => (look.time === "auto" ? time ?? pickScene() : look.time);
  const seasonNow = () => (look.season === "auto" ? pickSeason() : look.season);
  let scene = sceneNow();
  let season = seasonNow();
  let C = getPalette(scene, season);
  const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let reduce = mq?.matches ?? false;
  let paused = initialPaused;
  let keysEnabled = initialKeys;
  const still = () => reduce || paused;
  let live = townConfig.animateScenery && !still();

  /* The ground, buildings and landmarks never move: draw them once, and again when the art arrives. */
  let art: Art = new Map();
  let alive = true;
  const bgs = new Map<Area, HTMLCanvasElement>();
  const fronts = new Map<Area, HTMLCanvasElement>();
  const paintBgs = () => {
    for (const a of Object.values(areas)) {
      const bg = bgs.get(a) ?? document.createElement("canvas");
      bg.width = W * T * S; bg.height = H * T * S;
      const g = bg.getContext("2d")!;
      g.setTransform(S, 0, 0, S, 0, 0);
      g.imageSmoothingEnabled = false;
      drawStatic(g, C, art, a, live);
      bgs.set(a, bg);
      if (!a.court) continue;
      const fg = fronts.get(a) ?? document.createElement("canvas");
      fg.width = bg.width; fg.height = bg.height;
      const f = fg.getContext("2d")!;
      f.setTransform(S, 0, 0, S, 0, 0);
      f.imageSmoothingEnabled = false;
      drawFront(f, C, art, a, live);
      fronts.set(a, fg);
    }
  };
  paintBgs();
  /* Each season's pictures are loaded once, when first wanted. */
  const arts = new Map<Season, Promise<Art>>();
  const artFor = (s: Season) => {
    let a = arts.get(s);
    if (!a) {
      arts.set(s, (a = loadArt(s === "winter")));
      a.catch(() => arts.delete(s));
    }
    return a;
  };
  artFor(season).then((a) => { if (alive && season === seasonNow()) { art = a; paintBgs(); } }).catch(() => {});

  /** Repaint for the scene and season wanted now. A new season waits for its pictures first. */
  function relight() {
    const s = seasonNow();
    artFor(s).then((a) => {
      if (!alive || s !== seasonNow()) return;
      art = a; season = s; scene = sceneNow(); C = getPalette(scene, season);
      paintBgs();
    }).catch(() => {});
  }
  const onReduce = () => {
    reduce = mq?.matches ?? false;
    const nextLive = townConfig.animateScenery && !still();
    if (nextLive !== live) { live = nextLive; paintBgs(); }
  };
  mq?.addEventListener("change", onReduce);
  /* A tab left open through dusk changes scene by itself. */
  const clock = window.setInterval(() => {
    if (sceneNow() !== scene || seasonNow() !== season) relight();
  }, 60000);

  /* Where he was standing when the page was last left, for this visit only. */
  const SPOT_KEY = "town-spot";
  const FACINGS = ["u", "d", "l", "r"];
  const areaIds = Object.keys(areas) as (keyof typeof areas)[];
  let area: Area = areas.town;
  let start = area.start;
  let startDir: Facing = "d";
  try {
    const s = JSON.parse(sessionStorage.getItem(SPOT_KEY) ?? "null");
    const a = s && areaIds.includes(s.area) ? areas[s.area as keyof typeof areas] : null;
    if (a && Number.isInteger(s.x) && Number.isInteger(s.y) && a.walkable(s.x, s.y)) {
      area = a; start = [s.x, s.y];
      if (FACINGS.includes(s.dir)) startDir = s.dir;
    }
  } catch { /* storage blocked, or nonsense in it */ }
  const me = { x: start[0], y: start[1], px: start[0], py: start[1], fx: start[0], fy: start[1], dir: startDir, t: 0, moving: false };
  const saveSpot = () => {
    const id = areaIds.find((k) => areas[k] === area);
    try { sessionStorage.setItem(SPOT_KEY, JSON.stringify({ area: id, x: me.x, y: me.y, dir: me.dir })); } catch { /* storage blocked */ }
  };
  let zoomed = initialZoom;
  const cam: Camera = zoomed
    ? { ...followCam(start[0], start[1], ZOOM_W, ZOOM_H), w: ZOOM_W, h: ZOOM_H }
    : fullCamera();
  let tap: { id: number; sx: number; sy: number } | null = null;
  const syncCanvasSize = () => {
    const cw = cam.w * S, ch = cam.h * S;
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    ctx.imageSmoothingEnabled = false;
  };
  syncCanvasSize();
  const snapCameraToMe = () => {
    if (!zoomed) return;
    const pos = followCam(me.x, me.y, cam.w, cam.h);
    cam.x = pos.x; cam.y = pos.y;
  };
  let fadeAt = -1e9;
  let lastNow = 0;
  const playing = new Map<Building, number>();
  let autoExit: Exit | null = null;
  let path: Tile[] = [];
  let autoEnter: Building | null = null;
  let autoLook: Landmark | null = null;
  let autoPet = false;
  let pets = 0;
  let petAt = -1e9;
  let hearts = 0;
  let dogHover = false;
  let opening = 0;
  let here: Building | null = null;
  let hover: Building | null = null;
  let held: Tile | null = null;
  let touchy = false;
  let raf = 0;
  let leaving = 0;

  function stepTo(dx: number, dy: number, now: number) {
    me.dir = dx < 0 ? "l" : dx > 0 ? "r" : dy < 0 ? "u" : "d";
    const nx = me.x + dx, ny = me.y + dy;
    const exit = area.exitFrom(me.x, me.y, dx);
    if (exit) { travel(exit, now); return; }
    if (!area.walkable(nx, ny)) { bump(nx, ny); return; }
    me.px = me.x; me.py = me.y; me.x = nx; me.y = ny; me.t = now; me.moving = true;
  }

  /** Walk off the edge into the next area, and in from the other side. */
  function travel(exit: Exit, now: number) {
    const [ax, ay] = arrival(exit, me.y);
    area = areas[exit.to];
    here = null; hover = null; autoExit = null; autoLook = null; autoPet = false; path = []; pets = 0; hearts = 0; dogHover = false;
    me.px = ax + (exit.side === "r" ? -1 : 1); me.py = ay; me.x = ax; me.y = ay; me.t = now; me.moving = true;
    snapCameraToMe();
    fadeAt = still() ? -1e9 : now;
    hooks.talk(exit.say);
    hooks.mark(null);
  }

  function next(now: number) {
    const n = path.shift();
    if (n) { stepTo(n[0] - me.x, n[1] - me.y, now); return; }
    if (autoExit) { stepTo(autoExit.side === "r" ? 1 : -1, 0, now); return; }
    if (held) stepTo(held[0], held[1], now);
  }

  function bump(x: number, y: number) {
    const sg = area.signAt(x, y), m = area.landmarkAt(x, y);
    if (sg) hooks.talk(sg.say);
    else if (m) hooks.talk(m.say);
    else if (area.dogAt(x, y)) hooks.talk(touchy ? "A very good dog. It wants a pet." : "A very good dog. Press Enter to pet it.");
    else if (y === 2) hooks.talk("Just hedges up there, and the CN Tower over them. I'm from Toronto.");
  }

  function arrived() {
    saveSpot();
    const b = area.buildingAtDoor(me.x, me.y);
    if (b !== here) {
      here = b;
      if (b) { hooks.talk(b.say.replace("Press Enter", touchy ? "Tap again" : "Press Enter")); hooks.mark(b.id); }
      else if (!path.length) hooks.mark(hover ? hover.id : null);
    }
    if (b && autoEnter === b && !path.length) go(b);
    if (autoLook && !path.length) lookAt(autoLook);
    if (autoPet && !path.length) pet();
  }

  /** Turn to face a landmark and say the line about it. */
  function lookAt(m: Landmark) {
    autoLook = null;
    me.dir = me.y < m.y ? "d" : "u";
    hooks.talk(m.say);
  }

  /** Is he close enough to reach the dog? */
  const byTheDog = () => {
    const d = area.dog;
    return !!d && [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => area.dogAt(me.x + dx, me.y + dy));
  };

  function pet() {
    autoPet = false;
    if (opening) return;
    /* face it */
    me.dir = area.dogAt(me.x - 1, me.y) ? "l" : area.dogAt(me.x, me.y + 1) ? "d" : area.dogAt(me.x, me.y - 1) ? "u" : "r";
    petAt = performance.now();
    hooks.talk(PETS[pets]);
    hearts = ++pets;
    if (pets < PETS.length) return;
    /* a moment to see all the hearts before the menu covers things */
    opening = window.setTimeout(() => { opening = 0; pets = 0; hearts = 0; held = null; hooks.secret(); }, 700);
  }

  function walkToDog(d: Dog) {
    const p = area.findPath([me.x, me.y], d.spot);
    if (!p) return;
    path = p; autoEnter = null; autoExit = null; held = null; autoLook = null; autoPet = true;
    if (!p.length && !me.moving) pet();
  }

  function go(b: Building) {
    hooks.talk(`Heading into the ${prettyName(b)}...`);
    window.clearTimeout(leaving);
    leaving = window.setTimeout(() => hooks.navigate(hrefFor(b)), still() ? 0 : 280);
  }

  function walkToBuilding(b: Building) {
    if (!area.buildings.includes(b)) {
      /* Every building is in town: come back from the rec field first. */
      const back = area.exits.find((e) => e.to === "town");
      if (!back) return;
      travel(back, performance.now());
      me.moving = false; me.px = me.x; me.py = me.y;
    }
    const p = area.findPath([me.x, me.y], b.door);
    if (!p) return;
    if (!p.length) { go(b); return; }
    path = p; autoEnter = b; autoPet = false; autoLook = null; autoExit = null; held = null;
    hooks.talk(`Walking to the ${prettyName(b)}...`);
  }

  function walkToLandmark(m: Landmark) {
    const p = area.findPath([me.x, me.y], m.spot);
    if (!p) return;
    path = p; autoEnter = null; autoExit = null; held = null; autoPet = false; autoLook = m;
    if (p.length) hooks.talk(`Walking to the ${m.called}...`);
    else if (!me.moving) lookAt(m);
  }

  /** The name plates, at the screen's resolution, keeping him and the court's front in front of them. */
  function paintPlates(fade: number, fr: number, view: Camera) {
    const rc = plates.getBoundingClientRect();
    const w = Math.round(rc.width * devicePixelRatio), h = Math.round(rc.height * devicePixelRatio);
    if (!w || !h) return;
    if (plates.width !== w || plates.height !== h) { plates.width = w; plates.height = h; }
    names.setTransform(1, 0, 0, 1, 0, 0);
    names.clearRect(0, 0, w, h);
    names.globalAlpha = 1 - Math.max(0, fade);
    drawPlates(names, C, { art, area, lit: (b) => b === hover || b === here, cam: view });
    names.globalAlpha = 1;
    names.globalCompositeOperation = "destination-out";
    const sheet = art.get(meSheet);
    const sx = w / view.w, sy = h / view.h;
    names.setTransform(sx, 0, 0, sy, -view.x * sx, -view.y * sy);
    if (sheet) stampMe(names, sheet, me.fx * T, me.fy * T, me.dir, fr);
    const fg = fronts.get(area);
    if (fg) names.drawImage(fg, 0, 0, W * T, H * T);
    names.globalCompositeOperation = "source-over";
  }

  /** Draw one of the pictures above, centred on x with its top at y. */
  function stamp(rows: string[], x: number, y: number, fill: string) {
    const left = Math.round(x - rows[0].length / 2);
    rows.forEach((row, j) => [...row].forEach((c, i) => {
      if (c === ".") return;
      ctx.fillStyle = c === "#" ? fill : "#14182b";
      ctx.fillRect(left + i, Math.round(y) + j, 1, 1);
    }));
  }

  /** Over the dog: a "?" when it notices you, then a heart for each pet so far. */
  function drawDogMood(now: number) {
    const d = area.dog;
    if (!d) return;
    const x = (d.x + 1.5) * T - 3, y = d.y * T + 9;
    if (hearts) {
      /* the newest heart drops into place */
      const hop = still() ? 0 : Math.round(Math.max(0, 1 - (now - petAt) / 250) * 5);
      for (let i = 0; i < hearts; i++) stamp(HEART, x + (i - (hearts - 1) / 2) * 8, y - 4 - (i === hearts - 1 ? hop : 0), "#ff6b81");
      return;
    }
    const away = Math.max(d.x - me.x, 0, me.x - (d.x + d.w - 1)) + Math.max(d.y - me.y, 0, me.y - (d.y + d.h - 1));
    if (dogHover || away <= DOG_NOTICES) stamp(CURIOUS, x + 3, y - 4 + (still() ? 0 : Math.floor(now / 400) % 2), "#ffffff");
  }

  function frame(now: number) {
    const dt = Math.min(100, now - (lastNow || now)); lastNow = now;
    if (me.moving) {
      const k = Math.min(1, (now - me.t) / STEP_MS);
      me.fx = me.px + (me.x - me.px) * k; me.fy = me.py + (me.y - me.py) * k;
      if (k >= 1) { me.moving = false; arrived(); }
    }
    if (!me.moving) next(now);
    if (zoomed) {
      const goal = followCam(me.fx, me.fy, cam.w, cam.h);
      const alpha = still() ? 1 : 1 - Math.exp(-dt / 110);
      cam.x = Math.abs(goal.x - cam.x) < 0.25 ? goal.x : cam.x + (goal.x - cam.x) * alpha;
      cam.y = Math.abs(goal.y - cam.y) < 0.25 ? goal.y : cam.y + (goal.y - cam.y) * alpha;
    }
    const view = snapCam(cam);
    ctx.setTransform(S, 0, 0, S, -Math.round(view.x * S), -Math.round(view.y * S));
    ctx.imageSmoothingEnabled = false;
    const bg = bgs.get(area);
    if (bg) ctx.drawImage(bg, 0, 0, W * T, H * T);
    /* Fade each building's animation in while it's hovered (or always, with loopAnimations on). */
    for (const b of area.buildings) {
      const want = !still() && (townConfig.loopAnimations || (townConfig.animateOnHover && (b === hover || b === here)));
      const k = playing.get(b) ?? 0;
      playing.set(b, Math.max(0, Math.min(1, k + (want ? dt : -dt) / 260)));
    }
    if (live) drawAmbient(ctx, C, art, area, now);
    drawLights(ctx, C, { now, reduce: still(), art, area, lit: (b) => b === hover || b === here, play: (b) => playing.get(b) ?? 0 });
    const fr = me.moving ? Math.floor(now / 120) % FRAMES : 0;
    drawMe(ctx, C, art, me.fx * T, me.fy * T, me.dir, fr, now, still());
    const fg = fronts.get(area);
    if (fg) ctx.drawImage(fg, 0, 0, W * T, H * T);
    if (live) drawAmbientFront(ctx, C, art, area, now);
    drawDogMood(now);
    if (C.winter && !still()) drawSnowfall(ctx, now);
    const fade = 1 - (now - fadeAt) / 420;
    if (fade > 0) { ctx.fillStyle = `rgba(13,16,32,${fade.toFixed(2)})`; ctx.fillRect(0, 0, W * T, H * T); }
    paintPlates(fade, fr, view);
    raf = requestAnimationFrame(frame);
  }

  const tileAt = (e: PointerEvent): Tile => {
    const rc = cv.getBoundingClientRect();
    return tileFromViewport((e.clientX - rc.left) / rc.width, (e.clientY - rc.top) / rc.height, snapCam(cam));
  };

  function handleTap(e: PointerEvent) {
    touchy = e.pointerType === "touch";
    autoPet = false;
    const [tx, ty] = tileAt(e);
    const b = area.buildingAt(tx, ty);
    if (b) { if (here === b) go(b); else walkToBuilding(b); return; }
    const m = area.landmarkAt(tx, ty);
    if (m) { walkToLandmark(m); return; }
    const d = area.dogAt(tx, ty);
    if (d) { walkToDog(d); return; }
    const sg = area.signAt(tx, ty);
    if (sg) {
      bump(tx, ty);
      /* A sign that points to another area takes you there */
      const way = sg.to ? area.exitNear(tx, ty, sg.to) : null;
      if (way) { headOff(way.exit, way.edge); return; }
      const p0 = area.findPath([me.x, me.y], [tx, ty + 1]);
      if (p0) { path = p0; autoEnter = null; autoLook = null; autoExit = null; }
      return;
    }
    /* Tapping near the edge of the map, by the road, keeps going into the next area. */
    const way = area.exitNear(tx, ty);
    if (way) { headOff(way.exit, way.edge); return; }
    const p = area.findPath([me.x, me.y], [tx, ty]);
    if (p) { path = p; autoEnter = null; autoLook = null; held = null; autoExit = null; }
  }

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType === "touch") {
      tap = tap ? null : { id: e.pointerId, sx: e.clientX, sy: e.clientY };
      return;
    }
    handleTap(e);
  }

  /** Walk along the road to the edge of the map, then off it through the exit. */
  function headOff(exit: Exit, edge: Tile) {
    const p = area.findPath([me.x, me.y], edge);
    if (!p) return;
    path = p; autoEnter = null; autoLook = null; held = null; autoExit = exit;
  }

  function onPointerMove(e: PointerEvent) {
    if (tap && tap.id === e.pointerId && Math.hypot(e.clientX - tap.sx, e.clientY - tap.sy) > 8) {
      tap = null;
      return;
    }
    if (e.pointerType === "touch") return;
    const at = tileAt(e), b = area.buildingAt(...at);
    hover = b;
    dogHover = !!area.dogAt(...at);
    cv.style.cursor = b || dogHover ? "pointer" : "crosshair";
  }
  function onPointerUp(e: PointerEvent) {
    if (!tap || tap.id !== e.pointerId) return;
    tap = null;
    handleTap(e);
  }
  function onPointerCancel(e: PointerEvent) {
    if (tap && tap.id === e.pointerId) tap = null;
  }
  const onPointerLeave = () => { hover = null; dogHover = false; };

  const mapVisible = () => { const rc = cv.getBoundingClientRect(); return rc.bottom > 60 && rc.top < innerHeight - 40; };
  const typingInField = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    /* keys pressed in the Time Stone menu are its own, too */
    return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest?.("dialog"));
  };

  /* Keyboard walking is on by default and can be toggled off via setKeys (WCAG 2.1.4). */
  function onKeyDown(e: KeyboardEvent) {
    if (!keysEnabled || e.altKey || e.ctrlKey || e.metaKey || typingInField(e)) return;
    const d = KEYS[e.key];
    if (d) {
      if (!mapVisible()) return;
      e.preventDefault();
      /* Walking means the player is driving the town: a link left focused (e.g. a workbench item) must not steal Enter. */
      const focused = document.activeElement as HTMLElement | null;
      if (focused?.closest("a,button")) focused.blur();
      held = d; path = []; autoPet = false; autoEnter = null; autoLook = null; autoExit = null;
      if (!me.moving) stepTo(d[0], d[1], performance.now());
      return;
    }
    const t = e.target as HTMLElement | null;
    if ((e.key === "Enter" || e.key === " ") && here && !t?.closest?.("a,button")) {
      e.preventDefault();
      go(here);
    } else if ((e.key === "Enter" || e.key === " ") && !me.moving && byTheDog() && mapVisible() && !t?.closest?.("a,button")) {
      e.preventDefault();
      if (!e.repeat) pet();
    }
  }
  function onKeyUp(e: KeyboardEvent) {
    const d = KEYS[e.key];
    if (d && held && held[0] === d[0] && held[1] === d[1]) held = null;
  }
  const onBlur = () => { held = null; };
  /* Coming back with the browser's back button restores the page from cache: forget the trip,
     but stay where he was standing (including at a door, so Enter still works there).
     The cache also keeps keyboard focus on the link that was clicked (e.g. an "On the workbench" item),
     so Enter would re-activate that link instead of entering the building. Let go of it. */
  const onPageShow = (e: PageTransitionEvent) => {
    if (!e.persisted) return;
    path = []; autoEnter = null; autoLook = null;
    window.clearTimeout(leaving);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  cv.addEventListener("pointerdown", onPointerDown);
  cv.addEventListener("pointermove", onPointerMove);
  cv.addEventListener("pointerup", onPointerUp);
  cv.addEventListener("pointercancel", onPointerCancel);
  cv.addEventListener("pointerleave", onPointerLeave);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pageshow", onPageShow);
  /* Back in town after a trip: if he was left at a door, say so and light it up again. */
  if (area.buildingAtDoor(me.x, me.y)) arrived();
  raf = requestAnimationFrame(frame);
  document.fonts?.load("8px Silkscreen").catch(() => {});

  return {
    setHover(id) { hover = id && area.buildings.includes(byId[id]) ? byId[id] : null; },
    visit(id) {
      const b = byId[id];
      /* Reduced motion skips the walk and goes straight in. */
      autoPet = false;
      if (here === b || still()) go(b); else walkToBuilding(b);
    },
    look: () => look,
    setLook(next) {
      look = next;
      saveLook(next);
      relight();
    },
    setZoom(next) {
      if (zoomed === next) return;
      zoomed = next;
      tap = null;
      if (zoomed) {
        const pos = followCam(me.fx, me.fy, ZOOM_W, ZOOM_H);
        cam.x = pos.x; cam.y = pos.y; cam.w = ZOOM_W; cam.h = ZOOM_H;
      } else {
        cam.x = 0; cam.y = 0; cam.w = WORLD_W; cam.h = WORLD_H;
      }
      syncCanvasSize();
    },
    setPaused(next) {
      if (paused === next) return;
      paused = next;
      const nextLive = townConfig.animateScenery && !still();
      if (nextLive !== live) { live = nextLive; paintBgs(); }
    },
    setKeys(next) {
      keysEnabled = next;
      if (!next) held = null;
    },
    destroy() {
      alive = false;
      clearInterval(clock);
      cancelAnimationFrame(raf);
      window.clearTimeout(leaving);
      window.clearTimeout(opening);
      mq?.removeEventListener("change", onReduce);
      cv.removeEventListener("pointerdown", onPointerDown);
      cv.removeEventListener("pointermove", onPointerMove);
      cv.removeEventListener("pointerup", onPointerUp);
      cv.removeEventListener("pointercancel", onPointerCancel);
      cv.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pageshow", onPageShow);
    }
  };
}
