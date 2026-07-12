from __future__ import annotations

import argparse
import datetime as dt
import math
import sqlite3
from pathlib import Path
from zoneinfo import ZoneInfo

from .schema import initialize_database


METRICS = ("bike_availability_ratio", "dock_availability_ratio")
BARCELONA_TZ = ZoneInfo("Europe/Madrid")
GLOBAL_BASELINE_STATION_ID = "__global__"


def _local_datetime(epoch: int) -> dt.datetime:
    return dt.datetime.fromtimestamp(int(epoch), tz=dt.UTC).astimezone(BARCELONA_TZ)


def _day_type(epoch: int) -> str:
    weekday = _local_datetime(epoch).weekday()
    return "weekend" if weekday >= 5 else "weekday"


def _hour(epoch: int) -> int:
    return _local_datetime(epoch).hour


def _quantile(values: list[float], q: float) -> float:
    sorted_values = sorted(values)
    if len(sorted_values) == 1:
        return sorted_values[0]
    pos = (len(sorted_values) - 1) * q
    base = math.floor(pos)
    rest = pos - base
    if base + 1 >= len(sorted_values):
        return sorted_values[base]
    return sorted_values[base] + rest * (sorted_values[base + 1] - sorted_values[base])


def _percentile_cutoffs(values: list[float]) -> tuple[float, float]:
    critical = _quantile(values, 0.05)
    warning = _quantile(values, 0.15)
    return warning, critical


def _kmeans1d(values: list[float], k: int = 3, iterations: int = 50) -> list[float]:
    centers = [_quantile(values, 0.1), _quantile(values, 0.5), _quantile(values, 0.9)]
    for _ in range(iterations):
        groups = [[] for _ in range(k)]
        for value in values:
            index = min(range(k), key=lambda idx: (abs(value - centers[idx]), idx))
            groups[index].append(value)
        centers = [
            (sum(group) / len(group)) if group else centers[idx]
            for idx, group in enumerate(groups)
        ]
    return sorted(centers)


def _kmeans_cutoffs(values: list[float]) -> tuple[float, float]:
    centers = _kmeans1d(values)
    critical = (centers[0] + centers[1]) / 2
    warning = (centers[1] + centers[2]) / 2
    return warning, critical


def _method_and_cutoffs(values: list[float], min_kmeans_samples: int) -> tuple[str, float, float]:
    clean = [float(value) for value in values if math.isfinite(float(value)) and 0 <= float(value) <= 1]
    unique = {f"{value:.6f}" for value in clean}
    if len(clean) >= min_kmeans_samples and len(unique) >= 3:
        warning, critical = _kmeans_cutoffs(clean)
        return "kmeans", warning, critical

    warning, critical = _percentile_cutoffs(clean)
    return "percentile", warning, critical


def _denominator_policy(policies: list[str]) -> str:
    unique = {policy for policy in policies if policy}
    if len(unique) == 1:
        return next(iter(unique))
    if len(unique) > 1:
        return "mixed"
    return "station_capacity"


def recompute_baselines(sqlite_path: str | Path, min_kmeans_samples: int = 72) -> int:
    initialize_database(sqlite_path)
    with sqlite3.connect(sqlite_path) as conn:
        rows = conn.execute(
            """
            select station_id, observed_at_epoch, bike_availability_ratio,
                   dock_availability_ratio, denominator_policy
            from observations
            where is_installed = 1
            """
        ).fetchall()

        grouped: dict[tuple[str, str, int, str], list[float]] = {}
        grouped_policies: dict[tuple[str, str, int, str], list[str]] = {}
        for station_id, epoch, bike_ratio, dock_ratio, denominator_policy in rows:
            day_type = _day_type(epoch)
            hour = _hour(epoch)
            metric_values = {
                "bike_availability_ratio": float(bike_ratio),
                "dock_availability_ratio": float(dock_ratio),
            }
            for metric, value in metric_values.items():
                station_key = (station_id, day_type, hour, metric)
                global_key = (GLOBAL_BASELINE_STATION_ID, day_type, hour, metric)
                grouped.setdefault(station_key, []).append(value)
                grouped.setdefault(global_key, []).append(value)
                grouped_policies.setdefault(station_key, []).append(str(denominator_policy))
                grouped_policies.setdefault(global_key, []).append(str(denominator_policy))

        conn.execute("delete from baselines")
        baseline_rows = []
        for (station_id, day_type, hour, metric), values in grouped.items():
            if not values:
                continue
            method, warning, critical = _method_and_cutoffs(values, min_kmeans_samples)
            baseline_rows.append(
                (
                    station_id,
                    day_type,
                    hour,
                    metric,
                    max(0.0, min(1.0, warning)),
                    max(0.0, min(1.0, critical)),
                    method,
                    len(values),
                    _denominator_policy(grouped_policies.get((station_id, day_type, hour, metric), [])),
                )
            )

        conn.executemany(
            """
            insert into baselines (
                station_id, day_type, hour, metric, warning_cutoff,
                critical_cutoff, method, sample_count, denominator_policy
            )
            values (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            baseline_rows,
        )
        conn.commit()
        return len(baseline_rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Recompute Bicing hourly station baselines.")
    parser.add_argument("--sqlite", default="data/bicing.sqlite")
    parser.add_argument("--min-kmeans-samples", type=int, default=72)
    args = parser.parse_args()
    written = recompute_baselines(args.sqlite, min_kmeans_samples=args.min_kmeans_samples)
    print(f"Computed {written} baseline rows in {args.sqlite}")


if __name__ == "__main__":
    main()
