/**
 * Where everyone goes. Pure: people, a box and a view in, places out. The engine only moves
 * faces to these places, so a view is nothing more than one function here.
 *
 * Every place is a whole number of pixels, so edges that should line up do.
 */
export type CallView = "drops" | "table" | "close" | "voices";
/** What the stage is drawing: the chosen view, or the row of faces under a shared picture. */
export type StageMode = CallView | "rail";

export interface StagePerson {
  key: string;
  isLocal: boolean;
  /** A second line under the name ("Back in a bit", "Weak connection"). */
  caption: boolean;
}

export interface Place {
  /** The picture's centre. */
  x: number;
  y: number;
  r: number;
  /** Corner radius as a share of `r`: 1 is a circle. */
  round: number;
  label: "below" | "above" | "row" | "none";
  nameWidth: number;
  /** Too small for a second line: states are shown as icons, names as first names. */
  compact: boolean;
  /** Voices only: the whole row, and where its name and voice trace start. */
  row?: { left: number; top: number; width: number; height: number; nameX: number; traceX: number; traceWidth: number };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageLayout {
  mode: StageMode;
  width: number;
  height: number;
  places: ReadonlyMap<string, Place>;
  table?: { x: number; y: number; rx: number; ry: number };
  /** Close-up: where the speaker's name is written. */
  title?: Rect & { fontSize: number };
  /** The space a shared picture may fill. */
  screen?: Rect;
  /** Voices: the size of the names. */
  fontSize?: number;
}

const NAME_GAP = 6;
const NAME_LINE = 18;
const CAPTION_LINE = 16;
/** Room for the light around a face at the edge of the stage. */
const EDGE = 12;
/** How much larger a speaker is in Drops. One step, held for as long as they talk. */
export const SPEAKING_STEP = 1.1;
const DROPS_GAP = 16;
/** While someone is larger the others may come this close, which is why the resting gap is wider. */
const DROPS_TIGHT_GAP = 8;
const MAX_FACE_IN_ROW = 30;
const MIN_FACE_IN_ROW = 12;

export function tailOf(person: Pick<StagePerson, "caption">) {
  return NAME_GAP + NAME_LINE + (person.caption ? CAPTION_LINE : 0);
}

export function layoutStage(input: {
  people: readonly StagePerson[];
  width: number;
  height: number;
  view: CallView;
  /** A shared screen or a camera opened large: it takes the stage, whichever view was chosen. */
  hasScreen?: boolean;
  /** Close-up: who is large, and who holds which small place (`closeUpSlots`). */
  focus?: string | null;
  slots?: readonly string[];
  /** Drops: where people were, so a change moves everyone as little as possible. */
  previous?: ReadonlyMap<string, Place>;
}): StageLayout {
  const width = Math.max(1, Math.floor(input.width));
  const height = Math.max(1, Math.floor(input.height));
  const { people } = input;
  if (input.hasScreen) return layoutRail(people, width, height);
  switch (input.view) {
    case "table":
      return layoutTable(people, width, height);
    case "close":
      return layoutCloseUp(people, width, height, input.focus ?? null, input.slots);
    case "voices":
      return layoutVoices(people, width, height);
    default:
      return layoutDrops(people, width, height, input.previous);
  }
}

// ---------- Drops ----------

type Body = { key: string; x: number; y: number; r: number; tail: number };

function layoutDrops(people: readonly StagePerson[], width: number, height: number, previous?: ReadonlyMap<string, Place>): StageLayout {
  const count = people.length;
  let radius = Math.min(104, Math.sqrt((width * height) / Math.max(count, 3)) * 0.335, (height - 2 * EDGE - 40) / 2, (width - 2 * EDGE) / 2);
  radius = Math.max(8, radius);
  let bodies: Body[] = [];
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const r = Math.max(8, Math.round(radius));
    bodies = placeDrops(people, r, width, height, previous);
    if (r <= 8 || !collides(bodies, r, width, height)) break;
    radius *= 0.95;
  }
  return { mode: "drops", width, height, places: new Map(widestNames(bodies.map((body) => [body.key, drop(body, shortestName(body.r))] as const))) };
}

function drop(body: Body, nameWidth: number): Place {
  return { x: Math.round(body.x), y: Math.round(body.y), r: body.r, round: 1, label: "below", nameWidth, compact: false };
}

/** What every name in Drops is sure to get. Most get the full width of their picture. */
function shortestName(r: number) {
  return Math.round(r * 1.1);
}

