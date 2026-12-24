/** First names for the small faces, or the whole name where two people share one. */
export function shortNames(people: readonly { key: string; name: string }[]): Map<string, string> {
  const first = (name: string) => name.trim().split(/\s+/)[0] || name;
  const uses = new Map<string, number>();
  for (const person of people) uses.set(first(person.name), (uses.get(first(person.name)) ?? 0) + 1);
  return new Map(people.map((person) => [person.key, uses.get(first(person.name))! > 1 ? person.name : first(person.name)]));
}
