/** A problem the user can act on. Shown as plain text, without a stack trace. */
export class UserError extends Error {
  override name = 'UserError';
}

/** A service did not answer. Says nothing about whether money is there. */
export class ServiceError extends UserError {
  override name = 'ServiceError';
}