/** Let each name be as wide as its neighbours allow, up to its picture. */
function widestNames(entries: (readonly [string, Place])[]): (readonly [string, Place])[] {
  return roomForNames(entries, (place) => place.r * 2, (place) => shortestName(place.r));
}

function roomForNames(entries: (readonly [string, Place])[], widest: (place: Place) => number, narrowest: (place: Place) => number): (readonly [string, Place])[] {
  const places = entries.map(([, place]) => ({ ...place, nameWidth: narrowest(place) }));
  for (const place of places) {
    const least = place.nameWidth;
    for (place.nameWidth = Math.max(least, widest(place)); place.nameWidth > least; place.nameWidth -= 4) {
      if (!places.some((other) => other !== place && nameMeets(place, other, 4))) break;
    }
    place.nameWidth = Math.max(least, place.nameWidth);
  }
  return entries.map(([key], index) => [key, places[index]] as const);
}

function placeDrops(people: readonly StagePerson[], r: number, width: number, height: number, previous?: ReadonlyMap<string, Place>): Body[] {
  const count = people.length;
  const step = 2 * r + DROPS_GAP;
  // Two or three people stand in a straight line: anything else would look like a mistake.
  if (count <= 3 && count * step - DROPS_GAP <= width - 2 * EDGE) {
    const centreY = Math.round((height - NAME_GAP - NAME_LINE) / 2);
    const left = Math.round((width - (count * step - DROPS_GAP)) / 2) + r;
    const ordered = previous ? [...people].sort((a, b) => (previous.get(a.key)?.x ?? Infinity) - (previous.get(b.key)?.x ?? Infinity)) : people;
    const slot = new Map(ordered.map((person, index) => [person.key, index]));
    return people.map((person) => ({ key: person.key, x: left + slot.get(person.key)! * step, y: centreY, r, tail: tailOf(person) }));
  }
  const bodies = people.map((person, index): Body => {
    const before = previous?.get(person.key);
    // A sunflower spiral spreads newcomers evenly and never puts two on one spot.
    const angle = index * 2.4;
    const reach = Math.sqrt(index + 0.6) * r;
    return {
      key: person.key,
      x: before?.x ?? width / 2 + Math.cos(angle) * reach * 1.6,
      y: before?.y ?? height / 2 + Math.sin(angle) * reach,
      r,
      tail: tailOf(person),
    };
  });
  const middle = (height - NAME_GAP - NAME_LINE) / 2;
  for (let round = 0; round < 220; round += 1) {
    // The pull fades out, so the last rounds only separate and the result is exact.
    const pull = round < 180 ? 1 : 0;
    for (const body of bodies) {
      body.x += (width / 2 - body.x) * 0.012 * pull;
      body.y += (middle - body.y) * 0.033 * pull;
    }
    separate(bodies, width, height, DROPS_GAP, 3);
  }
  // The group sits in the middle as one shape, names included.
  const left = Math.min(...bodies.map((body) => body.x - body.r));
  const right = Math.max(...bodies.map((body) => body.x + body.r));
  const top = Math.min(...bodies.map((body) => body.y - body.r));
  const bottom = Math.max(...bodies.map((body) => body.y + body.r + body.tail));
  for (const body of bodies) {
    body.x += (width - left - right) / 2;
    body.y += (height - top - bottom) / 2;
  }
  return bodies;
}

/** Push overlapping bodies apart. A name counts as part of the body above another one. */
function separate(bodies: Body[], width: number, height: number, gap: number, passes: number, held?: ReadonlySet<string>) {
  for (let pass = 0; pass < passes; pass += 1) {
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i];
        const b = bodies[j];
        const dx = b.x - a.x || 0.1;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 0.1;
        const tail = dy >= 0 ? a.tail : b.tail;
        const short = a.r + b.r + gap + (tail * Math.abs(dy)) / distance - distance;
        if (short <= 0) continue;
        const shareA = held?.has(a.key) === held?.has(b.key) ? 0.5 : held?.has(a.key) ? 0.15 : 0.85;
        a.x -= (dx / distance) * short * shareA;
        a.y -= (dy / distance) * short * shareA;
        b.x += (dx / distance) * short * (1 - shareA);
        b.y += (dy / distance) * short * (1 - shareA);
      }
    }
    for (const body of bodies) {
      body.x = Math.max(EDGE + body.r, Math.min(width - EDGE - body.r, body.x));
      body.y = Math.max(EDGE + body.r, Math.min(height - body.tail - body.r - 2, body.y));
    }
  }
}

