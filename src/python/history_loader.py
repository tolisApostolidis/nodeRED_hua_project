from __future__ import annotations

import argparse
import csv
import datetime as dt
import shutil
import sqlite3
import urllib.request
from pathlib import Path

import pandas as pd
import py7zr

from .schema import initialize_database


DEFAULT_SOURCE = "opendata-bcn-history"
HISTORICAL_DENOMINATOR_POLICY = "effective_capacity_fallback"


def _bool_int(value: object) -> int:
    if isinstance(value, str):
        return 1 if value.strip().lower() in {"true", "1", "yes", "y"} else 0
    return 1 if bool(value) else 0


def _iso_from_epoch(epoch: int) -> str:
    return dt.datetime.fromtimestamp(int(epoch), tz=dt.UTC).isoformat().replace("+00:00", "Z")


def _records_from_chunk(chunk: pd.DataFrame, source: str) -> list[tuple]:
    records: list[tuple] = []
    for row in chunk.itertuples(index=False):
        station_id = str(getattr(row, "station_id"))
        bikes = int(getattr(row, "num_bikes_available", 0) or 0)
        mechanical = int(getattr(row, "num_bikes_available_types_mechanical", 0) or 0)
        ebikes = int(getattr(row, "num_bikes_available_types_ebike", 0) or 0)
        docks = int(getattr(row, "num_docks_available", 0) or 0)
        observed_epoch = int(getattr(row, "last_updated"))
        denominator = bikes + docks
        bike_ratio = bikes / denominator if denominator > 0 else 0.0
        dock_ratio = docks / denominator if denominator > 0 else 0.0

        records.append(
            (
                station_id,
                observed_epoch,
                _iso_from_epoch(observed_epoch),
                bikes,
                mechanical,
                ebikes,
                docks,
                0,
                0,
                _bool_int(getattr(row, "is_installed", 0)),
                _bool_int(getattr(row, "is_renting", 0)),
                _bool_int(getattr(row, "is_returning", 0)),
                str(getattr(row, "status", "")),
                bike_ratio,
                dock_ratio,
                HISTORICAL_DENOMINATOR_POLICY,
                source,
            )
        )
    return records


def import_history_csv(
    csv_path: str | Path,
    sqlite_path: str | Path,
    chunksize: int = 100_000,
    max_rows: int = 0,
    source: str = DEFAULT_SOURCE,
) -> int:
    initialize_database(sqlite_path)
    path = Path(csv_path)
    total_imported = 0
    read_rows = 0
    usecols = [
        "station_id",
        "num_bikes_available",
        "num_bikes_available_types.mechanical",
        "num_bikes_available_types.ebike",
        "num_docks_available",
        "last_updated",
        "is_installed",
        "is_renting",
        "is_returning",
        "status",
    ]

    with sqlite3.connect(sqlite_path) as conn:
        for chunk in pd.read_csv(path, usecols=usecols, chunksize=chunksize):
            chunk = chunk.rename(
                columns={
                    "num_bikes_available_types.mechanical": (
                        "num_bikes_available_types_mechanical"
                    ),
                    "num_bikes_available_types.ebike": "num_bikes_available_types_ebike",
                }
            )
            if max_rows and read_rows + len(chunk) > max_rows:
                chunk = chunk.head(max_rows - read_rows)
            if chunk.empty:
                break

            records = _records_from_chunk(chunk, source)
            conn.executemany(
                """
                insert or ignore into observations (
                    station_id, observed_at_epoch, observed_at_iso, bikes_available,
                    mechanical_available, ebikes_available, docks_available,
                    disabled_vehicles, disabled_docks, is_installed, is_renting,
                    is_returning, status, bike_availability_ratio,
                    dock_availability_ratio, denominator_policy, source
                )
                values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                records,
            )
            conn.commit()
            imported = conn.total_changes - total_imported
            total_imported = conn.total_changes
            read_rows += len(chunk)
            if max_rows and read_rows >= max_rows:
                break

    return total_imported


def download_archive(url: str, data_dir: str | Path) -> Path:
    target_dir = Path(data_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    archive_path = target_dir / "2026_04_Abril_BicingNou_ESTACIONS.7z"
    if archive_path.exists() and archive_path.stat().st_size > 0:
        return archive_path

    request = urllib.request.Request(url, headers={"User-Agent": "bicing-lambda/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response, archive_path.open("wb") as out:
        shutil.copyfileobj(response, out)
    return archive_path


def extract_first_csv(archive_path: str | Path, data_dir: str | Path) -> Path:
    archive = Path(archive_path)
    target_dir = Path(data_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    with py7zr.SevenZipFile(archive, "r") as zf:
        names = [name for name in zf.getnames() if name.lower().endswith(".csv")]
        if not names:
            raise ValueError(f"No CSV files found in {archive}")
        csv_path = target_dir / names[0]
        if not csv_path.exists():
            zf.extract(path=target_dir, targets=[names[0]])
        return csv_path


def write_import_summary(csv_path: Path, sqlite_path: Path, imported: int, summary_path: Path) -> None:
    summary_path.parent.mkdir(parents=True, exist_ok=True)
    with summary_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["csv_path", "sqlite_path", "imported_rows"])
        writer.writeheader()
        writer.writerow(
            {
                "csv_path": str(csv_path),
                "sqlite_path": str(sqlite_path),
                "imported_rows": imported,
            }
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Import Bicing historical station status data.")
    parser.add_argument("--download", action="store_true", help="Download and extract the official 7z.")
    parser.add_argument("--archive-url", default="")
    parser.add_argument("--data-dir", default="data/raw")
    parser.add_argument("--fixture", default="")
    parser.add_argument("--sqlite", default="data/bicing.sqlite")
    parser.add_argument("--chunksize", type=int, default=100_000)
    parser.add_argument("--max-rows", type=int, default=0, help="0 imports all rows.")
    args = parser.parse_args()

    sqlite_path = Path(args.sqlite)
    if args.fixture:
        csv_path = Path(args.fixture)
    elif args.download:
        archive_path = download_archive(args.archive_url, args.data_dir)
        csv_path = extract_first_csv(archive_path, args.data_dir)
    else:
        raise SystemExit("Use --fixture or --download.")

    imported = import_history_csv(
        csv_path=csv_path,
        sqlite_path=sqlite_path,
        chunksize=args.chunksize,
        max_rows=args.max_rows,
    )
    write_import_summary(csv_path, sqlite_path, imported, Path("data/history-import-summary.csv"))
    print(f"Imported {imported} observation rows into {sqlite_path}")


if __name__ == "__main__":
    main()
