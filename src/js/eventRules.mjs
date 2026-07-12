export const RULE_VERSION = "2026-06-bicing-shortage-v1";
export const BARCELONA_TIME_ZONE = "Europe/Madrid";

const DEFAULT_BASELINES = {
  bike_availability_ratio: {
    warningCutoff: 0.15,
    criticalCutoff: 0.05,
    method: "static-default",
    sampleCount: 0,
    denominatorPolicy: "station_capacity"
  },
  dock_availability_ratio: {
    warningCutoff: 0.15,
    criticalCutoff: 0.05,
    method: "static-default",
    sampleCount: 0,
    denominatorPolicy: "station_capacity"
  }
};

const BARCELONA_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: BARCELONA_TIME_ZONE,
  weekday: "short",
  hour: "2-digit",
  hourCycle: "h23"
});

function localPartsFor(date) {
  const parts = Object.fromEntries(
    BARCELONA_TIME_FORMATTER.formatToParts(date).map((part) => [part.type, part.value])
  );
  return {
    dayType: parts.weekday === "Sat" || parts.weekday === "Sun" ? "weekend" : "weekday",
    hour: Number(parts.hour)
  };
}

function dayTypeFor(date) {
  return localPartsFor(date).dayType;
}

function hourFor(date) {
  return localPartsFor(date).hour;
}

function baselineNumber(baseline, camelName, snakeName) {
  return Number(baseline[camelName] ?? baseline[snakeName]);
}

function baselineSampleCount(baseline) {
  return Number(baseline.sampleCount ?? baseline.sample_count ?? 0);
}

function normalizeBaseline(selected, { metric, targetDayType, targetHour, fallbackLevel }) {
  return {
    metric,
    warningCutoff: baselineNumber(selected, "warningCutoff", "warning_cutoff"),
    criticalCutoff: baselineNumber(selected, "criticalCutoff", "critical_cutoff"),
    method: selected.method,
    sampleCount: baselineSampleCount(selected),
    dayType: selected.dayType ?? selected.day_type ?? targetDayType,
    hour: Number(selected.hour ?? targetHour),
    denominatorPolicy:
      selected.denominatorPolicy ??
      selected.denominator_policy ??
      selected.denominator ??
      "station_capacity",
    fallbackLevel
  };
}

function stationIdOf(baseline) {
  return baseline.stationId ?? baseline.station_id;
}

function dayTypeOf(baseline) {
  return baseline.dayType ?? baseline.day_type;
}

function aggregateBaselines(rows, { metric, targetDayType, targetHour, fallbackLevel, method }) {
  const sampleTotal = rows.reduce((total, baseline) => total + baselineSampleCount(baseline), 0);
  const weightFor = (baseline) => {
    const sampleCount = baselineSampleCount(baseline);
    return sampleCount > 0 ? sampleCount : 1;
  };
  const weightTotal =
    sampleTotal > 0 ? sampleTotal : rows.reduce((total, baseline) => total + weightFor(baseline), 0);
  const weightedAverage = (camelName, snakeName) =>
    rows.reduce(
      (total, baseline) => total + baselineNumber(baseline, camelName, snakeName) * weightFor(baseline),
      0
    ) / weightTotal;
  const policies = [
    ...new Set(
      rows.map(
        (baseline) =>
          baseline.denominatorPolicy ?? baseline.denominator_policy ?? baseline.denominator
      )
    )
  ].filter(Boolean);

  return {
    metric,
    warningCutoff: weightedAverage("warningCutoff", "warning_cutoff"),
    criticalCutoff: weightedAverage("criticalCutoff", "critical_cutoff"),
    method,
    sampleCount: sampleTotal,
    dayType: targetDayType,
    hour: targetHour,
    denominatorPolicy: policies.length === 1 ? policies[0] : policies.length > 1 ? "mixed" : "station_capacity",
    fallbackLevel
  };
}