function collides(bodies: readonly Body[], r: number, width: number, height: number) {
  return bodies.some((a, index) =>
    a.x - a.r < 0 || a.x + a.r > width || a.y - a.r < 0 || a.y + a.r + a.tail > height + 1
    || bodies.slice(index + 1).some((b) => {
      const [upper, lower] = a.y <= b.y ? [a, b] : [b, a];
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + DROPS_TIGHT_GAP) return true;
      return nameTouches(upper, shortestName(r), lower) || nameTouches(lower, shortestName(r), upper);
    }))
    || placesCollide(bodies.map((body) => drop(body, shortestName(r))));
}

/** Whether the name under `a` runs into the picture of `b`. */
function nameTouches(a: Body, nameWidth: number, b: Body) {
  const nearestX = Math.max(a.x - nameWidth / 2, Math.min(b.x, a.x + nameWidth / 2));
  const nearestY = Math.max(a.y + a.r + NAME_GAP, Math.min(b.y, a.y + a.r + a.tail));
  return Math.hypot(b.x - nearestX, b.y - nearestY) < b.r;
}

/**
 * Drops while people talk: speakers are one step larger and the others make room. It starts
 * from the resting places every time, so when they stop everyone returns to exactly where
 * they were.
 */
export function withSpeakers(layout: StageLayout, people: readonly StagePerson[], speaking: ReadonlySet<string>): StageLayout {
  if (layout.mode !== "drops" || !people.some((person) => speaking.has(person.key))) return layout;
  const bodies = people.flatMap((person): Body[] => {
    const place = layout.places.get(person.key);
    return place ? [{ key: person.key, x: place.x, y: place.y, r: Math.round(place.r * (speaking.has(person.key) ? SPEAKING_STEP : 1)), tail: tailOf(person) }] : [];
  });
  separate(bodies, layout.width, layout.height, DROPS_TIGHT_GAP, 60, speaking);
  const places = bodies.map((body) => [body.key, drop(body, layout.places.get(body.key)!.nameWidth)] as const);
  // Closer together, a name may have to give a little of its width, never gain any.
  return { ...layout, places: new Map(roomForNames(places, (place) => place.nameWidth, (place) => Math.round(place.r * 0.7))) };
}

// ---------- Table ----------

function layoutTable(people: readonly StagePerson[], width: number, height: number): StageLayout {
  const count = people.length;
  const tail = NAME_GAP + NAME_LINE + CAPTION_LINE;
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const seated = [...people].sort((a, b) => Number(b.isLocal) - Number(a.isLocal));
  let radius = Math.min(width < 560 ? 38 : 64, height * 0.115, (((width + height) * 1.6) / Math.max(1, count)) * 0.27);
  for (;;) {
    const r = Math.max(8, Math.round(radius));
    const a = Math.max(1, Math.min(width / 2 - r - EDGE, height * 1.02));
    const b = Math.max(1, height / 2 - r - tail);
    const seats = seatsAround(count, a, b);
    const places = new Map<string, Place>();
    seated.forEach((person, index) => {
      const seat = seats[index];
      places.set(person.key, {
        x: cx + seat.x,
        y: cy + seat.y,
        r,
        round: 1,
        // Names point away from the table on the far side, so none is written over it.
        label: seat.y < -b * 0.35 ? "above" : "below",
        nameWidth: r * 2 + 24,
        compact: false,
      });
    });
    if (r <= 8 || !placesCollide([...places.values()])) {
      const rx = Math.round(a - r - 20);
      const ry = Math.round(b - r - 20);
      return { mode: "table", width, height, places, table: rx > 40 && ry > 16 ? { x: cx, y: cy, rx, ry } : undefined };
    }
    radius *= 0.94;
  }
}

/** Seats the same distance apart along an ellipse, the first nearest you, left and right mirrored exactly. */
export function seatsAround(count: number, a: number, b: number): { x: number; y: number }[] {
  const samples = 1440;
  const length = [0];
  const at = (index: number) => Math.PI / 2 + (index / samples) * 2 * Math.PI;
  for (let index = 1; index <= samples; index += 1) {
    length.push(length[index - 1] + Math.hypot(a * (Math.cos(at(index)) - Math.cos(at(index - 1))), b * (Math.sin(at(index)) - Math.sin(at(index - 1)))));
  }
  const total = length[samples];
  const seats: { x: number; y: number }[] = [];
  for (let seat = 0; seat < count; seat += 1) {
    if (seat > count / 2) {
      seats.push({ x: -seats[count - seat].x, y: seats[count - seat].y });
      continue;
    }
    const want = (seat / count) * total;
    let index = length.findIndex((value) => value >= want - 1e-9);
    if (index < 0) index = samples;
    const before = length[Math.max(0, index - 1)];
    const part = index === 0 || length[index] === before ? 0 : (want - before) / (length[index] - before);
    const angle = index === 0 ? at(0) : at(index - 1 + part);
    const exact = seat === 0 || seat === count / 2;
    seats.push({ x: exact ? 0 : Math.round(a * Math.cos(angle)), y: Math.round(b * Math.sin(angle)) });
  }
  return seats;
}

