import { createFrameLoop, motionIsInstant, springAtRest, springStep, type SpringState } from "@/lib/motion/spring";
import type { Place, StageLayout, StageMode } from "./layouts";

/** Faces travel on this spring: about 0.55 s to settle, with no overshoot. */
const TRAVEL = 10.5;
const RESIZE = 12;
const TRACE_POINTS = 64;
const TRACE_STEP_S = 0.05;
const TRACE_PITCH = 5;
/** Names step aside while faces travel to another view, then come back where they belong. */
const NAMES_AWAY_MS = 220;
/** Without motion a voice is a steady light instead of one that follows it. */
const STEADY_LEVEL = 0.6;
/** The smallest change in a speaker's light worth drawing. */
const GLOW_STEP = 0.12;

interface FaceParts {
  root: HTMLElement;
  body: HTMLElement;
  light: HTMLElement;
  label: HTMLElement;
}

interface FaceBody {
  x: SpringState;
  y: SpringState;
  r: SpringState;
  place: Place;
  drag: { x: number; y: number } | null;
  /** The last thing written, so a still face is not written again. */
  wrote: string;
}

interface Voice {
  speaking: boolean;
  level: number;
  /** Follows `level` smoothly, for what is drawn on the canvas. */
  shown: number;
  trace: Float32Array;
}

const still = (position: number): SpringState => ({ position, velocity: 0 });

/**
 * Moves the faces. A layout says where everyone belongs; this takes them there on springs
 * and writes transforms straight to the elements, so nothing is drawn again by React while
 * they move. At rest it is asleep: no frame is asked for until something changes.
 *
 * The light around a speaker is not driven from here. Its strength is set once per meter
 * tick and CSS fades between, so a voice costs no frames in Drops and Close-up.
 */
export class StageEngine {
  private container: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private layout: StageLayout | null = null;
  private readonly faces = new Map<string, FaceParts>();
  private readonly bodies = new Map<string, FaceBody>();
  private readonly voices = new Map<string, Voice>();
  private readonly colors = new Map<string, string>();
  private table: { shape: NonNullable<StageLayout["table"]>; alpha: SpringState } | null = null;
  private traceClock = 0;
  private traceTick = 0;
  private painted = false;
  private namesTimer = 0;
  /** Faces are on their way, and the frames stepped since they were last sent somewhere. */
  private travelling = false;
  private steps = 0;
  private readonly loop = createFrameLoop((dt) => this.step(dt));

  get awake() {
    return this.loop.running;
  }

  attach(container: HTMLElement | null, canvas: HTMLCanvasElement | null) {
    this.container = container;
    this.canvas = canvas;
    if (!container) {
      this.loop.stop();
      window.clearTimeout(this.namesTimer);
    }
  }

  face(key: string, root: HTMLElement | null) {
    if (!root) {
      this.faces.delete(key);
      return;
    }
    const part = (name: string) => root.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
    this.faces.set(key, { root, body: part("body"), light: part("light"), label: part("label") });
    const body = this.bodies.get(key);
    if (body) {
      body.wrote = "";
      this.writePlace(key, body);
      this.writeFrame(key, body, true);
    }
    this.writeLight(key);
  }

  position(key: string) {
    const body = this.bodies.get(key);
    return body ? { x: body.x.position, y: body.y.position, place: body.place } : null;
  }

  /**
   * Take everyone to a new layout. `instant` places them (the first look at a room);
   * `jump` lists faces that appear in their place because something else covers the change.
   * `resized` says only the stage's size changed: faces go with their places at once, and
   * one on its way somewhere keeps the rest of its journey.
   */
  setLayout(layout: StageLayout, { instant = false, resized = false, jump }: { instant?: boolean; resized?: boolean; jump?: ReadonlySet<string> } = {}) {
    const before = this.layout;
    this.layout = layout;
    const placed = instant || motionIsInstant() || (resized && !this.travelling);
    // What sent the faces off can resize the stage too (a prompt under it coming or going),
    // and the new size arrives later in the same frame, after at most one step. Nobody has
    // been seen moving yet, so they leave from where they are, for where they now belong.
    const sameFrame = resized && this.steps <= 1;
    for (const key of this.bodies.keys()) if (!layout.places.has(key) && !this.faces.has(key)) this.bodies.delete(key);
    for (const [key, place] of layout.places) {
      const body = this.bodies.get(key);
      if (!body) {
        this.bodies.set(key, { x: still(place.x), y: still(place.y), r: still(placed ? place.r : place.r * 0.6), place, drag: null, wrote: "" });
      } else {
        const from = body.place;
        body.place = place;
        if (resized && !placed) {
          // A face in the hand stays there; one already in its place goes along with it.
          if (!body.drag && (!sameFrame || (body.x.position === from.x && body.y.position === from.y))) {
            body.x = { ...body.x, position: body.x.position + place.x - from.x };
            body.y = { ...body.y, position: body.y.position + place.y - from.y };
            const scale = place.r / from.r;
            body.r = { position: body.r.position * scale, velocity: body.r.velocity * scale };
          }
        } else if (placed || jump?.has(key)) {
          body.x = still(place.x);
          body.y = still(place.y);
          body.r = still(place.r);
        }
      }
      this.writePlace(key, this.bodies.get(key)!);
    }
    if (layout.table) this.table = { shape: layout.table, alpha: placed ? still(1) : this.table?.alpha ?? still(0) };
    if (layout.mode !== "voices") for (const voice of this.voices.values()) voice.trace.fill(0);
    if (this.container) {
      this.container.dataset.mode = layout.mode;
      if (before && before.mode !== layout.mode && !placed) this.setNamesAside(before.mode);
    }
    this.sizeCanvas(layout);
    this.colors.clear();
    if (placed) {
      this.settle();
      return;
    }
    if (resized) {
      // This frame has had its step, and resizing the canvas emptied it: draw both now.
      for (const [key, body] of this.bodies) if (layout.places.has(key)) this.writeFrame(key, body, false);
      this.paint();
    } else {
      this.travelling = true;
      this.steps = 0;
    }
    this.wake();
  }

