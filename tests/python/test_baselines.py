import sqlite3
from pathlib import Path

import pytest

from src.python.baselines import _hour, _method_and_cutoffs, recompute_baselines
from src.python.history_loader import import_history_csv
from src.python.schema import initialize_database


def test_recompute_baselines_writes_bike_and_dock_cutoffs(tmp_path: Path) -> None:
    db_path = tmp_path / "bicing.sqlite"
    initialize_database(db_path)
    import_history_csv(Path("tests/fixtures/history_sample.csv"), db_path, chunksize=4)

    written = recompute_baselines(db_path, min_kmeans_samples=12)

    assert written > 0
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            """
            select station_id, day_type, hour, metric, warning_cutoff, critical_cutoff,
                   method, sample_count, denominator_policy
            from baselines
            order by station_id, metric
            """
        ).fetchall()

    metrics = {row[3] for row in rows}
    assert {"bike_availability_ratio", "dock_availability_ratio"} <= metrics
    for row in rows:
        assert row[1] in {"weekday", "weekend"}
        assert 0 <= row[2] <= 23
        assert 0 <= row[5] <= row[4] <= 1
        assert row[6] == "percentile"
        assert row[7] >= 1
        assert row[8] == "effective_capacity_fallback"

    assert any(row[0] == "__global__" for row in rows)


def test_baseline_hour_uses_barcelona_local_time() -> None:
    epoch = 1780353000  # 2026-06-01T22:30:00Z, 2026-06-02 00:30 in Barcelona.

    assert _hour(epoch) == 0


def test_baseline_method_uses_kmeans_when_group_has_enough_samples() -> None:
    values = [0.02, 0.03, 0.04, 0.45, 0.48, 0.50, 0.86, 0.90, 0.94]

    method, warning, critical = _method_and_cutoffs(values, min_kmeans_samples=9)

    assert method == "kmeans"
    assert 0 <= critical < warning <= 1


def test_baseline_kmeans_cutoffs_are_deterministic_for_three_clusters() -> None:
    low = [0.02 + idx * (0.06 / 23) for idx in range(24)]
    mid = [0.40 + idx * (0.15 / 23) for idx in range(24)]
    high = [0.80 + idx * (0.15 / 23) for idx in range(24)]

    method, warning, critical = _method_and_cutoffs([*low, *mid, *high], min_kmeans_samples=72)

    assert method == "kmeans"
    assert warning == pytest.approx(0.675)
    assert critical == pytest.approx(0.2625)


def test_baseline_method_uses_percentiles_when_samples_are_sparse() -> None:
    values = [0.02, 0.20, 0.90]

    method, warning, critical = _method_and_cutoffs(values, min_kmeans_samples=9)

    assert method == "percentile"
    assert 0 <= critical <= warning <= 1


def test_recompute_baselines_returns_zero_for_empty_history(tmp_path: Path) -> None:
    db_path = tmp_path / "empty.sqlite"
    initialize_database(db_path)

    written = recompute_baselines(db_path)

    assert written == 0
