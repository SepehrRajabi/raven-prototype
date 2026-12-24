/** Arabic-script letters join, so two initials of a Persian name would read as a word. */
const ARABIC_SCRIPT = /\p{Script=Arabic}/u;

/** What to take initials from: the whole name, or one letter of a Persian or Arabic one. */
export function initialsFrom(name: string) {
  const trimmed = name.trim();
  return ARABIC_SCRIPT.test(trimmed) ? [...trimmed][0] : trimmed;
}

/** First names for the small faces, or the whole name where two people share one. */
export function shortNames(people: readonly { key: string; name: string }[]): Map<string, string> {
  const first = (name: string) => name.trim().split(/\s+/)[0] || name;
  const uses = new Map<string, number>();
  for (const person of people) uses.set(first(person.name), (uses.get(first(person.name)) ?? 0) + 1);
  return new Map(people.map((person) => [person.key, uses.get(first(person.name))! > 1 ? person.name : first(person.name)]));
}