  /** The theme changed: read the colours again. */
  repaint() {
    this.colors.clear();
    if (!this.loop.running) this.paint();
  }

  /** One meter tick for one person. */
  setVoice(key: string, speaking: boolean, level: number) {
    let voice = this.voices.get(key);
    if (!voice) this.voices.set(key, (voice = { speaking: false, level: 0, shown: 0, trace: new Float32Array(TRACE_POINTS) }));
    const next = speaking ? (motionIsInstant() ? STEADY_LEVEL : Math.round(Math.max(0, Math.min(1, level)) * 50) / 50) : 0;
    if (voice.speaking === speaking && voice.level === next) return;
    voice.speaking = speaking;
    voice.level = next;
    this.writeLight(key);
    if (this.drawsVoices()) this.wake();
  }

  forgetVoices(keep: ReadonlySet<string>) {
    for (const key of this.voices.keys()) if (!keep.has(key)) this.voices.delete(key);
  }

  drag(key: string, point: { x: number; y: number } | null) {
    const body = this.bodies.get(key);
    if (!body) return;
    if (!point && body.drag) {
      // Let go: it glides home from where the hand left it.
      body.x = still(body.drag.x);
      body.y = still(body.drag.y);
    }
    body.drag = point;
    if (motionIsInstant()) this.settle();
    else this.wake();
  }

  private wake() {
    if (!this.loop.running) {
      this.colors.clear();
      this.traceClock = 0;
    }
    this.loop.wake();
  }

  private drawsVoices() {
    return this.layout?.mode === "table" || this.layout?.mode === "voices";
  }

  private setNamesAside(from: StageMode) {
    if (!this.container || from === this.layout?.mode) return;
    this.container.dataset.names = "aside";
    window.clearTimeout(this.namesTimer);
    this.namesTimer = window.setTimeout(() => {
      if (this.container) delete this.container.dataset.names;
    }, NAMES_AWAY_MS);
  }

  private step(dt: number): boolean {
    const { layout } = this;
    if (!layout || !this.container) return false;
    let moving = false;
    for (const [key, body] of this.bodies) {
      if (!layout.places.has(key)) continue;
      const { place } = body;
      if (body.drag) {
        body.x = still(body.drag.x);
        body.y = still(body.drag.y);
      } else {
        body.x = springStep(body.x, place.x, dt, TRAVEL);
        body.y = springStep(body.y, place.y, dt, TRAVEL);
      }
      body.r = springStep(body.r, place.r, dt, RESIZE);
      const rests = (body.drag || (springAtRest(body.x, place.x, 0.2, 4) && springAtRest(body.y, place.y, 0.2, 4))) && springAtRest(body.r, place.r, 0.1, 2);
      if (rests) {
        if (!body.drag) {
          body.x = still(place.x);
          body.y = still(place.y);
        }
        body.r = still(place.r);
      } else moving = true;
      this.writeFrame(key, body, Boolean(rests));
    }
    this.steps += 1;
    this.travelling = moving;
    if (moving) {
      if (this.container.dataset.moving === undefined) this.container.dataset.moving = "";
    } else delete this.container.dataset.moving;
    const drawing = this.stepCanvas(dt);
    return moving || drawing;
  }

