import sqlite3
from pathlib import Path

from src.python.history_loader import import_history_csv
from src.python.schema import initialize_database


def test_import_history_csv_normalizes_rows_into_observations(tmp_path: Path) -> None:
    db_path = tmp_path / "bicing.sqlite"
    initialize_database(db_path)

    imported = import_history_csv(
        csv_path=Path("tests/fixtures/history_sample.csv"),
        sqlite_path=db_path,
        chunksize=3,
    )

    assert imported == 8
    with sqlite3.connect(db_path) as conn:
        row = conn.execute(
            """
            select station_id, bikes_available, ebikes_available, docks_available,
                   is_renting, is_returning, bike_availability_ratio, denominator_policy
            from observations
            where station_id = '1'
            order by observed_at_epoch
            limit 1
            """
        ).fetchone()

    assert row == ("1", 2, 1, 40, 1, 1, 2 / 42, "effective_capacity_fallback")
