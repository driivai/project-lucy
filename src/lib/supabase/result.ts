import "server-only";

// Supabase resolves database failures as values. Never include provider messages or
// request data in errors that can propagate to logs, audit records or an HTTP handler.
export class DatabaseUnavailable extends Error {
  constructor(operation: string) {
    super(`Database operation failed: ${operation}`);
    this.name = "DatabaseUnavailable";
  }
}

export function requireSuccess(result: { error: unknown }, operation: string): void {
  if (result.error) throw new DatabaseUnavailable(operation);
}

export function requireData<T>(result: { data: T | null; error: unknown }, operation: string): T {
  requireSuccess(result, operation);
  if (result.data == null) throw new DatabaseUnavailable(operation);
  return result.data;
}
