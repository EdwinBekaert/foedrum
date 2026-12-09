// A Taster's finding as the engine stores it, for tests that build the events a blocked round leaves.

/** `finding` without its confidence, which only the measurement reads (ADR 0817). */
export const stored = <T extends { confidence: number }>({
  confidence: _confidence,
  ...finding
}: T): Omit<T, 'confidence'> => finding;