/** Whether any picture or name of one place touches another's. */
export function placesCollide(places: readonly Place[]): boolean {
  return places.some((a, i) => places.some((b, j) => i !== j && (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + 2 || nameMeets(a, b))));
}

/** Whether the name of `a` runs into the picture of `b`, with this much air around it, or into its name. */
function nameMeets(a: Place, b: Place, air = 0): boolean {
  const name = nameRect(a);
  if (!name) return false;
  const dx = b.x - Math.max(name.x, Math.min(b.x, name.x + name.width));
  const dy = b.y - Math.max(name.y, Math.min(b.y, name.y + name.height));
  if (Math.hypot(dx, dy) < b.r + air) return true;
  const other = nameRect(b);
  return other !== null && name.x < other.x + other.width && other.x < name.x + name.width && name.y < other.y + other.height && other.y < name.y + name.height;
}

/** The most a name can cover: its widest, on one line. */
export function nameRect(place: Place): Rect | null {
  const base = { width: place.nameWidth, height: NAME_LINE, x: place.x - place.nameWidth / 2 };
  if (place.label === "below") return { ...base, y: place.y + place.r + NAME_GAP };
  if (place.label === "above") return { ...base, y: place.y - place.r - NAME_GAP - NAME_LINE };
  return null;
}

// ---------- Close-up ----------

/** The large picture's corner, as a share of its half width. */
const LARGE_ROUND = 0.36;
const TITLE_HEIGHT = 82;

function layoutCloseUp(people: readonly StagePerson[], width: number, height: number, focus: string | null, slots?: readonly string[]): StageLayout {
  const places = new Map<string, Place>();
  const focused = people.find((person) => person.key === focus) ?? people[0];
  if (!focused) return { mode: "close", width, height, places };
  const others = people.filter((person) => person !== focused).map((person) => person.key);
  const rest = slots && slots.length === others.length && others.every((key) => slots.includes(key)) ? slots : others;
  const slim = width < 680;
  const usable = Math.min(width - 48, 1080);
  const large = Math.max(24, Math.round(slim ? Math.min(height * 0.2, width * 0.3) : Math.min(height * 0.37, width * 0.225, 256)));
  const titleGap = 64;
  const across = Math.max(120, slim ? width - 32 : usable - large * 2 - titleGap);
  const topOfRest = slim ? EDGE + large * 2 + 20 : 0;
  const room = height - topOfRest - 8;

  // Smaller faces only when the usual size would not fit.
  let r = 30;
  let pitchX = 0;
  let pitchY = 0;
  let columns = 1;
  let rows = 0;
  for (; r >= 10; r -= 1) {
    pitchX = r * 2 + 22;
    pitchY = r * 2 + NAME_GAP + NAME_LINE + 10;
    columns = Math.max(1, Math.min(rest.length || 1, Math.floor((across + 22) / pitchX)));
    rows = Math.ceil(rest.length / columns);
    if (TITLE_HEIGHT + 8 + rows * pitchY - 10 <= room) break;
  }
  r = Math.max(10, r);

  const columnWidth = Math.min(across, Math.max(columns * pitchX - 22, 320));
  const blockHeight = TITLE_HEIGHT + (rows ? 8 + rows * pitchY - 10 : 0);
  const left = slim ? Math.round(width / 2) - large : Math.round((width - (large * 2 + titleGap + columnWidth)) / 2);
  const textX = slim ? Math.round((width - columnWidth) / 2) : left + large * 2 + titleGap;
  const textY = slim ? topOfRest : Math.max(0, Math.round((height - blockHeight) / 2));
  places.set(focused.key, { x: left + large, y: slim ? EDGE + large : Math.round(height / 2), r: large, round: LARGE_ROUND, label: "none", nameWidth: 0, compact: false });
  rest.forEach((key, index) => {
    places.set(key, {
      x: textX + r + (index % columns) * pitchX,
      y: textY + TITLE_HEIGHT + 8 + r + Math.floor(index / columns) * pitchY,
      r,
      round: 1,
      label: "below",
      nameWidth: pitchX - 6,
      compact: true,
    });
  });
  return { mode: "close", width, height, places, title: { x: textX, y: textY, width: columnWidth, height: TITLE_HEIGHT, fontSize: Math.round(Math.max(28, Math.min(48, width * 0.042))) } };
}

