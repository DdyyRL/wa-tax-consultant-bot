export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface LogContext {
  groupId?: string;
  memberId?: string;
  senderName?: string;
  filename?: string;
  files?: string[];
  status?: string;
  durationMs?: number;
  [key: string]: unknown;
}

function serializeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function emitLog(level: LogLevel, event: string, context: LogContext = {}): void {
  const payload: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    event,
  };

  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) {
      payload[key] = value instanceof Error ? serializeError(value) : value;
    }
  }

  const line = JSON.stringify(payload);
  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (event: string, context?: LogContext): void => emitLog('INFO', event, context),
  warn: (event: string, context?: LogContext): void => emitLog('WARN', event, context),
  error: (event: string, context?: LogContext): void => emitLog('ERROR', event, context),
};