  /** Everyone in their place now, and to sleep. */
  private settle() {
    const { layout } = this;
    if (!layout) return;
    this.loop.stop();
    this.travelling = false;
    for (const [key, body] of this.bodies) {
      if (!layout.places.has(key)) continue;
      body.x = still(body.drag?.x ?? body.place.x);
      body.y = still(body.drag?.y ?? body.place.y);
      body.r = still(body.place.r);
      this.writeFrame(key, body, true);
    }
    if (this.container) delete this.container.dataset.moving;
    if (this.table) this.table = layout.table ? { shape: layout.table, alpha: still(1) } : null;
    for (const voice of this.voices.values()) voice.shown = voice.level;
    this.paint();
    if (!motionIsInstant() && this.drawsVoices() && [...this.voices.values()].some((voice) => voice.speaking)) this.wake();
  }

  // ---------- Elements ----------

  /** What changes with the layout and not with every frame. */
  private writePlace(key: string, { place }: FaceBody) {
    const face = this.faces.get(key);
    if (!face) return;
    const { style, dataset } = face.root;
    // A new layout often leaves most faces as they are, and writing the same value again
    // still makes the page work its styles out anew.
    const set = (name: string, value: string) => {
      if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
    };
    set("--r", String(place.r));
    set("--round", String(place.round));
    set("--name-width", `${place.nameWidth}px`);
    if (place.row) {
      set("--row-x", `${place.row.left - place.x}px`);
      set("--row-y", `${place.row.top - place.y}px`);
      set("--row-width", `${place.row.width}px`);
      set("--row-height", `${place.row.height}px`);
    }
    if (dataset.label !== place.label) dataset.label = place.label;
    const large = String(place.round < 1);
    if (dataset.large !== large) dataset.large = large;
    if (!place.compact) delete dataset.compact;
    else if (dataset.compact === undefined) dataset.compact = "";
  }

  private writeFrame(key: string, body: FaceBody, rests: boolean) {
    const face = this.faces.get(key);
    if (!face) return;
    const { place } = body;
    const at = (value: number) => (rests && !body.drag ? String(Math.round(value)) : value.toFixed(2));
    const x = body.x.position;
    const y = body.y.position;
    const r = body.r.position;
    const wrote = `${at(x)} ${at(y)} ${r.toFixed(2)} ${place.r} ${place.label} ${place.row?.nameX ?? ""}`;
    if (wrote === body.wrote) return;
    body.wrote = wrote;
    const move = (element: HTMLElement, transform: string) => {
      if (element.style.transform !== transform) element.style.transform = transform;
    };
    move(face.root, `translate(${at(x)}px, ${at(y)}px)`);
    move(face.body, Math.abs(r - place.r) < 0.01 ? "" : `scale(${(r / place.r).toFixed(4)})`);
    move(face.label, place.row
      ? `translate(${place.row.nameX - place.x}px, -50%)`
      : place.label === "above"
        ? `translate(-50%, calc(${at(-r - 6)}px - 100%))`
        : `translate(-50%, ${at(r + 6)}px)`);
  }

  private writeLight(key: string) {
    const face = this.faces.get(key);
    if (!face) return;
    const voice = this.voices.get(key);
    const glow = voice?.speaking ? 0.4 + 0.6 * voice.level : 0;
    // CSS fades between the steps. A change too small to see would only restart the fade,
    // and with a few people talking that kept the page busy on every frame.
    const shown = Number(face.light.style.getPropertyValue("--glow"));
    const switched = glow === 0 || shown === 0;
    if (glow === shown || (!switched && Math.abs(glow - shown) < GLOW_STEP)) return;
    face.light.style.setProperty("--glow", glow.toFixed(2));
  }

  // ---------- Canvas: the table, and the voice traces ----------

  private sizeCanvas({ width, height }: StageLayout) {
    const { canvas } = this;
    if (!canvas) return;
    const scale = window.devicePixelRatio || 1;
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    this.painted = false;
  }

  /** Returns whether there is more to draw. */
  private stepCanvas(dt: number): boolean {
    const { layout } = this;
    if (!layout) return false;
    let busy = false;
    if (this.table) {
      const target = layout.table ? 1 : 0;
      this.table.alpha = springStep(this.table.alpha, target, dt, RESIZE);
      if (!springAtRest(this.table.alpha, target, 0.01, 0.05)) busy = true;
      else if (target) this.table.alpha = still(1);
      else this.table = null;
    }
    if (this.drawsVoices()) {
      for (const voice of this.voices.values()) {
        voice.shown += (voice.level - voice.shown) * (1 - Math.exp(-dt * 11));
        if (voice.level === 0 && voice.shown < 0.005) voice.shown = 0;
        if (voice.speaking || voice.shown > 0) busy = true;
      }
    }
    if (layout.mode === "voices") {
      this.traceClock += dt;
      while (this.traceClock >= TRACE_STEP_S) {
        this.traceClock -= TRACE_STEP_S;
        this.traceTick += 1;
        for (const voice of this.voices.values()) {
          voice.trace.copyWithin(1, 0, TRACE_POINTS - 1);
          voice.trace[0] = voice.shown;
        }
      }
      if ([...this.voices.values()].some((voice) => voice.trace.some((value) => value > 0.02))) busy = true;
    }
    if (busy || this.painted) this.paint();
    return busy;
  }

