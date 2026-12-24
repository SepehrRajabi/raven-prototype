import { createFrameLoop, motionIsInstant, springAtRest, springStep, type SpringState } from "@/lib/motion/spring";

/**
 * Movement in a conversation.
 *
 * The messages are one sheet. Whatever changes (a message sent or received, a reaction, an
 * edit, a taller message box), the page is laid out once, at its final place, and the sheet
 * is put back where the eye last saw it and let go on one spring. Nothing is placed twice,
 * so nothing can jump one way and come back the other.
 *
 * Every row has a place (where layout puts it) and an offset from it that runs to zero. The
 * sheet carries the offset most rows share; a row that has to move differently, such as
 * one below a message that grew, carries the difference. All of it is on springs of the same
 * stiffness, and such springs add up: a row whose two offsets cancel stays exactly still.
 *
 * This runs outside React. `settle` must run after layout has changed and before the frame
 * is painted, which is when resize and mutation observers call it.
 */

/** Stiffness in radians per second. With critical damping a change settles in about 340 ms. */
const OMEGA = 17;
/** The list draws 600 px beyond the view. The sheet never starts further away than this. */
const FARTHEST = 560;
/** This close to the end, a new message still brings the view along. */
const NEAR_END = 48;
/** More new rows than this at once (after a reconnect) are placed, not moved. */
const MANY_ROWS = 5;
/** A row brought into view is kept in its place this long, while the rows around it are measured. */
const HOLD_MS = 900;

interface Body {
  element: HTMLElement;
  /** Where layout puts it, from the top of the pane. */
  place: number;
  height: number;
  /** Its offset beyond the sheet's own. */
  extra: SpringState;
  /** The offset now written on the element, which measuring has to take away again. */
  put: number;
}

interface Hold {
  key: string;
  /** Where its top should be, or null for the middle of the view. */
  top: number | null;
  until: number;
}

export interface SheetPlace {
  key: string;
  /** From the top of the pane; null for the middle of the view. */
  top: number | null;
}

const still = (): SpringState => ({ position: 0, velocity: 0 });
const moving = (spring: SpringState) => spring.position !== 0 || spring.velocity !== 0;
const add = (a: SpringState, b: SpringState): SpringState => ({ position: a.position + b.position, velocity: a.velocity + b.velocity });
const less = (a: SpringState, b: SpringState): SpringState => ({ position: a.position - b.position, velocity: a.velocity - b.velocity });
const shifted = (a: SpringState, by: number): SpringState => ({ position: a.position + by, velocity: a.velocity });
/**
 * An interrupted movement keeps its speed, but not more than it can lose before it arrives:
 * past that it would run over its place and come back.
 */
const arriving = (spring: SpringState): SpringState => {
  const most = -OMEGA * spring.position;
  const over = spring.position > 0 ? spring.velocity < most : spring.position < 0 && spring.velocity > most;
  return over ? { position: spring.position, velocity: most } : spring;
};
/** Differences below this come from rounding and are not worth a frame. */
const settled = (spring: SpringState): SpringState => (Math.abs(spring.position) < 0.05 && Math.abs(spring.velocity) < 1 ? still() : spring);

function step(spring: SpringState, dt: number): SpringState {
  if (!moving(spring)) return spring;
  const next = springStep(spring, 0, dt, OMEGA);
  return springAtRest(next, 0) ? still() : next;
}

export class SheetMotion {
  private pane: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  private foot: HTMLElement | null = null;
  private list: HTMLElement | null = null;

  private rows = new Map<string, Body>();
  /** The face beside a run. It belongs to the run, so it stays put while the run goes on. */
  private faces = new Map<string, Body>();
  private order: string[] = [];
  private sheet = still();
  private sheetPut = 0;
  /** The line under the last message, for who is typing and who has seen it. */
  private line: { place: number; offset: SpringState; put: number } | null = null;
  /** The top edge of the message box, and the text in it. */
  private box: { element: HTMLElement; offset: SpringState } | null = null;
  private field: { element: HTMLElement; place: number; offset: SpringState; put: number } | null = null;

