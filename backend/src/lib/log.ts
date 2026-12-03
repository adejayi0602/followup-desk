// Structured JSON logs. CloudWatch Logs stores them; metric() lines use the CloudWatch Embedded Metric Format (EMF),
// so CloudWatch turns them into real metrics automatically — no agent or SDK call needed.

type Fields = Record<string, unknown>;

let silent = false;
export const setSilent = (value: boolean) => {
  silent = value;
};

function write(level: string, msg: string, fields: Fields = {}) {
  if (silent) return;
  const line = JSON.stringify({ level, msg, time: new Date().toISOString(), ...fields });
  (level === 'error' ? console.error : console.log)(line);
}

export const log = {
  info: (msg: string, fields?: Fields) => write('info', msg, fields),
  warn: (msg: string, fields?: Fields) => write('warn', msg, fields),
  error: (msg: string, fields?: Fields) => write('error', msg, fields),
};

export const METRIC_NAMESPACE = 'FollowUpDesk';

/** Records a CloudWatch metric (Count by default) through an EMF log line. */
export function metric(name: string, value = 1, unit: 'Count' | 'Milliseconds' = 'Count') {
  if (silent) return;
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Service']], Metrics: [{ Name: name, Unit: unit }] }],
      },
      Service: 'followup-desk',
      [name]: value,
    }),
  );
}
