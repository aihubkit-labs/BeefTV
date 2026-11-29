// Inputs use local wall time; the end includes every millisecond in that second.
export function diagnosticTimeBound(value: string, end = false, precision: "second" | "minute" = "second"): number | undefined {
    if (!value) return undefined;
    const date = new Date(value);
    if (end && precision === "minute") date.setSeconds(59, 999);
    else date.setMilliseconds(end ? 999 : 0);
    return date.getTime();
}
