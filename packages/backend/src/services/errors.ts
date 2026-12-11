class NotFoundError extends Error {}

/** The request is valid but the records it touches are not in a state that allows it. */
class ConflictError extends Error {}

/** The caller is not permitted to perform the requested mutation. */
class ForbiddenError extends Error {}

export { ConflictError, ForbiddenError, NotFoundError };
