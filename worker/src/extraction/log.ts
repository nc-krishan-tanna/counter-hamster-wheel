/**
 * U9 security design SC9: the handler's only way to log. The argument type allows ids, codes,
 * states and counts, never free text, so source content cannot reach a log line (NFR6.5).
 */
export type ExtractionLogEvent =
  | {
      event: 'extraction.run';
      jobId: string;
      organisationId: string;
      runId: string | null;
      sourceDocumentId: string;
      from: string;
      to: string;
      reason?: string;
      batchesDone?: number;
      statementsFound?: number;
    }
  | {
      event: 'extraction.model-call';
      jobId: string;
      organisationId: string;
      runId: string;
      call: 'extract' | 'search-terms' | 'compare' | 'same';
      result: string;
    };

/** One JSON line on standard output (the worker's log stream). */
export function logExtraction(e: ExtractionLogEvent) {
  console.log(JSON.stringify({ level: 'info', ...e }));
}
