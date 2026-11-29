/** Each person once, in their first position: someone with two credits (a show's creator who also
 *  directed, a writer of both the story and the screenplay) is listed by name once. */
export function onePerPerson<T extends { personId: number }>(people: T[]): T[] {
  const seen = new Set<number>();
  return people.filter((p) => (seen.has(p.personId) ? false : (seen.add(p.personId), true)));
}
