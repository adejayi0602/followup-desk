// Structured JSON logs. CloudWatch Logs stores them; metric() lines use the CloudWatch Embedded Metric Format (EMF),
// so CloudWatch turns them into real metrics automatically — no agent or SDK call needed.
let silent = false;
export const setSilent = (value) => {
    silent = value;
};
function write(level, msg, fields = {}) {
    if (silent)
        return;
    const line = JSON.stringify({ level, msg, time: new Date().toISOString(), ...fields });
    (level === 'error' ? console.error : console.log)(line);
}
export const log = {
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
};
export const METRIC_NAMESPACE = 'FollowUpDesk';
/** Records a CloudWatch metric (Count by default) through an EMF log line. */
export function metric(name, value = 1, unit = 'Count') {
    if (silent)
        return;
    console.log(JSON.stringify({
        _aws: {
            Timestamp: Date.now(),
            CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Service']], Metrics: [{ Name: name, Unit: unit }] }],
        },
        Service: 'followup-desk',
        [name]: value,
    }));
}