function baselineFor({ stationId, baselines, metric, observedAt }) {
  const date = new Date(observedAt);
  const targetDayType = dayTypeFor(date);
  const targetHour = hourFor(date);
  const normalizedStationId = String(stationId ?? "");
  const stationRows = baselines.filter(
    (baseline) =>
      baseline.metric === metric &&
      (!normalizedStationId || String(stationIdOf(baseline)) === normalizedStationId)
  );
  const globalRows = baselines.filter(
    (baseline) => baseline.metric === metric && String(stationIdOf(baseline)) === "__global__"
  );

  const exact = stationRows.find(
    (baseline) =>
      dayTypeOf(baseline) === targetDayType &&
      Number(baseline.hour) === targetHour
  );
  if (exact) {
    return normalizeBaseline(exact, {
      metric,
      targetDayType,
      targetHour,
      fallbackLevel: "exact"
    });
  }

  const sameStationDayType = stationRows.filter(
    (baseline) => dayTypeOf(baseline) === targetDayType
  );
  if (sameStationDayType.length) {
    return aggregateBaselines(sameStationDayType, {
      metric,
      targetDayType,
      targetHour,
      fallbackLevel: "station_daytype_all_hours",
      method: "fallback-station-daytype-all-hours"
    });
  }

  if (stationRows.length) {
    return aggregateBaselines(stationRows, {
      metric,
      targetDayType,
      targetHour,
      fallbackLevel: "station_all_history",
      method: "fallback-station-all-history"
    });
  }

  const exactGlobal = globalRows.find(
    (baseline) =>
      dayTypeOf(baseline) === targetDayType &&
      Number(baseline.hour) === targetHour
  );
  if (exactGlobal) {
    return normalizeBaseline(exactGlobal, {
      metric,
      targetDayType,
      targetHour,
      fallbackLevel: "global_daytype_hour"
    });
  }

  return normalizeBaseline(DEFAULT_BASELINES[metric], {
    metric,
    targetDayType,
    targetHour,
    fallbackLevel: "static_default"
  });
}

function shortageSeverity(value, baseline) {
  if (value <= baseline.criticalCutoff) return "critical";
  if (value <= baseline.warningCutoff) return "warning";
  return null;
}

function eventId({ stationId, type, observedAt }) {
  const compactTime = String(observedAt).replace(/[^0-9TZ]/g, "");
  return `${stationId}:${type}:${compactTime}`;
}

function createEvent({ station, observation, type, severity, baseline, value }) {
  return {
    id: eventId({ stationId: station.id, type, observedAt: observation.observedAt }),
    type,
    severity,
    observedAt: observation.observedAt,
    ruleVersion: RULE_VERSION,
    station: {
      id: station.id,
      name: station.name,
      lat: station.lat,
      lon: station.lon,
      capacity: station.capacity
    },
    values: {
      bikesAvailable: observation.bikesAvailable,
      docksAvailable: observation.docksAvailable,
      bikeAvailabilityRatio: observation.bikeAvailabilityRatio,
      dockAvailabilityRatio: observation.dockAvailabilityRatio,
      denominatorPolicy: observation.denominatorPolicy ?? "station_capacity",
      isRenting: observation.isRenting,
      isReturning: observation.isReturning,
      isInstalled: observation.isInstalled,
      value
    },
    baseline
  };
}

export function classifyStationEvents({ station, observation, baselines = [], now = null }) {
  const observedAt = observation.observedAt ?? now ?? new Date().toISOString();
  const normalizedObservation = { ...observation, observedAt };
  const events = [];

  if (
    normalizedObservation.isInstalled === false ||
    normalizedObservation.isRenting === false ||
    normalizedObservation.isReturning === false
  ) {
    events.push(
      createEvent({
        station,
        observation: normalizedObservation,
        type: "STATION_OFFLINE",
        severity: "critical",
        baseline: {
          metric: "operational_status",
          method: "gbfs-operational-flags",
          sampleCount: 1,
          warningCutoff: 1,
          criticalCutoff: 1
        },
        value: 0
      })
    );
    return events;
  }

  const bikeBaseline = baselineFor({
    stationId: station.id,
    baselines,
    metric: "bike_availability_ratio",
    observedAt
  });
  const bikeSeverity = shortageSeverity(
    normalizedObservation.bikeAvailabilityRatio,
    bikeBaseline
  );
  if (bikeSeverity) {
    events.push(
      createEvent({
        station,
        observation: normalizedObservation,
        type: "PICKUP_SHORTAGE",
        severity: bikeSeverity,
        baseline: bikeBaseline,
        value: normalizedObservation.bikeAvailabilityRatio
      })
    );
  }

  const dockBaseline = baselineFor({
    stationId: station.id,
    baselines,
    metric: "dock_availability_ratio",
    observedAt
  });
  const dockSeverity = shortageSeverity(
    normalizedObservation.dockAvailabilityRatio,
    dockBaseline
  );
  if (dockSeverity) {
    events.push(
      createEvent({
        station,
        observation: normalizedObservation,
        type: "RETURN_SHORTAGE",
        severity: dockSeverity,
        baseline: dockBaseline,
        value: normalizedObservation.dockAvailabilityRatio
      })
    );
  }

  return events;
}
