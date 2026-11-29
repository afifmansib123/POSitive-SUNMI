import { ERRORS, type ErrorKey } from '@positive/error-codes';

// Throw this anywhere in the backend. The filter turns it into the HTTP answer.
export class AppError extends Error {
  constructor(
    public readonly key: ErrorKey,
    public readonly details?: unknown,
  ) {
    super(ERRORS[key].en);
  }
}