/**
 * Who holds which small place in Close-up. When the large picture changes, the two people
 * trade places and nobody else moves.
 */
export function closeUpSlots(previous: readonly string[], people: readonly string[], from: string | null, to: string | null): string[] {
  const rest = people.filter((key) => key !== to);
  const traded = previous.map((key) => (key === to && from !== null ? from : key)).filter((key) => rest.includes(key));
  const kept = [...new Set(traded)];
  return [...kept, ...rest.filter((key) => !kept.includes(key))];
}

// ---------- Voices ----------

const GRIP = 26;
const TRACE_GAP = 16;

function layoutVoices(people: readonly StagePerson[], fullWidth: number, height: number): StageLayout {
  const count = people.length;
  const width = fullWidth - GRIP - 8;
  const columns = count > 6 && width > 740 ? 2 : 1;
  const perColumn = Math.max(1, Math.ceil(count / columns));
  const gutter = 56;
  const columnWidth = Math.floor(Math.min(columns > 1 ? 560 : 760, (width - gutter * (columns - 1)) / columns));
  const left = GRIP + Math.round((width - columnWidth * columns - gutter * (columns - 1)) / 2);
  const rowHeight = Math.max(20, Math.min(92, Math.floor((height - 8) / perColumn)));
  const r = Math.max(8, Math.min(30, Math.floor(rowHeight * 0.4)));
  const fontSize = Math.max(13, Math.min(30, Math.round(rowHeight * 0.34), Math.round(columnWidth * 0.062)));
  const top = Math.round((height - rowHeight * perColumn) / 2);
  const places = new Map<string, Place>();
  people.forEach((person, index) => {
    const column = Math.floor(index / perColumn);
    const x = left + column * (columnWidth + gutter);
    const y = top + (index % perColumn) * rowHeight;
    const nameX = x + r * 2 + 18;
    // The trace has its own column, past the longest name, so the two can never meet.
    const traceX = Math.max(x + Math.round(columnWidth * 0.64), nameX + 120);
    const traceWidth = x + columnWidth - traceX;
    const hasTrace = traceWidth >= 70;
    places.set(person.key, {
      x: x + r,
      y: y + Math.floor(rowHeight / 2),
      r,
      round: 1,
      label: "row",
      nameWidth: (hasTrace ? traceX - TRACE_GAP : x + columnWidth) - nameX,
      compact: rowHeight < 48,
      row: { left: x - GRIP, top: y, width: columnWidth + GRIP + 8, height: rowHeight, nameX, traceX, traceWidth: hasTrace ? traceWidth : 0 },
    });
  });
  return { mode: "voices", width: fullWidth, height, places, fontSize };
}

// ---------- A shared picture ----------

function layoutRail(people: readonly StagePerson[], width: number, height: number): StageLayout {
  const count = Math.max(1, people.length);
  // One row for as long as the faces stay large enough to recognise.
  const perRow = Math.max(1, Math.min(count, Math.floor((width - 8) / (MIN_FACE_IN_ROW * 2 + 6))));
  const rows = Math.ceil(count / perRow);
  const slot = Math.min(92, Math.floor((width - 8) / perRow));
  const r = Math.max(MIN_FACE_IN_ROW, Math.min(MAX_FACE_IN_ROW, Math.floor((slot - Math.min(16, slot * 0.2)) / 2), Math.floor(height * 0.08)));
  const named = slot >= 52;
  const pitchY = r * 2 + (named ? NAME_GAP + NAME_LINE : 0) + 8;
  const top = height - rows * pitchY + 4;
  const places = new Map<string, Place>();
  people.forEach((person, index) => {
    const row = Math.floor(index / perRow);
    const inRow = Math.min(perRow, count - row * perRow);
    const left = Math.round((width - inRow * slot) / 2);
    places.set(person.key, {
      x: left + (index % perRow) * slot + Math.round(slot / 2),
      y: top + row * pitchY + r,
      r,
      round: 1,
      label: named ? "below" : "none",
      nameWidth: slot - 6,
      compact: true,
    });
  });
  return { mode: "rail", width, height, places, screen: { x: 0, y: 0, width, height: Math.max(1, top - 18) } };
}

/** The largest picture of this shape that fits, centred. */
export function fitPicture(area: Rect, aspect: number): Rect {
  const shape = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const width = Math.floor(Math.min(area.width, area.height * shape));
  const height = Math.floor(width / shape);
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
}
