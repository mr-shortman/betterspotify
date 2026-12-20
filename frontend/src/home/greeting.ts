/** Time-of-day greeting (SPEC §6.2 "Home"): 5–11 morning, 12–17 afternoon, otherwise evening. */
export type GreetingKey = "morning" | "afternoon" | "evening";

export function greetingKey(hour: number): GreetingKey {
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  return "evening";
}