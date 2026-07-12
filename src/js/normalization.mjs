const EBIKE_TYPE_HINTS = new Set(["BOOST", "EFIT", "E-FIT", "EBIKE", "E_BIKE", "ELECTRIC"]);

export function extractLocalizedText(value, preferredLanguage = "en") {
  if (typeof value === "string") return value;
  if (!Array.isArray(value) || value.length === 0) return "";

  const preferred = value.find((entry) => entry?.language === preferredLanguage && entry?.text);
  if (preferred) return preferred.text;

  const firstText = value.find((entry) => entry?.text);
  return firstText?.text ?? "";
}

export function normalizeStation(rawStation) {
  return {
    id: String(rawStation.station_id),
    name: extractLocalizedText(rawStation.name),
    address: rawStation.address ?? "",
    lat: Number(rawStation.lat),
    lon: Number(rawStation.lon),
    capacity: Number(rawStation.capacity ?? 0),
    isChargingStation: Boolean(rawStation.is_charging_station)
  };
}

function countVehicleTypes(vehicleTypes = []) {
  let ebikesAvailable = 0;
  let mechanicalAvailable = 0;

  for (const vehicleType of vehicleTypes) {
    const count = Number(vehicleType.count ?? 0);
    const typeId = String(vehicleType.vehicle_type_id ?? "").toUpperCase();
    if (EBIKE_TYPE_HINTS.has(typeId)) {
      ebikesAvailable += count;
    } else {
      mechanicalAvailable += count;
    }
  }

  return { ebikesAvailable, mechanicalAvailable };
}

export function normalizeObservation(rawStatus, station, fetchedAt) {
  const bikesAvailable = Number(
    rawStatus.num_vehicles_available ?? rawStatus.num_bikes_available ?? 0
  );
  const docksAvailable = Number(rawStatus.num_docks_available ?? 0);
  const capacity = Number(station?.capacity ?? bikesAvailable + docksAvailable);
  const disabledVehicles = Number(
    rawStatus.num_vehicles_disabled ?? rawStatus.num_bikes_disabled ?? 0
  );
  const disabledDocks = Number(rawStatus.num_docks_disabled ?? 0);
  const { ebikesAvailable, mechanicalAvailable } = countVehicleTypes(
    rawStatus.vehicle_types_available
  );

  return {
    stationId: String(rawStatus.station_id),
    observedAt: rawStatus.last_reported ?? fetchedAt,
    fetchedAt,
    bikesAvailable,
    ebikesAvailable,
    mechanicalAvailable,
    docksAvailable,
    disabledVehicles,
    disabledDocks,
    capacity,
    denominatorPolicy: "station_capacity",
    bikeAvailabilityRatio: capacity > 0 ? bikesAvailable / capacity : 0,
    dockAvailabilityRatio: capacity > 0 ? docksAvailable / capacity : 0,
    isInstalled: Boolean(rawStatus.is_installed),
    isRenting: Boolean(rawStatus.is_renting),
    isReturning: Boolean(rawStatus.is_returning)
  };
}

export function normalizeLiveSnapshot({ stationInformation, stationStatus, fetchedAt }) {
  const stations = stationInformation.data.stations.map(normalizeStation);
  const stationById = new Map(stations.map((station) => [station.id, station]));
  const observations = stationStatus.data.stations.map((status) =>
    normalizeObservation(status, stationById.get(String(status.station_id)), fetchedAt)
  );

  return { stations, observations };
}
