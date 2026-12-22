/**
 * Standalone error class for client API calls (kept in its own module so the
 * client wrapper and its tests can share it without circular imports).
 */

import type { ApiErrorDiagnostic } from "./types";

export class ApiClientErrorClass extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly diagnostic?: ApiErrorDiagnostic,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}