  private footHeight = 0;
  private paneHeight = 0;
  private paneWidth = 0;
  private scrollTop = 0;
  private scrollHeight = 0;
  private lastKey: string | null = null;

  /** The list has shown itself once. Until then things are placed, not moved. */
  private ready = false;
  private active = true;
  private following = false;
  private newest = true;
  private hold: Hold | null = null;
  private nearEnd = true;
  private paused = false;

  private resize: ResizeObserver | null = null;
  private mutation: MutationObserver | null = null;
  private opening = 0;
  private readonly loop = createFrameLoop((dt) => this.frame(dt));
  private readonly listeners = new Set<() => void>();
  private readonly restListeners = new Set<() => void>();

  // ---- what it moves ------------------------------------------------------------------

  setPane = (pane: HTMLElement | null) => {
    this.watch(this.pane, pane);
    this.pane = pane;
  };

  setFoot = (foot: HTMLElement | null) => {
    this.watch(this.foot, foot);
    this.foot = foot;
    this.box = null;
    this.field = null;
    if (foot) this.settle();
  };

  /** A new scroller is a new list: it is placed from the start. */
  setScroller(scroller: HTMLElement | null) {
    if (scroller === this.scroller) return;
    cancelAnimationFrame(this.opening);
    this.loop.stop();
    this.mutation?.disconnect();
    this.watch(this.scroller, null);
    this.watch(this.list, null);
    this.scroller?.removeEventListener("scroll", this.onScroll);
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) this.scroller?.removeEventListener(event, this.onHand);
    this.scroller = scroller;
    this.list = null;
    this.forget();
    this.sheet = still();
    this.sheetPut = 0;
    this.line = null;
    this.lastKey = null;
    this.ready = false;
    if (!scroller) return;
    this.list = scroller.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
    scroller.addEventListener("scroll", this.onScroll, { passive: true });
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) scroller.addEventListener(event, this.onHand, { passive: true });
    this.watch(null, scroller);
    this.watch(null, this.list);
    if (this.list) {
      this.mutation ??= new MutationObserver(() => this.settle());
      this.mutation.observe(this.list, { childList: true, attributes: true, attributeFilter: ["style"] });
    }
    this.settle();
    this.open(3);
  }

  private open(frames: number) {
    this.opening = requestAnimationFrame(() => {
      this.settle();
      if (this.placing) {
        this.show();
        this.open(frames);
      }
      else if (frames > 0) this.open(frames - 1);
      else {
        this.ready = true;
        for (const listener of this.restListeners) listener();
      }
    });
  }

  /**
   * The list is out of sight while it finds the row it opens on. It must not be scrolled
   * until then: it would take that for its own scrolling and never come into view.
   */
  get placing() {
    return this.list?.style.visibility === "hidden";
  }

  /**
   * The list stays out of sight for another 150 ms after its rows stand where they will
   * stay, in case something changes. They are shown as soon as they do.
   */
  private show() {
    const { list, scroller, pane } = this;
    if (!list || !scroller || !pane || list.dataset.shown !== undefined) return;
    const top = scroller.scrollTop;
    const settled = top === this.scrollTop;
    this.scrollTop = top;
    const rows = list.querySelectorAll<HTMLElement>("[data-row]");
    if (!settled || rows.length === 0) return;
    const paneTop = pane.getBoundingClientRect().top;
    if (top > 0 && rows[0].getBoundingClientRect().top > paneTop) return;
    if (this.hold) {
      const row = [...rows].find((each) => each.dataset.row === this.hold!.key);
      if (!row) return;
      const box = row.getBoundingClientRect();
      const off = Math.abs(box.top - paneTop - this.wantedTop(this.hold, box.height));
      if (off > 1 && Math.abs(this.end() - top) > 1.5) return;
    } else if (Math.abs(this.end() - top) > 1.5) return;
    list.dataset.shown = "";
  }

  /** How far down a held row belongs: where it was asked for, or in the middle of what the box leaves free. */
  private wantedTop(hold: SheetPlace, height: number) {
    return hold.top ?? Math.max(16, (this.visibleBottom - height) / 2);
  }

  private watch(old: HTMLElement | null, next: HTMLElement | null) {
    if (typeof ResizeObserver === "undefined") return;
    this.resize ??= new ResizeObserver(() => this.settle());
    if (old) this.resize.unobserve(old);
    if (next) this.resize.observe(next);
  }

  dispose() {
    this.setScroller(null);
    this.resize?.disconnect();
    this.resize = null;
    this.mutation = null;
  }

  // ---- what the list asks of it -------------------------------------------------------

  /** Another conversation has the screen. Coming back, everything is where it was left. */
  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    this.rest();
    if (!active) return;
    this.ready = false;
    this.settle();
    cancelAnimationFrame(this.opening);
    this.open(1);
  }

  /** The loaded messages reach the newest one, so the end of the list is the end of the chat. */
  setNewest(newest: boolean) {
    this.newest = newest;
    if (!newest) this.following = false;
  }

  /**
   * The oldest rows have been let go of. The list scrolls back by their height but draws
   * nothing until it hears of that scrolling, a frame later. It is told at once, and what
   * happens in between is not taken for movement.
   */
  rowsDropped() {
    this.paused = true;
    queueMicrotask(() => {
      this.scroller?.dispatchEvent(new Event("scroll"));
      this.paused = false;
      this.settle();
    });
  }

  /** Keeps to the end from here on. */
  follow() {
    this.hold = null;
    this.following = this.newest;
  }

  /**
   * Goes to the end. From nearby the sheet moves there; from further away it is placed there
   * and the last of the way is travelled, so nothing blank rushes past.
   */
  toEnd() {
    if (!this.scroller) return;
    const far = this.end() - this.scroller.scrollTop;
    this.follow();
    if (far > FARTHEST) this.depart(1);
    this.settle();
  }

  /**
   * Brings a row to the middle of the view, or to `top`, and keeps it there while the rows
   * around it take their real heights. `scroll` asks the list to draw that part.
   */
  goTo(key: string, earlier: boolean, scroll: () => void, top: number | null = null) {
    this.following = false;
    this.hold = { key, top, until: performance.now() + HOLD_MS };
    const row = this.rows.get(key);
    if (!row?.element.isConnected) {
      this.depart(earlier ? -1 : 1);
      scroll();
    }
    this.settle();
  }

  /** Opens the list with a row at `top`, and keeps it there while the rows get their heights. */
  startAt({ key, top }: SheetPlace) {
    this.following = false;
    this.hold = { key, top, until: performance.now() + HOLD_MS };
    this.settle();
  }

  /** Where the reader is: the first row wholly in view, and how far down. Null at the end. */
  place(): SheetPlace | null {
    if (this.following) return null;
    for (const key of this.order) {
      const row = this.rows.get(key);
      if (row && row.place >= 0) return { key, top: row.place };
    }
    return null;
  }

  /** The newest message can be seen (as lib/chat/visibility counts it), whether or not the list is at its very end. */
  get seesNewest() {
    if (this.following) return true;
    const last = this.lastKey ? this.rows.get(this.lastKey) : undefined;
    return this.newest && last !== undefined && this.visibleBottom - last.place >= Math.min(24, last.height);
  }

  get atEnd() {
    return this.nearEnd && this.newest;
  }

  get visibleBottom() {
    return this.paneHeight - this.footHeight;
  }

  /** How much of the list lies under the message box. */
  get covered() {
    return this.footHeight;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Called when everything has come to its place: after a movement, and once the list has opened. */
  onRest(listener: () => void) {
    this.restListeners.add(listener);
    return () => void this.restListeners.delete(listener);
  }

  // ---- layout -------------------------------------------------------------------------

  /** The scroll position of the end, read from layout: transforms do not count. */
  private end(): number {
    const last = this.scroller?.querySelector<HTMLElement>("[data-sheet-foot]");
    if (!this.scroller || !last) return this.scroller?.scrollTop ?? 0;
    return Math.max(0, last.offsetTop + last.offsetHeight - this.scroller.clientHeight);
  }

  private scrollTo(top: number) {
    const scroller = this.scroller!;
    if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top;
    this.scrollTop = scroller.scrollTop;
  }

  private onScroll = () => {
    const scroller = this.scroller;
    if (!scroller || this.paused) return;
    const by = scroller.scrollTop - this.scrollTop;
    // Zero for the scrolling this class did itself: the places already account for it.
    if (by !== 0) {
      this.scrollTop = scroller.scrollTop;
      // The page got shorter and the browser had to scroll back. Nobody scrolled: what moved
      // is found by measuring, as after any other change of layout.
      const cut = by < 0 && scroller.scrollHeight < this.scrollHeight && scroller.scrollHeight - scroller.clientHeight - this.scrollTop < 1.5;
      if (!cut) {
        for (const row of this.rows.values()) row.place -= by;
        for (const face of this.faces.values()) face.place -= by;
        if (this.line) this.line.place -= by;
      }
      const gap = this.end() - this.scrollTop;
      if (this.ready) {
        if (gap <= 1.5 && !this.hold) this.following = this.newest;
        else if (by < 0 && !cut) this.following = false;
      }
      this.settle();
    }
    this.report();
  };

  /** A hand on the list: whatever was being held in place is let go. */
  private onHand = () => {
    this.hold = null;
  };

  private report() {
    if (this.placing) return;
    const near = !this.scroller || this.end() - this.scroller.scrollTop < NEAR_END;
    if (near === this.nearEnd) return;
    this.nearEnd = near;
    for (const listener of this.listeners) listener();
  }

  /** Leaves for another part of the conversation: what is on screen now does not come along. */
  private depart(direction: 1 | -1) {
    this.forget();
    this.line = null;
    this.sheet = this.still ? still() : { position: direction * FARTHEST, velocity: 0 };
  }

  private forget() {
    for (const body of [...this.rows.values(), ...this.faces.values()]) if (body.put) this.write(body, 0);
    this.rows.clear();
    this.faces.clear();
    this.order = [];
  }

  /** Puts everything at its place at once. */
  private rest() {
    this.loop.stop();
    this.sheet = still();
    for (const body of [...this.rows.values(), ...this.faces.values()]) body.extra = still();
    if (this.line) this.line.offset = still();
    if (this.box) this.box.offset = still();
    if (this.field) this.field.offset = still();
    this.paint();
  }

  private get still() {
    return !this.ready || !this.active || motionIsInstant();
  }

  private measure(into: Map<string, Body>, elements: Iterable<HTMLElement>, name: "row" | "face", paneTop: number, carried: (element: HTMLElement) => number): Map<string, Body> {
    const next = new Map<string, Body>();
    for (const element of elements) {
      const key = element.dataset[name]!;
      const old = into.get(key);
      const put = old && old.element === element ? old.put : 0;
      const box = element.getBoundingClientRect();
      next.set(key, { element, place: box.top - paneTop - put - carried(element), height: box.height, extra: still(), put });
    }
    return next;
  }

  /** The layout has changed: put everything back where it was last seen, and let it go. */
  settle = () => {
    if (this.paused) return;
    const { pane, scroller, list } = this;
    if (!pane || !scroller || !list || !scroller.isConnected) {
      this.measureFoot(true);
      return;
    }
    if (this.placing) {
      this.paneHeight = pane.clientHeight;
      if (this.hold) this.hold.until = performance.now() + HOLD_MS;
      this.measureFoot(true);
      return;
    }
    if (list.dataset.shown !== undefined) delete list.dataset.shown;
    const paneBox = pane.getBoundingClientRect();
    if (paneBox.height === 0) return;
    let instant = this.still;
    // A resized window is not something to animate.
    if (paneBox.height !== this.paneHeight || paneBox.width !== this.paneWidth) instant = true;
    this.paneHeight = paneBox.height;
    this.paneWidth = paneBox.width;
    this.measureFoot(instant);

    const elements = list.querySelectorAll<HTMLElement>("[data-row]");
    const lastKey = elements[elements.length - 1]?.dataset.row ?? null;
    const arrived = this.arrivals(elements);
    if (arrived.length > MANY_ROWS) instant = true;
    if (arrived.length > 0 && this.newest && !this.hold && this.nearEnd) this.following = true;
    this.lastKey = lastKey;

    if (this.hold && performance.now() > this.hold.until) this.hold = null;
    if (this.following && !this.hold) this.scrollTo(this.end());

    const { rows: before, faces: facesBefore } = this;
    const sheetPut = this.sheetPut;
    const rows = this.measure(before, elements, "row", paneBox.top, () => sheetPut);
    const correct = (by: number) => {
      if (Math.abs(by) < 0.5) return;
      const from = scroller.scrollTop;
      this.scrollTo(from + by);
      const moved = scroller.scrollTop - from;
      if (moved) for (const row of rows.values()) row.place -= moved;
    };

    // Whoever is reading further up keeps their place: the row they are at stays put.
    const reference = this.reference(before, rows, !this.following);
    if (this.hold) {
      const row = rows.get(this.hold.key);
      if (row) correct(row.place - this.wantedTop(this.hold, row.height));
      // Held against the end, it is at the end.
      this.following = this.newest && this.end() - scroller.scrollTop <= 1.5;
    } else if (!this.following && reference) {
      correct(rows.get(reference)!.place - before.get(reference)!.place);
    }
    this.scrollTop = scroller.scrollTop;
    this.scrollHeight = scroller.scrollHeight;

    // How far each row is from where it was seen, and how fast it was going.
    const seen = (key: string) => {
      const old = before.get(key)!;
      return arriving(shifted(add(this.sheet, old.extra), old.place - rows.get(key)!.place));
    };
    let sheet = this.sheet;
    if (instant) sheet = still();
    else if (reference) {
      sheet = settled(seen(reference));
      if (Math.abs(sheet.position) > FARTHEST) sheet = { ...sheet, position: Math.sign(sheet.position) * FARTHEST };
      let neighbour = still();
      for (const [key, row] of rows) {
        // A row that was not there comes in with the one before it.
        if (before.has(key) && this.onScreen(before.get(key)!)) neighbour = settled(less(seen(key), sheet));
        row.extra = neighbour;
      }
    }

    const offsetOf = (row: Body | undefined) => (row ? add(sheet, row.extra) : sheet);
    const rowOf = (element: HTMLElement) => element.closest<HTMLElement>("[data-row]")?.dataset.row ?? "";
    const faces = this.measure(facesBefore, list.querySelectorAll<HTMLElement>("[data-face]"), "face", paneBox.top, (face) => sheetPut + (rows.get(rowOf(face))?.put ?? 0));
    for (const [key, face] of faces) {
      const old = facesBefore.get(key);
      if (instant || !old || !reference) continue;
      const parent = offsetOf(rows.get(rowOf(face.element)));
      face.extra = settled(less(arriving(shifted(this.faceOffset(old, before), old.place - face.place)), parent));
    }

    const line = scroller.querySelector<HTMLElement>("[data-sheet-line]");
    if (line) {
      const put = this.line?.put ?? 0;
      const place = line.getBoundingClientRect().top - paneBox.top - put;
      const offset = instant || !this.line ? still() : settled(arriving(shifted(this.line.offset, this.line.place - place)));
      this.line = { place, put, offset: this.line ? offset : instant ? still() : sheet };
    }

    for (const [key, old] of before) if (old.put && rows.get(key)?.element !== old.element) this.write(old, 0);
    for (const [key, old] of facesBefore) if (old.put && faces.get(key)?.element !== old.element) this.write(old, 0);
    this.rows = rows;
    this.faces = faces;
    this.order = [...rows.keys()];
    this.sheet = sheet;
    this.paint();
    if (!instant) this.welcome(arrived, facesBefore);
    if (this.busy) this.loop.wake();
    this.report();
  };

  private onScreen(row: Body) {
    const top = row.place + this.sheet.position + row.extra.position;
    return top + row.height > 0 && top < this.paneHeight;
  }

  /** The row the rest are measured against: the first one in view before and still there. */
  private reference(before: Map<string, Body>, after: Map<string, Body>, whole: boolean): string | null {
    let first: string | null = null;
    for (const key of this.order) {
      const row = before.get(key);
      if (!row || !after.has(key) || !this.onScreen(row)) continue;
      if (!whole || row.place >= 0) return key;
      first ??= key;
    }
    return first;
  }

  private faceOffset(face: Body, rows: Map<string, Body>): SpringState {
    const key = face.element.closest<HTMLElement>("[data-row]")?.dataset.row;
    // Taken off the page already: the row it was in is found by where it stood.
    const row = (key ? rows.get(key) : undefined) ?? [...rows.values()].find((each) => face.place >= each.place - 0.5 && face.place < each.place + each.height + 0.5);
    return add(add(this.sheet, row?.extra ?? still()), face.extra);
  }

  /** Rows that came after the one that was last until now. */
  private arrivals(elements: NodeListOf<HTMLElement>): HTMLElement[] {
    if (!this.lastKey || !this.ready) return [];
    const arrived: HTMLElement[] = [];
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      if (elements[index].dataset.row === this.lastKey) return arrived;
      arrived.push(elements[index]);
    }
    return [];
  }

  /** A new message comes to light as it rises. The sheet does the moving. */
  private welcome(arrived: HTMLElement[], faces: Map<string, Body>) {
    for (const row of arrived) {
      const parts = [...row.querySelectorAll<HTMLElement>("[data-bubble], [data-face]")].filter((part) => !part.dataset.face || !faces.has(part.dataset.face));
      for (const part of parts) part.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 170, easing: "ease-out" });
    }
  }

  private measureFoot(instant: boolean) {
    const { foot, pane, scroller } = this;
    if (!pane) return;
    const height = foot?.offsetHeight ?? 0;
    const grown = height - this.footHeight;
    if (grown !== 0) {
      this.footHeight = height;
      pane.style.setProperty("--foot", `${height}px`);
    }
    if (!foot) return;
    // The messages' column and the box share their edges: the scrollbar's room is left out of both.
    const viewport = scroller?.querySelector<HTMLElement>("[data-viewport-type]");
    if (viewport) {
      const outer = pane.getBoundingClientRect();
      const inner = viewport.getBoundingClientRect();
      const left = `${inner.left - outer.left}px`;
      const right = `${outer.right - inner.right}px`;
      if (foot.style.left !== left) foot.style.left = left;
      if (foot.style.right !== right) foot.style.right = right;
    }
    const element = foot.querySelector<HTMLElement>("[data-composer]");
    const same = element !== null && this.box?.element === element;
    const offset = instant || !same ? still() : settled(arriving(shifted(this.box!.offset, grown)));
    this.box = element ? { element, offset } : null;

    const field = element?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
    if (!field) {
      this.field = null;
      return;
    }
    const known = this.field?.element === field ? this.field : null;
    const put = known?.put ?? 0;
    const place = field.getBoundingClientRect().top - foot.getBoundingClientRect().bottom - put;
    // The words ride along with a new line above or below them. An emptied box has none.
    const rides = !instant && known && field.value !== "";
    this.field = { element: field, place, put, offset: rides ? settled(arriving(shifted(known.offset, known.place - place))) : still() };
  }

  // ---- movement -----------------------------------------------------------------------

  private get busy(): boolean {
    if (moving(this.sheet) || (this.line && moving(this.line.offset)) || (this.box && moving(this.box.offset)) || (this.field && moving(this.field.offset))) return true;
    for (const body of this.rows.values()) if (moving(body.extra)) return true;
    for (const body of this.faces.values()) if (moving(body.extra)) return true;
    return false;
  }

  private frame(dt: number): boolean {
    this.sheet = step(this.sheet, dt);
    for (const body of this.rows.values()) body.extra = step(body.extra, dt);
    for (const body of this.faces.values()) body.extra = step(body.extra, dt);
    if (this.line) this.line.offset = step(this.line.offset, dt);
    if (this.box) this.box.offset = step(this.box.offset, dt);
    if (this.field) this.field.offset = step(this.field.offset, dt);
    this.paint();
    if (this.busy) return true;
    for (const listener of this.restListeners) listener();
    return false;
  }

  private snap(value: number) {
    const ratio = window.devicePixelRatio || 1;
    return Math.round(value * ratio) / ratio;
  }

  private write(body: { put: number; element: HTMLElement }, value: number) {
    if (body.put === value) return;
    body.put = value;
    body.element.style.transform = value ? `translateY(${value}px)` : "";
  }

  private paint() {
    const { list, scroller } = this;
    const sheet = this.snap(this.sheet.position);
    if (list && sheet !== this.sheetPut) {
      this.sheetPut = sheet;
      list.style.transform = sheet ? `translateY(${sheet}px)` : "";
      const head = scroller?.querySelector<HTMLElement>("[data-sheet-head]");
      if (head) head.style.transform = list.style.transform;
    }
    // Rounded as a whole and not in parts, so a row that stands still has no rounding to show.
    let above: Body | null = null;
    for (const row of this.rows.values()) {
      this.write(row, moving(row.extra) ? this.snap(this.sheet.position + row.extra.position) - sheet : 0);
      // A message that grew does not lie over the next one: its new part comes out from under it.
      if (above) this.trim(above, above.put - row.put);
      above = row;
    }
    if (above) this.trim(above, 0);
    for (const face of this.faces.values()) {
      const row = this.rows.get(face.element.closest<HTMLElement>("[data-row]")?.dataset.row ?? "");
      const carried = add(this.sheet, row?.extra ?? still()).position;
      this.write(face, moving(face.extra) ? this.snap(carried + face.extra.position) - sheet - (row?.put ?? 0) : 0);
    }
    if (this.line) {
      const put = this.snap(this.line.offset.position);
      if (put !== this.line.put) {
        this.line.put = put;
        const line = scroller?.querySelector<HTMLElement>("[data-sheet-line]");
        if (line) line.style.transform = put ? `translateY(${put}px)` : "";
      }
    }
    this.paintBox();
    // What was just written is not a change to react to.
    this.mutation?.takeRecords();
  }

  private trimmed = new WeakMap<HTMLElement, number>();
  private trim(row: Body, over: number) {
    const cut = over > 0.01 ? over : 0;
    if ((this.trimmed.get(row.element) ?? 0) === cut) return;
    this.trimmed.set(row.element, cut);
    const bubble = row.element.querySelector<HTMLElement>("[data-bubble]");
    if (bubble) bubble.style.clipPath = cut ? `inset(0 0 ${cut}px 0 round 16px)` : "";
  }

  private boxPut = 0;
  private paintBox() {
    const { foot, box } = this;
    const top = box ? this.snap(box.offset.position) : 0;
    if (foot && top !== this.boxPut) {
      this.boxPut = top;
      const value = top ? `${top}px` : "";
      for (const plate of foot.querySelectorAll<HTMLElement>("[data-foot-plate]")) plate.style.top = value;
      for (const rider of (this.pane ?? foot).querySelectorAll<HTMLElement>("[data-foot-rider]")) rider.style.transform = top ? `translateY(${top}px)` : "";
      const inside = foot.querySelector<HTMLElement>("[data-foot-clip]");
      if (inside) inside.style.clipPath = top ? `inset(${top}px 0 0 0 round 22px)` : "";
    }
    if (this.field) this.write(this.field, this.snap(this.field.offset.position));
  }
}
