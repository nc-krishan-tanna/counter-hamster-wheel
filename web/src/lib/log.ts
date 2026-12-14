/**
 * The page's only logger (NFR6.2): a problem code and the request id, never a body, a field
 * value or anything a person typed. ESLint's `no-console` allows `console` in this file only.
 */
export function logProblem(code: string, requestId: string | null) {
  console.warn(`api problem ${code}${requestId ? ` request ${requestId}` : ''}`);
}
