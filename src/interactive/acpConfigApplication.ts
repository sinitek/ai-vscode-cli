/** Confirm an ACP config write from the provider's returned snapshot.
 * Validation, unchanged-value paths and follow-up settings stay with the runner.
 */
export async function applyAcpConfigOption(options: {
  requestedValue: string;
  request: () => Promise<unknown>;
  applyResponse: (response: unknown) => void;
  readConfirmedValue: () => string | null;
  formatRequestError: (error: unknown) => Error;
  createUnconfirmedError: (confirmed: string | null) => Error;
}): Promise<void> {
  let response: unknown;
  try {
    response = await options.request();
  } catch (error) {
    throw options.formatRequestError(error);
  }
  // Projection and confirmation failures are not request failures. Keep the
  // server snapshot even if confirmation or a subsequent setting fails.
  options.applyResponse(response);
  const confirmed = options.readConfirmedValue();
  if (confirmed !== options.requestedValue) {
    throw options.createUnconfirmedError(confirmed);
  }
}
