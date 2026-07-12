const SEVERITY_RANK = {
  info: 0,
  warning: 1,
  critical: 2
};

const EVENT_DIRECTION = {
  PICKUP_SHORTAGE: "pickup",
  RETURN_SHORTAGE: "return",
  STATION_OFFLINE: "both"
};

export const VALID_DIRECTIONS = new Set(["pickup", "return", "both"]);
export const VALID_SEVERITIES = new Set(["info", "warning", "critical"]);
const STATION_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;

function field(input, camelName, snakeName) {
  return input?.[camelName] ?? input?.[snakeName];
}

export function buildMqttTopic({ stationId, eventType }) {
  return `bicing/alerts/${stationId}/${eventType}`;
}

export function validateSubscriptionInput(input = {}) {
  const stationId = String(field(input, "stationId", "station_id") ?? "").trim();
  if (!stationId) {
    return { ok: false, statusCode: 400, error: "stationId is required" };
  }
  if (!STATION_ID_PATTERN.test(stationId)) {
    return { ok: false, statusCode: 400, error: "stationId contains invalid characters" };
  }

  const direction = String(input.direction ?? "pickup").trim();
  if (!VALID_DIRECTIONS.has(direction)) {
    return { ok: false, statusCode: 400, error: "direction must be pickup, return, or both" };
  }

  const minSeverity = String(field(input, "minSeverity", "min_severity") ?? "warning").trim();
  if (!VALID_SEVERITIES.has(minSeverity)) {
    return { ok: false, statusCode: 400, error: "minSeverity must be info, warning, or critical" };
  }

  const cooldownRaw = field(input, "cooldownSeconds", "cooldown_seconds") ?? 900;
  const cooldownSeconds = Number(cooldownRaw);
  if (!Number.isFinite(cooldownSeconds) || cooldownSeconds < 60 || cooldownSeconds > 86400) {
    return {
      ok: false,
      statusCode: 400,
      error: "cooldownSeconds must be between 60 and 86400"
    };
  }

  const thresholdProfile = String(field(input, "thresholdProfile", "threshold_profile") ?? "baseline")
    .trim()
    .slice(0, 40) || "baseline";
  const userLabel = String(field(input, "userLabel", "user_label") ?? "demo-user")
    .trim()
    .slice(0, 80) || "demo-user";

  return {
    ok: true,
    value: {
      userLabel,
      stationId,
      direction,
      minSeverity,
      thresholdProfile,
      cooldownSeconds: Math.trunc(cooldownSeconds)
    }
  };
}

export function severityMeetsMinimum(eventSeverity, minimumSeverity) {
  return (SEVERITY_RANK[eventSeverity] ?? -1) >= (SEVERITY_RANK[minimumSeverity] ?? 0);
}

export function matchSubscriptions({ event, subscriptions }) {
  const eventStationId = String(event.station.id);
  const eventDirection = EVENT_DIRECTION[event.type];

  return subscriptions.filter((subscription) => {
    const sameStation = String(subscription.stationId) === eventStationId;
    const directionMatches =
      eventDirection === "both" ||
      subscription.direction === "both" ||
      subscription.direction === eventDirection;
    const severityMatches = severityMeetsMinimum(event.severity, subscription.minSeverity);
    return sameStation && directionMatches && severityMatches;
  });
}

export function shouldNotify({ subscription, event, lastNotification }) {
  if (!lastNotification) return true;

  const sameStream =
    Number(lastNotification.subscriptionId) === Number(subscription.id) &&
    String(lastNotification.stationId) === String(event.station.id) &&
    lastNotification.eventType === event.type;
  if (!sameStream) return true;

  const sentAt = new Date(lastNotification.sentAt).getTime();
  const observedAt = new Date(event.observedAt).getTime();
  const cooldownMs = Number(subscription.cooldownSeconds ?? 0) * 1000;
  return observedAt - sentAt >= cooldownMs;
}
