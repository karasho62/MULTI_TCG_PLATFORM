export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && isFinite(value);
}

export function isSafeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    isFinite(value) &&
    Math.floor(value) === value &&
    Math.abs(value) <= 9007199254740991
  );
}

export function logStructured(
  logger: nkruntime.Logger | undefined,
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>,
): void {
  const fn = logger?.[level];
  if (typeof fn !== "function") return;
  try {
    fn.call(logger, "%s %s", event, JSON.stringify(fields));
  } catch {
    fn.call(logger, "%s", event);
  }
}
