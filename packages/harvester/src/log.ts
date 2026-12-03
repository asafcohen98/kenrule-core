/**
 * Structured logger for connectors. Fields are restricted to ids, counts and
 * status codes so document text and tokens cannot end up in logs.
 */
export type LogValue = string | number | boolean;
export type Logger = (event: string, fields?: Record<string, LogValue>) => void;

export const silentLogger: Logger = () => undefined;

export const stderrLogger: Logger = (event, fields = {}) => {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
};
