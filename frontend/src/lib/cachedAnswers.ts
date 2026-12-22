/** Whether the service worker answered from its cache because the network was too slow (SPEC §6.4). */
let seen = false;

export function noteAnswer(response: Response): void {
  if (response.headers.get("X-BS-Cached") !== null) seen = true;
}

/** True once after such an answer. */
export function takeCachedAnswer(): boolean {
  const result = seen;
  seen = false;
  return result;
}