  private color(key: string, element: Element | undefined, property: string) {
    let color = this.colors.get(key);
    if (color === undefined) {
      color = element ? getComputedStyle(element).getPropertyValue(property).trim() : "";
      this.colors.set(key, color);
    }
    return color;
  }

  private paint() {
    const { canvas, layout, container } = this;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !layout || !container) return;
    const scale = window.devicePixelRatio || 1;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, layout.width, layout.height);
    this.painted = false;
    if (this.table) this.paintTable(context, this.table.shape, Math.max(0, Math.min(1, this.table.alpha.position)));
    if (layout.mode === "voices" && !motionIsInstant()) this.paintTraces(context);
    context.globalAlpha = 1;
  }

  private paintTable(context: CanvasRenderingContext2D, { x, y, rx, ry }: NonNullable<StageLayout["table"]>, alpha: number) {
    const { layout, container } = this;
    this.painted = true;
    const speakers: { key: string; angle: number; level: number }[] = [];
    if (layout?.mode === "table") {
      for (const [key, voice] of this.voices) {
        const place = layout.places.get(key);
        if (place && voice.shown > 0.01) speakers.push({ key, level: voice.shown, angle: Math.atan2((place.y - y) / ry, (place.x - x) / rx) });
      }
    }
    // The edge leans a little towards whoever is talking.
    const edge = (angle: number) => {
      let lean = 0;
      for (const speaker of speakers) {
        const away = Math.atan2(Math.sin(angle - speaker.angle), Math.cos(angle - speaker.angle));
        lean += speaker.level * 14 * Math.exp(-(away * away) / 0.07);
      }
      return [x + Math.cos(angle) * (rx + lean), y + Math.sin(angle) * (ry + lean)] as const;
    };
    context.globalAlpha = alpha;
    context.beginPath();
    if (!speakers.length) context.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    else for (let index = 0; index < 180; index += 1) context.lineTo(...edge((index / 180) * Math.PI * 2));
    context.closePath();
    context.fillStyle = `hsl(${this.color("table", container ?? undefined, "--muted")})`;
    context.fill();
    if (!speakers.length) return;
    context.save();
    context.clip();
    for (const speaker of speakers) {
      const [cx, cy] = edge(speaker.angle);
      const reach = Math.max(ry * 1.5, 160);
      const color = this.color(speaker.key, this.faces.get(speaker.key)?.light, "--speaking");
      const light = context.createRadialGradient(cx, cy, 0, cx, cy, reach);
      light.addColorStop(0, `hsl(${color} / ${Math.min(0.42, 0.12 + speaker.level * 0.4).toFixed(3)})`);
      light.addColorStop(1, `hsl(${color} / 0)`);
      context.fillStyle = light;
      context.fillRect(cx - reach, cy - reach, reach * 2, reach * 2);
    }
    context.restore();
  }

  private paintTraces(context: CanvasRenderingContext2D) {
    const { layout } = this;
    const drift = (this.traceClock / TRACE_STEP_S) * TRACE_PITCH;
    for (const [key, voice] of this.voices) {
      const body = this.bodies.get(key);
      const row = layout?.places.get(key)?.row;
      if (!body || !row?.traceWidth || !voice.trace.some((value) => value > 0.02)) continue;
      this.painted = true;
      const points = Math.min(TRACE_POINTS, Math.floor(row.traceWidth / TRACE_PITCH));
      const left = row.traceX + body.x.position - body.place.x;
      const middle = body.y.position;
      context.fillStyle = `hsl(${this.color(key, this.faces.get(key)?.light, "--speaking")})`;
      for (let index = 0; index < points; index += 1) {
        const value = voice.trace[index];
        if (value < 0.02) continue;
        // Each bar keeps its own height as it travels, so the trace moves without flickering.
        const shape = 0.62 + 0.38 * Math.sin((index - this.traceTick) * 1.7);
        const height = Math.max(3, value * Math.min(44, row.height * 0.66) * shape);
        context.globalAlpha = Math.min(1, value * 3) * Math.pow(1 - index / points, 1.2) * (index === 0 ? drift / TRACE_PITCH : 1);
        context.beginPath();
        context.roundRect(left + index * TRACE_PITCH + drift, middle - height / 2, 3, height, 1.5);
        context.fill();
      }
    }
  }

}
