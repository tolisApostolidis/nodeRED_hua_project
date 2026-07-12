from __future__ import annotations

import sqlite3
from pathlib import Path


SCHEMA_STATEMENTS = [
    """
    create table if not exists stations (
        station_id text primary key,
        name text not null default '',
        address text not null default '',
        lat real,
        lon real,
        capacity integer not null default 0,
        is_charging_station integer not null default 0,
        updated_at text not null default current_timestamp
    )
    """,
    """
    create table if not exists observations (
        id integer primary key autoincrement,
        station_id text not null,
        observed_at_epoch integer not null,
        observed_at_iso text not null,
        bikes_available integer not null,
        mechanical_available integer not null default 0,
        ebikes_available integer not null default 0,
        docks_available integer not null,
        disabled_vehicles integer not null default 0,
        disabled_docks integer not null default 0,
        is_installed integer not null,
        is_renting integer not null,
        is_returning integer not null,
        status text not null default '',
        bike_availability_ratio real not null,
        dock_availability_ratio real not null,
        denominator_policy text not null default 'station_capacity',
        source text not null,
        inserted_at text not null default current_timestamp,
        unique(station_id, observed_at_epoch, source)
    )
    """,
    """
    create index if not exists idx_observations_station_time
    on observations(station_id, observed_at_epoch)
    """,
    """
    create table if not exists baselines (
        station_id text not null,
        day_type text not null,
        hour integer not null,
        metric text not null,
        warning_cutoff real not null,
        critical_cutoff real not null,
        method text not null,
        sample_count integer not null,
        denominator_policy text not null default 'station_capacity',
        computed_at text not null default current_timestamp,
        primary key(station_id, day_type, hour, metric)
    )
    """,
    """
    create table if not exists subscriptions (
        id integer primary key autoincrement,
        user_label text not null,
        station_id text not null,
        direction text not null check(direction in ('pickup', 'return', 'both')),
        min_severity text not null check(min_severity in ('info', 'warning', 'critical')),
        threshold_profile text not null default 'baseline',
        cooldown_seconds integer not null default 900,
        mqtt_topic text not null,
        created_at text not null default current_timestamp
    )
    """,
    """
    create table if not exists events (
        event_id text primary key,
        station_id text not null,
        event_type text not null,
        severity text not null,
        observed_at text not null,
        payload_json text not null,
        inserted_at text not null default current_timestamp
    )
    """,
    """
    create table if not exists notifications (
        id integer primary key autoincrement,
        subscription_id integer not null,
        event_id text not null,
        station_id text not null,
        event_type text not null,
        mqtt_topic text not null,
        sent_at text not null,
        payload_json text not null
    )
    """,
]


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    existing = conn.execute(f"pragma table_info({table})").fetchall()
    if not any(row[1] == column for row in existing):
        conn.execute(f"alter table {table} add column {column} {definition}")


def initialize_database(sqlite_path: str | Path) -> None:
    path = Path(sqlite_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path) as conn:
        conn.execute("pragma journal_mode = wal")
        conn.execute("pragma foreign_keys = on")
        for statement in SCHEMA_STATEMENTS:
            conn.execute(statement)
        _ensure_column(
            conn,
            "observations",
            "denominator_policy",
            "text not null default 'station_capacity'",
        )
        _ensure_column(
            conn,
            "baselines",
            "denominator_policy",
            "text not null default 'station_capacity'",
        )
        conn.commit()


def connect(sqlite_path: str | Path) -> sqlite3.Connection:
    conn = sqlite3.connect(Path(sqlite_path))
    conn.row_factory = sqlite3.Row
    conn.execute("pragma foreign_keys = on")
    return conn
