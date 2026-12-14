/**
 * The feedback API's base URL, which the feedback form posts to at `<url>/submit`.
 * Read on the server; pass it to client components as a prop.
 *
 * @returns FEEDBACK_API_ENDPOINT, or undefined if it isn't set or is empty
 */
export function getFeedbackApiEndpoint(): string | undefined {
  return process.env.FEEDBACK_API_ENDPOINT || undefined;
}
