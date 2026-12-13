"""
Tiny schema migration, run once on startup (app/main.py).

Base.metadata.create_all() creates tables that are MISSING, but it never changes a table that
already exists. Everyone's PostgreSQL already has a `messages` table from before, so the columns
added later are added here with ALTER TABLE. Each step checks first, so running it again (every
startup) does nothing.

New TABLES (user_keys, chat_key_versions, sealed_chat_keys) need nothing here: create_all makes them.

Owner: Yehia
"""
import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

log = logging.getLogger("chat.migrations")

# (table, column, the SQL type + default that works on both PostgreSQL and SQLite)
ADDED_COLUMNS = [
    ("messages", "kind", "VARCHAR(16) NOT NULL DEFAULT 'text'"),
    ("messages", "reply_to_id", "INTEGER"),
]


def add_missing_columns(engine: Engine) -> list[str]:
    """Add every column in ADDED_COLUMNS that the database does not have yet.
    Returns the "table.column" names it added (empty when the schema is already current)."""
    inspector = inspect(engine)
    added = []
    with engine.begin() as conn:
        for table, column, ddl in ADDED_COLUMNS:
            if not inspector.has_table(table):
                continue  # create_all makes it complete
            existing = {c["name"] for c in inspector.get_columns(table)}
            if column in existing:
                continue
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
            added.append(f"{table}.{column}")
            log.info("Added column %s.%s", table, column)
    return added
