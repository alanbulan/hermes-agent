#!/usr/bin/env python3
"""
SQLite State Store for Hermes Agent.

Provides persistent session storage with FTS5 full-text search, replacing
the per-session JSONL file approach. Stores session metadata, full message
history, and model configuration for CLI and gateway sessions.

Key design decisions:
- WAL mode for concurrent readers + one writer (gateway multi-platform)
- FTS5 virtual table for fast text search across all session messages
- Compression-triggered session splitting via parent_session_id chains
- Batch runner and RL trajectories are NOT stored here (separate systems)
- Session source tagging ('cli', 'telegram', 'discord', etc.) for filtering
"""

import base64
import hashlib
import hmac
import json
import logging
import random
import re
import secrets
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from hermes_constants import get_hermes_home
from typing import Any, Callable, Dict, List, Optional, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

def _default_db_path() -> Path:
    return get_hermes_home() / "state.db"


SCHEMA_VERSION = 9

DEFAULT_ENTERPRISE_ROLES: Dict[str, Dict[str, Any]] = {
    "platform_admin": {
        "name": "Platform Administrator",
        "description": "Full administrative access to the Hermes enterprise console.",
        "permissions": [
            "dashboard:view",
            "sessions:view",
            "sessions:delete",
            "logs:view",
            "analytics:view",
            "config:view",
            "config:edit",
            "env:view",
            "env:edit",
            "env:reveal",
            "cron:view",
            "cron:edit",
            "skills:view",
            "skills:edit",
            "users:view",
            "users:edit",
            "roles:view",
            "roles:edit",
            "teams:view",
            "teams:edit",
            "audit:view",
        ],
    },
    "org_admin": {
        "name": "Organization Administrator",
        "description": "Administrative access for day-to-day organization operations.",
        "permissions": [
            "dashboard:view",
            "sessions:view",
            "logs:view",
            "analytics:view",
            "config:view",
            "config:edit",
            "env:view",
            "env:edit",
            "env:reveal",
            "cron:view",
            "cron:edit",
            "skills:view",
            "skills:edit",
            "users:view",
            "roles:view",
            "teams:view",
            "teams:edit",
            "audit:view",
        ],
    },
    "operator": {
        "name": "Operator",
        "description": "Operational access for monitoring and routine runtime changes.",
        "permissions": [
            "dashboard:view",
            "sessions:view",
            "logs:view",
            "analytics:view",
            "config:view",
            "env:view",
            "cron:view",
            "cron:edit",
            "skills:view",
            "teams:view",
            "audit:view",
        ],
    },
    "analyst": {
        "name": "Analyst",
        "description": "Read-focused access for analytics, logs, and audit review.",
        "permissions": [
            "dashboard:view",
            "sessions:view",
            "logs:view",
            "analytics:view",
            "config:view",
            "env:view",
            "skills:view",
            "teams:view",
            "audit:view",
        ],
    },
    "viewer": {
        "name": "Viewer",
        "description": "Read-only access to core enterprise dashboard areas.",
        "permissions": [
            "dashboard:view",
            "sessions:view",
            "logs:view",
            "analytics:view",
            "config:view",
            "env:view",
            "skills:view",
            "teams:view",
        ],
    },
}

ALL_ENTERPRISE_PERMISSIONS: List[str] = sorted(
    {
        permission
        for role in DEFAULT_ENTERPRISE_ROLES.values()
        for permission in role["permissions"]
    }
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    user_id TEXT,
    model TEXT,
    model_config TEXT,
    system_prompt TEXT,
    parent_session_id TEXT,
    started_at REAL NOT NULL,
    ended_at REAL,
    end_reason TEXT,
    message_count INTEGER DEFAULT 0,
    tool_call_count INTEGER DEFAULT 0,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    cache_read_tokens INTEGER DEFAULT 0,
    cache_write_tokens INTEGER DEFAULT 0,
    reasoning_tokens INTEGER DEFAULT 0,
    billing_provider TEXT,
    billing_base_url TEXT,
    billing_mode TEXT,
    estimated_cost_usd REAL,
    actual_cost_usd REAL,
    cost_status TEXT,
    cost_source TEXT,
    pricing_version TEXT,
    title TEXT,
    FOREIGN KEY (parent_session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    role TEXT NOT NULL,
    content TEXT,
    tool_call_id TEXT,
    tool_calls TEXT,
    tool_name TEXT,
    timestamp REAL NOT NULL,
    token_count INTEGER,
    finish_reason TEXT,
    reasoning TEXT,
    reasoning_details TEXT,
    codex_reasoning_items TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_source ON sessions(source);
CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, timestamp);

CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'platform_admin',
    display_name TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    last_login_at REAL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    session_token_hash TEXT NOT NULL UNIQUE,
    expires_at REAL NOT NULL,
    created_at REAL NOT NULL,
    last_seen_at REAL NOT NULL,
    created_ip TEXT,
    user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT,
    detail TEXT,
    created_at REAL NOT NULL,
    ip_address TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON audit_events(actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    permissions TEXT NOT NULL,
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS user_roles (
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    assigned_at REAL NOT NULL,
    PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role_id, user_id);

CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    membership_role TEXT NOT NULL DEFAULT 'member',
    joined_at REAL NOT NULL,
    PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id, team_id);

CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    created_by_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
    created_at REAL NOT NULL,
    last_used_at REAL,
    revoked_at REAL,
    scopes TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_active ON api_tokens(is_active, revoked_at, created_at DESC);
"""

FTS_SQL = """
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content,
    content=messages,
    content_rowid=id
);

CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.id, old.content);
    INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
END;
"""


class SessionDB:
    """
    SQLite-backed session storage with FTS5 search.

    Thread-safe for the common gateway pattern (multiple reader threads,
    single writer via WAL mode). Each method opens its own cursor.
    """

    # ── Write-contention tuning ──
    # With multiple hermes processes (gateway + CLI sessions + worktree agents)
    # all sharing one state.db, WAL write-lock contention causes visible TUI
    # freezes.  SQLite's built-in busy handler uses a deterministic sleep
    # schedule that causes convoy effects under high concurrency.
    #
    # Instead, we keep the SQLite timeout short (1s) and handle retries at the
    # application level with random jitter, which naturally staggers competing
    # writers and avoids the convoy.
    _WRITE_MAX_RETRIES = 15
    _WRITE_RETRY_MIN_S = 0.020   # 20ms
    _WRITE_RETRY_MAX_S = 0.150   # 150ms
    # Attempt a PASSIVE WAL checkpoint every N successful writes.
    _CHECKPOINT_EVERY_N_WRITES = 50

    def __init__(self, db_path: Path = None):
        self.db_path = db_path or _default_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

        self._lock = threading.Lock()
        self._write_count = 0
        self._conn = sqlite3.connect(
            str(self.db_path),
            check_same_thread=False,
            # Short timeout — application-level retry with random jitter
            # handles contention instead of sitting in SQLite's internal
            # busy handler for up to 30s.
            timeout=1.0,
            # Autocommit mode: Python's default isolation_level="" auto-starts
            # transactions on DML, which conflicts with our explicit
            # BEGIN IMMEDIATE.  None = we manage transactions ourselves.
            isolation_level=None,
        )
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")

        self._init_schema()
        self.bootstrap_enterprise_defaults()

    # ── Core write helper ──

    def _execute_write(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        """Execute a write transaction with BEGIN IMMEDIATE and jitter retry.

        *fn* receives the connection and should perform INSERT/UPDATE/DELETE
        statements.  The caller must NOT call ``commit()`` — that's handled
        here after *fn* returns.

        BEGIN IMMEDIATE acquires the WAL write lock at transaction start
        (not at commit time), so lock contention surfaces immediately.
        On ``database is locked``, we release the Python lock, sleep a
        random 20-150ms, and retry — breaking the convoy pattern that
        SQLite's built-in deterministic backoff creates.

        Returns whatever *fn* returns.
        """
        last_err: Optional[Exception] = None
        for attempt in range(self._WRITE_MAX_RETRIES):
            try:
                with self._lock:
                    self._conn.execute("BEGIN IMMEDIATE")
                    try:
                        result = fn(self._conn)
                        self._conn.commit()
                    except BaseException:
                        try:
                            self._conn.rollback()
                        except Exception:
                            pass
                        raise
                # Success — periodic best-effort checkpoint.
                self._write_count += 1
                if self._write_count % self._CHECKPOINT_EVERY_N_WRITES == 0:
                    self._try_wal_checkpoint()
                return result
            except sqlite3.OperationalError as exc:
                err_msg = str(exc).lower()
                if "locked" in err_msg or "busy" in err_msg:
                    last_err = exc
                    if attempt < self._WRITE_MAX_RETRIES - 1:
                        jitter = random.uniform(
                            self._WRITE_RETRY_MIN_S,
                            self._WRITE_RETRY_MAX_S,
                        )
                        time.sleep(jitter)
                        continue
                # Non-lock error or retries exhausted — propagate.
                raise
        # Retries exhausted (shouldn't normally reach here).
        raise last_err or sqlite3.OperationalError(
            "database is locked after max retries"
        )

    def _try_wal_checkpoint(self) -> None:
        """Best-effort PASSIVE WAL checkpoint.  Never blocks, never raises.

        Flushes committed WAL frames back into the main DB file for any
        frames that no other connection currently needs.  Keeps the WAL
        from growing unbounded when many processes hold persistent
        connections.
        """
        try:
            with self._lock:
                result = self._conn.execute(
                    "PRAGMA wal_checkpoint(PASSIVE)"
                ).fetchone()
                if result and result[1] > 0:
                    logger.debug(
                        "WAL checkpoint: %d/%d pages checkpointed",
                        result[2], result[1],
                    )
        except Exception:
            pass  # Best effort — never fatal.

    def close(self):
        """Close the database connection.

        Attempts a PASSIVE WAL checkpoint first so that exiting processes
        help keep the WAL file from growing unbounded.
        """
        with self._lock:
            if self._conn:
                try:
                    self._conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
                except Exception:
                    pass
                self._conn.close()
                self._conn = None

    def _init_schema(self):
        """Create tables and FTS if they don't exist, run migrations."""
        cursor = self._conn.cursor()

        cursor.executescript(SCHEMA_SQL)

        # Check schema version and run migrations
        cursor.execute("SELECT version FROM schema_version LIMIT 1")
        row = cursor.fetchone()
        if row is None:
            cursor.execute("INSERT INTO schema_version (version) VALUES (?)", (SCHEMA_VERSION,))
        else:
            current_version = row["version"] if isinstance(row, sqlite3.Row) else row[0]
            if current_version < 2:
                # v2: add finish_reason column to messages
                try:
                    cursor.execute("ALTER TABLE messages ADD COLUMN finish_reason TEXT")
                except sqlite3.OperationalError:
                    pass  # Column already exists
                cursor.execute("UPDATE schema_version SET version = 2")
            if current_version < 3:
                # v3: add title column to sessions
                try:
                    cursor.execute("ALTER TABLE sessions ADD COLUMN title TEXT")
                except sqlite3.OperationalError:
                    pass  # Column already exists
                cursor.execute("UPDATE schema_version SET version = 3")
            if current_version < 4:
                # v4: add unique index on title (NULLs allowed, only non-NULL must be unique)
                try:
                    cursor.execute(
                        "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_title_unique "
                        "ON sessions(title) WHERE title IS NOT NULL"
                    )
                except sqlite3.OperationalError:
                    pass  # Index already exists
                cursor.execute("UPDATE schema_version SET version = 4")
            if current_version < 5:
                new_columns = [
                    ("cache_read_tokens", "INTEGER DEFAULT 0"),
                    ("cache_write_tokens", "INTEGER DEFAULT 0"),
                    ("reasoning_tokens", "INTEGER DEFAULT 0"),
                    ("billing_provider", "TEXT"),
                    ("billing_base_url", "TEXT"),
                    ("billing_mode", "TEXT"),
                    ("estimated_cost_usd", "REAL"),
                    ("actual_cost_usd", "REAL"),
                    ("cost_status", "TEXT"),
                    ("cost_source", "TEXT"),
                    ("pricing_version", "TEXT"),
                ]
                for name, column_type in new_columns:
                    try:
                        # name and column_type come from the hardcoded tuple above,
                        # not user input. Double-quote identifier escaping is applied
                        # as defense-in-depth; SQLite DDL cannot be parameterized.
                        safe_name = name.replace('"', '""')
                        cursor.execute(f'ALTER TABLE sessions ADD COLUMN "{safe_name}" {column_type}')
                    except sqlite3.OperationalError:
                        pass
                cursor.execute("UPDATE schema_version SET version = 5")
            if current_version < 6:
                # v6: add reasoning columns to messages table — preserves assistant
                # reasoning text and structured reasoning_details across gateway
                # session turns.  Without these, reasoning chains are lost on
                # session reload, breaking multi-turn reasoning continuity for
                # providers that replay reasoning (OpenRouter, OpenAI, Nous).
                for col_name, col_type in [
                    ("reasoning", "TEXT"),
                    ("reasoning_details", "TEXT"),
                    ("codex_reasoning_items", "TEXT"),
                ]:
                    try:
                        safe = col_name.replace('"', '""')
                        cursor.execute(
                            f'ALTER TABLE messages ADD COLUMN "{safe}" {col_type}'
                        )
                    except sqlite3.OperationalError:
                        pass  # Column already exists
                cursor.execute("UPDATE schema_version SET version = 6")
            if current_version < 7:
                cursor.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS admin_users (
                        id TEXT PRIMARY KEY,
                        username TEXT NOT NULL UNIQUE,
                        password_hash TEXT NOT NULL,
                        role TEXT NOT NULL DEFAULT 'platform_admin',
                        display_name TEXT,
                        is_active INTEGER NOT NULL DEFAULT 1,
                        created_at REAL NOT NULL,
                        updated_at REAL NOT NULL,
                        last_login_at REAL
                    );

                    CREATE TABLE IF NOT EXISTS auth_sessions (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
                        session_token_hash TEXT NOT NULL UNIQUE,
                        expires_at REAL NOT NULL,
                        created_at REAL NOT NULL,
                        last_seen_at REAL NOT NULL,
                        created_ip TEXT,
                        user_agent TEXT
                    );

                    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
                    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

                    CREATE TABLE IF NOT EXISTS audit_events (
                        id TEXT PRIMARY KEY,
                        actor_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
                        action TEXT NOT NULL,
                        resource_type TEXT NOT NULL,
                        resource_id TEXT,
                        detail TEXT,
                        created_at REAL NOT NULL,
                        ip_address TEXT
                    );

                    CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON audit_events(actor_user_id, created_at DESC);
                    """
                )
                cursor.execute("UPDATE schema_version SET version = 7")
            if current_version < 8:
                cursor.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS roles (
                        id TEXT PRIMARY KEY,
                        slug TEXT NOT NULL UNIQUE,
                        name TEXT NOT NULL,
                        description TEXT,
                        permissions TEXT NOT NULL,
                        is_system INTEGER NOT NULL DEFAULT 0,
                        created_at REAL NOT NULL,
                        updated_at REAL NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_roles (
                        user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
                        role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
                        assigned_at REAL NOT NULL,
                        PRIMARY KEY (user_id, role_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_user_roles_role ON user_roles(role_id, user_id);

                    CREATE TABLE IF NOT EXISTS teams (
                        id TEXT PRIMARY KEY,
                        slug TEXT NOT NULL UNIQUE,
                        name TEXT NOT NULL,
                        description TEXT,
                        created_at REAL NOT NULL,
                        updated_at REAL NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS team_members (
                        team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                        user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
                        membership_role TEXT NOT NULL DEFAULT 'member',
                        joined_at REAL NOT NULL,
                        PRIMARY KEY (team_id, user_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id, team_id);
                    """
                )
                cursor.execute("UPDATE schema_version SET version = 8")
            if current_version < 9:
                cursor.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS api_tokens (
                        id TEXT PRIMARY KEY,
                        token_prefix TEXT NOT NULL,
                        token_hash TEXT NOT NULL UNIQUE,
                        name TEXT NOT NULL,
                        description TEXT,
                        created_by_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
                        created_at REAL NOT NULL,
                        last_used_at REAL,
                        revoked_at REAL,
                        scopes TEXT NOT NULL,
                        is_active INTEGER NOT NULL DEFAULT 1
                    );

                    CREATE INDEX IF NOT EXISTS idx_api_tokens_active ON api_tokens(is_active, revoked_at, created_at DESC);
                    """
                )
                cursor.execute("UPDATE schema_version SET version = 9")

        # Unique title index — always ensure it exists (safe to run after migrations
        # since the title column is guaranteed to exist at this point)
        try:
            cursor.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_title_unique "
                "ON sessions(title) WHERE title IS NOT NULL"
            )
        except sqlite3.OperationalError:
            pass  # Index already exists

        # FTS5 setup (separate because CREATE VIRTUAL TABLE can't be in executescript with IF NOT EXISTS reliably)
        try:
            cursor.execute("SELECT * FROM messages_fts LIMIT 0")
        except sqlite3.OperationalError:
            cursor.executescript(FTS_SQL)

        self._conn.commit()

    # =========================================================================
    # Session lifecycle
    # =========================================================================

    def create_session(
        self,
        session_id: str,
        source: str,
        model: str = None,
        model_config: Dict[str, Any] = None,
        system_prompt: str = None,
        user_id: str = None,
        parent_session_id: str = None,
    ) -> str:
        """Create a new session record. Returns the session_id."""
        def _do(conn):
            conn.execute(
                """INSERT OR IGNORE INTO sessions (id, source, user_id, model, model_config,
                   system_prompt, parent_session_id, started_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    session_id,
                    source,
                    user_id,
                    model,
                    json.dumps(model_config) if model_config else None,
                    system_prompt,
                    parent_session_id,
                    time.time(),
                ),
            )
        self._execute_write(_do)
        return session_id

    def end_session(self, session_id: str, end_reason: str) -> None:
        """Mark a session as ended."""
        def _do(conn):
            conn.execute(
                "UPDATE sessions SET ended_at = ?, end_reason = ? WHERE id = ?",
                (time.time(), end_reason, session_id),
            )
        self._execute_write(_do)

    def reopen_session(self, session_id: str) -> None:
        """Clear ended_at/end_reason so a session can be resumed."""
        def _do(conn):
            conn.execute(
                "UPDATE sessions SET ended_at = NULL, end_reason = NULL WHERE id = ?",
                (session_id,),
            )
        self._execute_write(_do)

    def update_system_prompt(self, session_id: str, system_prompt: str) -> None:
        """Store the full assembled system prompt snapshot."""
        def _do(conn):
            conn.execute(
                "UPDATE sessions SET system_prompt = ? WHERE id = ?",
                (system_prompt, session_id),
            )
        self._execute_write(_do)

    def update_token_counts(
        self,
        session_id: str,
        input_tokens: int = 0,
        output_tokens: int = 0,
        model: str = None,
        cache_read_tokens: int = 0,
        cache_write_tokens: int = 0,
        reasoning_tokens: int = 0,
        estimated_cost_usd: Optional[float] = None,
        actual_cost_usd: Optional[float] = None,
        cost_status: Optional[str] = None,
        cost_source: Optional[str] = None,
        pricing_version: Optional[str] = None,
        billing_provider: Optional[str] = None,
        billing_base_url: Optional[str] = None,
        billing_mode: Optional[str] = None,
        absolute: bool = False,
    ) -> None:
        """Update token counters and backfill model if not already set.

        When *absolute* is False (default), values are **incremented** — use
        this for per-API-call deltas (CLI path).

        When *absolute* is True, values are **set directly** — use this when
        the caller already holds cumulative totals (gateway path, where the
        cached agent accumulates across messages).
        """
        if absolute:
            sql = """UPDATE sessions SET
                   input_tokens = ?,
                   output_tokens = ?,
                   cache_read_tokens = ?,
                   cache_write_tokens = ?,
                   reasoning_tokens = ?,
                   estimated_cost_usd = COALESCE(?, 0),
                   actual_cost_usd = CASE
                       WHEN ? IS NULL THEN actual_cost_usd
                       ELSE ?
                   END,
                   cost_status = COALESCE(?, cost_status),
                   cost_source = COALESCE(?, cost_source),
                   pricing_version = COALESCE(?, pricing_version),
                   billing_provider = COALESCE(billing_provider, ?),
                   billing_base_url = COALESCE(billing_base_url, ?),
                   billing_mode = COALESCE(billing_mode, ?),
                   model = COALESCE(model, ?)
                   WHERE id = ?"""
        else:
            sql = """UPDATE sessions SET
                   input_tokens = input_tokens + ?,
                   output_tokens = output_tokens + ?,
                   cache_read_tokens = cache_read_tokens + ?,
                   cache_write_tokens = cache_write_tokens + ?,
                   reasoning_tokens = reasoning_tokens + ?,
                   estimated_cost_usd = COALESCE(estimated_cost_usd, 0) + COALESCE(?, 0),
                   actual_cost_usd = CASE
                       WHEN ? IS NULL THEN actual_cost_usd
                       ELSE COALESCE(actual_cost_usd, 0) + ?
                   END,
                   cost_status = COALESCE(?, cost_status),
                   cost_source = COALESCE(?, cost_source),
                   pricing_version = COALESCE(?, pricing_version),
                   billing_provider = COALESCE(billing_provider, ?),
                   billing_base_url = COALESCE(billing_base_url, ?),
                   billing_mode = COALESCE(billing_mode, ?),
                   model = COALESCE(model, ?)
                   WHERE id = ?"""
        params = (
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            reasoning_tokens,
            estimated_cost_usd,
            actual_cost_usd,
            actual_cost_usd,
            cost_status,
            cost_source,
            pricing_version,
            billing_provider,
            billing_base_url,
            billing_mode,
            model,
            session_id,
        )
        def _do(conn):
            conn.execute(sql, params)
        self._execute_write(_do)

    def ensure_session(
        self,
        session_id: str,
        source: str = "unknown",
        model: str = None,
    ) -> None:
        """Ensure a session row exists, creating it with minimal metadata if absent.

        Used by _flush_messages_to_session_db to recover from a failed
        create_session() call (e.g. transient SQLite lock at agent startup).
        INSERT OR IGNORE is safe to call even when the row already exists.
        """
        def _do(conn):
            conn.execute(
                """INSERT OR IGNORE INTO sessions
                   (id, source, model, started_at)
                   VALUES (?, ?, ?, ?)""",
                (session_id, source, model, time.time()),
            )
        self._execute_write(_do)

    def get_session(self, session_id: str) -> Optional[Dict[str, Any]]:
        """Get a session by ID."""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (session_id,)
            )
            row = cursor.fetchone()
        return dict(row) if row else None

    def resolve_session_id(self, session_id_or_prefix: str) -> Optional[str]:
        """Resolve an exact or uniquely prefixed session ID to the full ID.

        Returns the exact ID when it exists. Otherwise treats the input as a
        prefix and returns the single matching session ID if the prefix is
        unambiguous. Returns None for no matches or ambiguous prefixes.
        """
        exact = self.get_session(session_id_or_prefix)
        if exact:
            return exact["id"]

        escaped = (
            session_id_or_prefix
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
        )
        with self._lock:
            cursor = self._conn.execute(
                "SELECT id FROM sessions WHERE id LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT 2",
                (f"{escaped}%",),
            )
            matches = [row["id"] for row in cursor.fetchall()]
        if len(matches) == 1:
            return matches[0]
        return None

    # Maximum length for session titles
    MAX_TITLE_LENGTH = 100

    @staticmethod
    def sanitize_title(title: Optional[str]) -> Optional[str]:
        """Validate and sanitize a session title.

        - Strips leading/trailing whitespace
        - Removes ASCII control characters (0x00-0x1F, 0x7F) and problematic
          Unicode control chars (zero-width, RTL/LTR overrides, etc.)
        - Collapses internal whitespace runs to single spaces
        - Normalizes empty/whitespace-only strings to None
        - Enforces MAX_TITLE_LENGTH

        Returns the cleaned title string or None.
        Raises ValueError if the title exceeds MAX_TITLE_LENGTH after cleaning.
        """
        if not title:
            return None

        # Remove ASCII control characters (0x00-0x1F, 0x7F) but keep
        # whitespace chars (\t=0x09, \n=0x0A, \r=0x0D) so they can be
        # normalized to spaces by the whitespace collapsing step below
        cleaned = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', title)

        # Remove problematic Unicode control characters:
        # - Zero-width chars (U+200B-U+200F, U+FEFF)
        # - Directional overrides (U+202A-U+202E, U+2066-U+2069)
        # - Object replacement (U+FFFC), interlinear annotation (U+FFF9-U+FFFB)
        cleaned = re.sub(
            r'[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufffc\ufff9-\ufffb]',
            '', cleaned,
        )

        # Collapse internal whitespace runs and strip
        cleaned = re.sub(r'\s+', ' ', cleaned).strip()

        if not cleaned:
            return None

        if len(cleaned) > SessionDB.MAX_TITLE_LENGTH:
            raise ValueError(
                f"Title too long ({len(cleaned)} chars, max {SessionDB.MAX_TITLE_LENGTH})"
            )

        return cleaned

    def set_session_title(self, session_id: str, title: str) -> bool:
        """Set or update a session's title.

        Returns True if session was found and title was set.
        Raises ValueError if title is already in use by another session,
        or if the title fails validation (too long, invalid characters).
        Empty/whitespace-only strings are normalized to None (clearing the title).
        """
        title = self.sanitize_title(title)
        def _do(conn):
            if title:
                # Check uniqueness (allow the same session to keep its own title)
                cursor = conn.execute(
                    "SELECT id FROM sessions WHERE title = ? AND id != ?",
                    (title, session_id),
                )
                conflict = cursor.fetchone()
                if conflict:
                    raise ValueError(
                        f"Title '{title}' is already in use by session {conflict['id']}"
                    )
            cursor = conn.execute(
                "UPDATE sessions SET title = ? WHERE id = ?",
                (title, session_id),
            )
            return cursor.rowcount
        rowcount = self._execute_write(_do)
        return rowcount > 0

    def get_session_title(self, session_id: str) -> Optional[str]:
        """Get the title for a session, or None."""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT title FROM sessions WHERE id = ?", (session_id,)
            )
            row = cursor.fetchone()
        return row["title"] if row else None

    def get_session_by_title(self, title: str) -> Optional[Dict[str, Any]]:
        """Look up a session by exact title. Returns session dict or None."""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM sessions WHERE title = ?", (title,)
            )
            row = cursor.fetchone()
        return dict(row) if row else None

    def resolve_session_by_title(self, title: str) -> Optional[str]:
        """Resolve a title to a session ID, preferring the latest in a lineage.

        If the exact title exists, returns that session's ID.
        If not, searches for "title #N" variants and returns the latest one.
        If the exact title exists AND numbered variants exist, returns the
        latest numbered variant (the most recent continuation).
        """
        # First try exact match
        exact = self.get_session_by_title(title)

        # Also search for numbered variants: "title #2", "title #3", etc.
        # Escape SQL LIKE wildcards (%, _) in the title to prevent false matches
        escaped = title.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        with self._lock:
            cursor = self._conn.execute(
                "SELECT id, title, started_at FROM sessions "
                "WHERE title LIKE ? ESCAPE '\\' ORDER BY started_at DESC",
                (f"{escaped} #%",),
            )
            numbered = cursor.fetchall()

        if numbered:
            # Return the most recent numbered variant
            return numbered[0]["id"]
        elif exact:
            return exact["id"]
        return None

    def get_next_title_in_lineage(self, base_title: str) -> str:
        """Generate the next title in a lineage (e.g., "my session" → "my session #2").

        Strips any existing " #N" suffix to find the base name, then finds
        the highest existing number and increments.
        """
        # Strip existing #N suffix to find the true base
        match = re.match(r'^(.*?) #(\d+)$', base_title)
        if match:
            base = match.group(1)
        else:
            base = base_title

        # Find all existing numbered variants
        # Escape SQL LIKE wildcards (%, _) in the base to prevent false matches
        escaped = base.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        with self._lock:
            cursor = self._conn.execute(
                "SELECT title FROM sessions WHERE title = ? OR title LIKE ? ESCAPE '\\'",
                (base, f"{escaped} #%"),
            )
            existing = [row["title"] for row in cursor.fetchall()]

        if not existing:
            return base  # No conflict, use the base name as-is

        # Find the highest number
        max_num = 1  # The unnumbered original counts as #1
        for t in existing:
            m = re.match(r'^.* #(\d+)$', t)
            if m:
                max_num = max(max_num, int(m.group(1)))

        return f"{base} #{max_num + 1}"

    def list_sessions_rich(
        self,
        source: str = None,
        exclude_sources: List[str] = None,
        limit: int = 20,
        offset: int = 0,
        include_children: bool = False,
    ) -> List[Dict[str, Any]]:
        """List sessions with preview (first user message) and last active timestamp.

        Returns dicts with keys: id, source, model, title, started_at, ended_at,
        message_count, preview (first 60 chars of first user message),
        last_active (timestamp of last message).

        Uses a single query with correlated subqueries instead of N+2 queries.

        By default, child sessions (subagent runs, compression continuations)
        are excluded.  Pass ``include_children=True`` to include them.
        """
        where_clauses = []
        params = []

        if not include_children:
            where_clauses.append("s.parent_session_id IS NULL")

        if source:
            where_clauses.append("s.source = ?")
            params.append(source)
        if exclude_sources:
            placeholders = ",".join("?" for _ in exclude_sources)
            where_clauses.append(f"s.source NOT IN ({placeholders})")
            params.extend(exclude_sources)

        where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
        query = f"""
            SELECT s.*,
                COALESCE(
                    (SELECT SUBSTR(REPLACE(REPLACE(m.content, X'0A', ' '), X'0D', ' '), 1, 63)
                     FROM messages m
                     WHERE m.session_id = s.id AND m.role = 'user' AND m.content IS NOT NULL
                     ORDER BY m.timestamp, m.id LIMIT 1),
                    ''
                ) AS _preview_raw,
                COALESCE(
                    (SELECT MAX(m2.timestamp) FROM messages m2 WHERE m2.session_id = s.id),
                    s.started_at
                ) AS last_active
            FROM sessions s
            {where_sql}
            ORDER BY s.started_at DESC
            LIMIT ? OFFSET ?
        """
        params.extend([limit, offset])
        with self._lock:
            cursor = self._conn.execute(query, params)
            rows = cursor.fetchall()
        sessions = []
        for row in rows:
            s = dict(row)
            # Build the preview from the raw substring
            raw = s.pop("_preview_raw", "").strip()
            if raw:
                text = raw[:60]
                s["preview"] = text + ("..." if len(raw) > 60 else "")
            else:
                s["preview"] = ""
            sessions.append(s)

        return sessions

    # =========================================================================
    # Message storage
    # =========================================================================

    def append_message(
        self,
        session_id: str,
        role: str,
        content: str = None,
        tool_name: str = None,
        tool_calls: Any = None,
        tool_call_id: str = None,
        token_count: int = None,
        finish_reason: str = None,
        reasoning: str = None,
        reasoning_details: Any = None,
        codex_reasoning_items: Any = None,
    ) -> int:
        """
        Append a message to a session. Returns the message row ID.

        Also increments the session's message_count (and tool_call_count
        if role is 'tool' or tool_calls is present).
        """
        # Serialize structured fields to JSON before entering the write txn
        reasoning_details_json = (
            json.dumps(reasoning_details)
            if reasoning_details else None
        )
        codex_items_json = (
            json.dumps(codex_reasoning_items)
            if codex_reasoning_items else None
        )
        tool_calls_json = json.dumps(tool_calls) if tool_calls else None

        # Pre-compute tool call count
        num_tool_calls = 0
        if tool_calls is not None:
            num_tool_calls = len(tool_calls) if isinstance(tool_calls, list) else 1

        def _do(conn):
            cursor = conn.execute(
                """INSERT INTO messages (session_id, role, content, tool_call_id,
                   tool_calls, tool_name, timestamp, token_count, finish_reason,
                   reasoning, reasoning_details, codex_reasoning_items)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    session_id,
                    role,
                    content,
                    tool_call_id,
                    tool_calls_json,
                    tool_name,
                    time.time(),
                    token_count,
                    finish_reason,
                    reasoning,
                    reasoning_details_json,
                    codex_items_json,
                ),
            )
            msg_id = cursor.lastrowid

            # Update counters
            if num_tool_calls > 0:
                conn.execute(
                    """UPDATE sessions SET message_count = message_count + 1,
                       tool_call_count = tool_call_count + ? WHERE id = ?""",
                    (num_tool_calls, session_id),
                )
            else:
                conn.execute(
                    "UPDATE sessions SET message_count = message_count + 1 WHERE id = ?",
                    (session_id,),
                )
            return msg_id

        return self._execute_write(_do)

    def get_messages(self, session_id: str) -> List[Dict[str, Any]]:
        """Load all messages for a session, ordered by timestamp."""
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM messages WHERE session_id = ? ORDER BY timestamp, id",
                (session_id,),
            )
            rows = cursor.fetchall()
        result = []
        for row in rows:
            msg = dict(row)
            if msg.get("tool_calls"):
                try:
                    msg["tool_calls"] = json.loads(msg["tool_calls"])
                except (json.JSONDecodeError, TypeError):
                    logger.warning("Failed to deserialize tool_calls in get_messages, falling back to []")
                    msg["tool_calls"] = []
            result.append(msg)
        return result

    def get_messages_as_conversation(self, session_id: str) -> List[Dict[str, Any]]:
        """
        Load messages in the OpenAI conversation format (role + content dicts).
        Used by the gateway to restore conversation history.
        """
        with self._lock:
            cursor = self._conn.execute(
                "SELECT role, content, tool_call_id, tool_calls, tool_name, "
                "reasoning, reasoning_details, codex_reasoning_items "
                "FROM messages WHERE session_id = ? ORDER BY timestamp, id",
                (session_id,),
            )
            rows = cursor.fetchall()
        messages = []
        for row in rows:
            msg = {"role": row["role"], "content": row["content"]}
            if row["tool_call_id"]:
                msg["tool_call_id"] = row["tool_call_id"]
            if row["tool_name"]:
                msg["tool_name"] = row["tool_name"]
            if row["tool_calls"]:
                try:
                    msg["tool_calls"] = json.loads(row["tool_calls"])
                except (json.JSONDecodeError, TypeError):
                    logger.warning("Failed to deserialize tool_calls in conversation replay, falling back to []")
                    msg["tool_calls"] = []
            # Restore reasoning fields on assistant messages so providers
            # that replay reasoning (OpenRouter, OpenAI, Nous) receive
            # coherent multi-turn reasoning context.
            if row["role"] == "assistant":
                if row["reasoning"]:
                    msg["reasoning"] = row["reasoning"]
                if row["reasoning_details"]:
                    try:
                        msg["reasoning_details"] = json.loads(row["reasoning_details"])
                    except (json.JSONDecodeError, TypeError):
                        logger.warning("Failed to deserialize reasoning_details, falling back to None")
                        msg["reasoning_details"] = None
                if row["codex_reasoning_items"]:
                    try:
                        msg["codex_reasoning_items"] = json.loads(row["codex_reasoning_items"])
                    except (json.JSONDecodeError, TypeError):
                        logger.warning("Failed to deserialize codex_reasoning_items, falling back to None")
                        msg["codex_reasoning_items"] = None
            messages.append(msg)
        return messages

    # =========================================================================
    # Search
    # =========================================================================

    @staticmethod
    def _sanitize_fts5_query(query: str) -> str:
        """Sanitize user input for safe use in FTS5 MATCH queries.

        FTS5 has its own query syntax where characters like ``"``, ``(``, ``)``,
        ``+``, ``*``, ``{``, ``}`` and bare boolean operators (``AND``, ``OR``,
        ``NOT``) have special meaning.  Passing raw user input directly to
        MATCH can cause ``sqlite3.OperationalError``.

        Strategy:
        - Preserve properly paired quoted phrases (``"exact phrase"``)
        - Strip unmatched FTS5-special characters that would cause errors
        - Wrap unquoted hyphenated and dotted terms in quotes so FTS5
          matches them as exact phrases instead of splitting on the
          hyphen/dot (e.g. ``chat-send``, ``P2.2``, ``my-app.config.ts``)
        """
        # Step 1: Extract balanced double-quoted phrases and protect them
        # from further processing via numbered placeholders.
        _quoted_parts: list = []

        def _preserve_quoted(m: re.Match) -> str:
            _quoted_parts.append(m.group(0))
            return f"\x00Q{len(_quoted_parts) - 1}\x00"

        sanitized = re.sub(r'"[^"]*"', _preserve_quoted, query)

        # Step 2: Strip remaining (unmatched) FTS5-special characters
        sanitized = re.sub(r'[+{}()\"^]', " ", sanitized)

        # Step 3: Collapse repeated * (e.g. "***") into a single one,
        # and remove leading * (prefix-only needs at least one char before *)
        sanitized = re.sub(r"\*+", "*", sanitized)
        sanitized = re.sub(r"(^|\s)\*", r"\1", sanitized)

        # Step 4: Remove dangling boolean operators at start/end that would
        # cause syntax errors (e.g. "hello AND" or "OR world")
        sanitized = re.sub(r"(?i)^(AND|OR|NOT)\b\s*", "", sanitized.strip())
        sanitized = re.sub(r"(?i)\s+(AND|OR|NOT)\s*$", "", sanitized.strip())

        # Step 5: Wrap unquoted dotted and/or hyphenated terms in double
        # quotes.  FTS5's tokenizer splits on dots and hyphens, turning
        # ``chat-send`` into ``chat AND send`` and ``P2.2`` into ``p2 AND 2``.
        # Quoting preserves phrase semantics.  A single pass avoids the
        # double-quoting bug that would occur if dotted and hyphenated
        # patterns were applied sequentially (e.g. ``my-app.config``).
        sanitized = re.sub(r"\b(\w+(?:[.-]\w+)+)\b", r'"\1"', sanitized)

        # Step 6: Restore preserved quoted phrases
        for i, quoted in enumerate(_quoted_parts):
            sanitized = sanitized.replace(f"\x00Q{i}\x00", quoted)

        return sanitized.strip()

    def search_messages(
        self,
        query: str,
        source_filter: List[str] = None,
        exclude_sources: List[str] = None,
        role_filter: List[str] = None,
        limit: int = 20,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        """
        Full-text search across session messages using FTS5.

        Supports FTS5 query syntax:
          - Simple keywords: "docker deployment"
          - Phrases: '"exact phrase"'
          - Boolean: "docker OR kubernetes", "python NOT java"
          - Prefix: "deploy*"

        Returns matching messages with session metadata, content snippet,
        and surrounding context (1 message before and after the match).
        """
        if not query or not query.strip():
            return []

        query = self._sanitize_fts5_query(query)
        if not query:
            return []

        # Build WHERE clauses dynamically
        where_clauses = ["messages_fts MATCH ?"]
        params: list = [query]

        if source_filter is not None:
            source_placeholders = ",".join("?" for _ in source_filter)
            where_clauses.append(f"s.source IN ({source_placeholders})")
            params.extend(source_filter)

        if exclude_sources is not None:
            exclude_placeholders = ",".join("?" for _ in exclude_sources)
            where_clauses.append(f"s.source NOT IN ({exclude_placeholders})")
            params.extend(exclude_sources)

        if role_filter:
            role_placeholders = ",".join("?" for _ in role_filter)
            where_clauses.append(f"m.role IN ({role_placeholders})")
            params.extend(role_filter)

        where_sql = " AND ".join(where_clauses)
        params.extend([limit, offset])

        sql = f"""
            SELECT
                m.id,
                m.session_id,
                m.role,
                snippet(messages_fts, 0, '>>>', '<<<', '...', 40) AS snippet,
                m.content,
                m.timestamp,
                m.tool_name,
                s.source,
                s.model,
                s.started_at AS session_started
            FROM messages_fts
            JOIN messages m ON m.id = messages_fts.rowid
            JOIN sessions s ON s.id = m.session_id
            WHERE {where_sql}
            ORDER BY rank
            LIMIT ? OFFSET ?
        """

        with self._lock:
            try:
                cursor = self._conn.execute(sql, params)
            except sqlite3.OperationalError:
                # FTS5 query syntax error despite sanitization — return empty
                return []
            matches = [dict(row) for row in cursor.fetchall()]

        # Add surrounding context (1 message before + after each match).
        # Done outside the lock so we don't hold it across N sequential queries.
        for match in matches:
            try:
                with self._lock:
                    ctx_cursor = self._conn.execute(
                        """SELECT role, content FROM messages
                           WHERE session_id = ? AND id >= ? - 1 AND id <= ? + 1
                           ORDER BY id""",
                        (match["session_id"], match["id"], match["id"]),
                    )
                    context_msgs = [
                        {"role": r["role"], "content": (r["content"] or "")[:200]}
                        for r in ctx_cursor.fetchall()
                    ]
                match["context"] = context_msgs
            except Exception:
                match["context"] = []

        # Remove full content from result (snippet is enough, saves tokens)
        for match in matches:
            match.pop("content", None)

        return matches

    def search_sessions(
        self,
        source: str = None,
        limit: int = 20,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        """List sessions, optionally filtered by source."""
        with self._lock:
            if source:
                cursor = self._conn.execute(
                    "SELECT * FROM sessions WHERE source = ? ORDER BY started_at DESC LIMIT ? OFFSET ?",
                    (source, limit, offset),
                )
            else:
                cursor = self._conn.execute(
                    "SELECT * FROM sessions ORDER BY started_at DESC LIMIT ? OFFSET ?",
                    (limit, offset),
                )
            return [dict(row) for row in cursor.fetchall()]

    # =========================================================================
    # Utility
    # =========================================================================

    def session_count(self, source: str = None) -> int:
        """Count sessions, optionally filtered by source."""
        with self._lock:
            if source:
                cursor = self._conn.execute(
                    "SELECT COUNT(*) FROM sessions WHERE source = ?", (source,)
                )
            else:
                cursor = self._conn.execute("SELECT COUNT(*) FROM sessions")
            return cursor.fetchone()[0]

    def message_count(self, session_id: str = None) -> int:
        """Count messages, optionally for a specific session."""
        with self._lock:
            if session_id:
                cursor = self._conn.execute(
                    "SELECT COUNT(*) FROM messages WHERE session_id = ?", (session_id,)
                )
            else:
                cursor = self._conn.execute("SELECT COUNT(*) FROM messages")
            return cursor.fetchone()[0]

    # =========================================================================
    # Export and cleanup
    # =========================================================================

    def export_session(self, session_id: str) -> Optional[Dict[str, Any]]:
        """Export a single session with all its messages as a dict."""
        session = self.get_session(session_id)
        if not session:
            return None
        messages = self.get_messages(session_id)
        return {**session, "messages": messages}

    def export_all(self, source: str = None) -> List[Dict[str, Any]]:
        """
        Export all sessions (with messages) as a list of dicts.
        Suitable for writing to a JSONL file for backup/analysis.
        """
        sessions = self.search_sessions(source=source, limit=100000)
        results = []
        for session in sessions:
            messages = self.get_messages(session["id"])
            results.append({**session, "messages": messages})
        return results

    def clear_messages(self, session_id: str) -> None:
        """Delete all messages for a session and reset its counters."""
        def _do(conn):
            conn.execute(
                "DELETE FROM messages WHERE session_id = ?", (session_id,)
            )
            conn.execute(
                "UPDATE sessions SET message_count = 0, tool_call_count = 0 WHERE id = ?",
                (session_id,),
            )
        self._execute_write(_do)

    def delete_session(self, session_id: str) -> bool:
        """Delete a session and all its messages.

        Child sessions are orphaned (parent_session_id set to NULL) rather
        than cascade-deleted, so they remain accessible independently.
        Returns True if the session was found and deleted.
        """
        def _do(conn):
            cursor = conn.execute(
                "SELECT COUNT(*) FROM sessions WHERE id = ?", (session_id,)
            )
            if cursor.fetchone()[0] == 0:
                return False
            # Orphan child sessions so FK constraint is satisfied
            conn.execute(
                "UPDATE sessions SET parent_session_id = NULL "
                "WHERE parent_session_id = ?",
                (session_id,),
            )
            conn.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
            conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
            return True
        return self._execute_write(_do)

    def prune_sessions(self, older_than_days: int = 90, source: str = None) -> int:
        """Delete sessions older than N days. Returns count of deleted sessions.

        Only prunes ended sessions (not active ones).  Child sessions outside
        the prune window are orphaned (parent_session_id set to NULL) rather
        than cascade-deleted.
        """
        cutoff = time.time() - (older_than_days * 86400)

        def _do(conn):
            if source:
                cursor = conn.execute(
                    """SELECT id FROM sessions
                       WHERE started_at < ? AND ended_at IS NOT NULL AND source = ?""",
                    (cutoff, source),
                )
            else:
                cursor = conn.execute(
                    "SELECT id FROM sessions WHERE started_at < ? AND ended_at IS NOT NULL",
                    (cutoff,),
                )
            session_ids = set(row["id"] for row in cursor.fetchall())

            if not session_ids:
                return 0

            # Orphan any sessions whose parent is about to be deleted
            placeholders = ",".join("?" * len(session_ids))
            conn.execute(
                f"UPDATE sessions SET parent_session_id = NULL "
                f"WHERE parent_session_id IN ({placeholders})",
                list(session_ids),
            )

            for sid in session_ids:
                conn.execute("DELETE FROM messages WHERE session_id = ?", (sid,))
                conn.execute("DELETE FROM sessions WHERE id = ?", (sid,))
            return len(session_ids)

        return self._execute_write(_do)

    # =========================================================================
    # Enterprise admin auth, roles, teams, and audit
    # =========================================================================

    def bootstrap_enterprise_defaults(self) -> None:
        role_ids: Dict[str, str] = {}
        for slug, spec in DEFAULT_ENTERPRISE_ROLES.items():
            role = self.upsert_role(
                slug=slug,
                name=spec["name"],
                description=spec.get("description"),
                permissions=spec.get("permissions", []),
                is_system=True,
            )
            role_ids[slug] = role["id"]

        with self._lock:
            cursor = self._conn.execute("SELECT id, role FROM admin_users")
            users = [dict(row) for row in cursor.fetchall()]
            missing_pairs = []
            for user in users:
                role_id = role_ids.get(self.normalize_slug(user["role"]))
                if role_id is None:
                    continue
                exists = self._conn.execute(
                    "SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = ?",
                    (user["id"], role_id),
                ).fetchone()
                if not exists:
                    missing_pairs.append((user["id"], role_id))

        if not missing_pairs:
            return

        assigned_at = time.time()

        def _do(conn):
            for user_id, role_id in missing_pairs:
                conn.execute(
                    "INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_at) VALUES (?, ?, ?)",
                    (user_id, role_id, assigned_at),
                )

        self._execute_write(_do)

    @staticmethod
    def normalize_slug(value: str) -> str:
        normalized = re.sub(r"[^a-z0-9_]+", "-", str(value or "").strip().lower()).strip("-")
        if not normalized:
            raise ValueError("A slug or name is required")
        return normalized

    @staticmethod
    def _normalize_permissions(permissions: Any) -> List[str]:
        if permissions is None:
            return []
        if isinstance(permissions, str):
            permissions = [permissions]
        cleaned = sorted({str(permission).strip() for permission in permissions if str(permission).strip()})
        return cleaned

    @classmethod
    def _parse_permissions(cls, raw_permissions: Any) -> List[str]:
        if raw_permissions in (None, ""):
            return []
        if isinstance(raw_permissions, list):
            return cls._normalize_permissions(raw_permissions)
        try:
            parsed = json.loads(raw_permissions) if isinstance(raw_permissions, str) else raw_permissions
        except Exception:
            return []
        return cls._normalize_permissions(parsed)

    @classmethod
    def _hydrate_role_row(cls, row: sqlite3.Row | Dict[str, Any] | None) -> Optional[Dict[str, Any]]:
        if row is None:
            return None
        role = dict(row)
        role["permissions"] = cls._parse_permissions(role.get("permissions"))
        role["is_system"] = bool(role.get("is_system", 0))
        role["user_count"] = int(role.get("user_count", 0) or 0)
        role["is_primary"] = bool(role.get("is_primary", 0))
        return role

    @staticmethod
    def hash_password(password: str, salt: Optional[str] = None) -> str:
        if not isinstance(password, str) or len(password) < 8:
            raise ValueError("Password must be at least 8 characters")
        salt_bytes = secrets.token_bytes(16) if salt is None else base64.b64decode(salt)
        derived = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, 120000)
        return f"pbkdf2_sha256$120000${base64.b64encode(salt_bytes).decode('ascii')}${base64.b64encode(derived).decode('ascii')}"

    @staticmethod
    def verify_password(password: str, stored_hash: str) -> bool:
        try:
            algorithm, iterations_raw, salt_b64, digest_b64 = stored_hash.split("$", 3)
            if algorithm != "pbkdf2_sha256":
                return False
            iterations = int(iterations_raw)
            salt_bytes = base64.b64decode(salt_b64)
            expected = base64.b64decode(digest_b64)
            actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, iterations)
            return hmac.compare_digest(actual, expected)
        except Exception:
            return False

    @staticmethod
    def hash_session_token(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def create_role(
        self,
        name: str,
        slug: Optional[str] = None,
        description: Optional[str] = None,
        permissions: Optional[List[str]] = None,
        is_system: bool = False,
    ) -> Dict[str, Any]:
        role_name = str(name or "").strip()
        if not role_name:
            raise ValueError("Role name is required")
        role_slug = self.normalize_slug(slug or role_name)
        if self.get_role_by_slug(role_slug):
            raise ValueError(f"Role already exists: {role_slug}")
        now = time.time()
        normalized_permissions = self._normalize_permissions(permissions)

        def _do(conn):
            conn.execute(
                """INSERT INTO roles (
                       id, slug, name, description, permissions, is_system,
                       created_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    uuid.uuid4().hex,
                    role_slug,
                    role_name,
                    description.strip() if isinstance(description, str) and description.strip() else None,
                    json.dumps(normalized_permissions, ensure_ascii=False),
                    1 if is_system else 0,
                    now,
                    now,
                ),
            )

        self._execute_write(_do)
        created = self.get_role_by_slug(role_slug)
        if created is None:
            raise RuntimeError("Failed to create role")
        return created

    def upsert_role(
        self,
        slug: str,
        name: str,
        description: Optional[str] = None,
        permissions: Optional[List[str]] = None,
        is_system: bool = False,
    ) -> Dict[str, Any]:
        existing = self.get_role_by_slug(slug)
        if existing is None:
            return self.create_role(
                name=name,
                slug=slug,
                description=description,
                permissions=permissions,
                is_system=is_system,
            )

        role_slug = self.normalize_slug(slug)
        role_name = str(name or "").strip()
        if not role_name:
            raise ValueError("Role name is required")
        normalized_permissions = self._normalize_permissions(permissions)
        now = time.time()

        def _do(conn):
            conn.execute(
                """UPDATE roles
                   SET name = ?, description = ?, permissions = ?, is_system = ?, updated_at = ?
                   WHERE slug = ?""",
                (
                    role_name,
                    description.strip() if isinstance(description, str) and description.strip() else None,
                    json.dumps(normalized_permissions, ensure_ascii=False),
                    1 if is_system else 0,
                    now,
                    role_slug,
                ),
            )

        self._execute_write(_do)
        updated = self.get_role_by_slug(role_slug)
        if updated is None:
            raise RuntimeError("Failed to update role")
        return updated

    def get_role(self, role_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT r.*, (
                          SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id
                       ) AS user_count
                   FROM roles r
                   WHERE r.id = ?""",
                (role_id,),
            )
            row = cursor.fetchone()
        return self._hydrate_role_row(row)

    def get_role_by_slug(self, slug: str) -> Optional[Dict[str, Any]]:
        role_slug = self.normalize_slug(slug)
        with self._lock:
            cursor = self._conn.execute(
                """SELECT r.*, (
                          SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id
                       ) AS user_count
                   FROM roles r
                   WHERE r.slug = ?""",
                (role_slug,),
            )
            row = cursor.fetchone()
        return self._hydrate_role_row(row)

    def list_roles(self) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT r.*, COUNT(ur.user_id) AS user_count
                   FROM roles r
                   LEFT JOIN user_roles ur ON ur.role_id = r.id
                   GROUP BY r.id
                   ORDER BY r.is_system DESC, r.name COLLATE NOCASE ASC"""
            )
            rows = cursor.fetchall()
        return [self._hydrate_role_row(row) for row in rows]

    def set_admin_primary_role(self, user_id: str, role_slug: str) -> None:
        normalized_role = self.normalize_slug(role_slug)
        now = time.time()

        def _do(conn):
            conn.execute(
                "UPDATE admin_users SET role = ?, updated_at = ? WHERE id = ?",
                (normalized_role, now, user_id),
            )

        self._execute_write(_do)

    def assign_role_to_user(
        self,
        user_id: str,
        role_slug: str,
        *,
        set_as_primary: bool = False,
    ) -> List[Dict[str, Any]]:
        user = self.get_admin_user(user_id)
        if user is None:
            raise ValueError("Admin user not found")
        role = self.get_role_by_slug(role_slug)
        if role is None:
            raise ValueError("Role not found")
        assigned_at = time.time()
        update_primary = set_as_primary or not user.get("role")

        def _do(conn):
            conn.execute(
                "INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_at) VALUES (?, ?, ?)",
                (user_id, role["id"], assigned_at),
            )
            if update_primary:
                conn.execute(
                    "UPDATE admin_users SET role = ?, updated_at = ? WHERE id = ?",
                    (role["slug"], assigned_at, user_id),
                )

        self._execute_write(_do)
        return self.list_user_roles(user_id)

    def list_user_roles(self, user_id: str) -> List[Dict[str, Any]]:
        user = self.get_admin_user(user_id)
        primary_role = user.get("role") if user else None
        with self._lock:
            cursor = self._conn.execute(
                """SELECT r.*, CASE WHEN r.slug = ? THEN 1 ELSE 0 END AS is_primary
                   FROM user_roles ur
                   JOIN roles r ON r.id = ur.role_id
                   WHERE ur.user_id = ?
                   ORDER BY is_primary DESC, ur.assigned_at ASC, r.name COLLATE NOCASE ASC""",
                (primary_role, user_id),
            )
            rows = cursor.fetchall()
        hydrated = [self._hydrate_role_row(row) for row in rows]
        if hydrated:
            return hydrated
        return []

    def remove_role_from_user(self, user_id: str, role_slug: str) -> bool:
        normalized_role = self.normalize_slug(role_slug)
        assigned_roles = self.list_user_roles(user_id)
        assigned_slugs = [role["slug"] for role in assigned_roles]
        if normalized_role not in assigned_slugs:
            return False
        if len(assigned_slugs) <= 1:
            raise ValueError("Users must retain at least one role")
        role = self.get_role_by_slug(normalized_role)
        if role is None:
            return False
        current_user = self.get_admin_user(user_id)
        current_primary = current_user.get("role") if current_user else None
        now = time.time()

        def _do(conn):
            conn.execute(
                "DELETE FROM user_roles WHERE user_id = ? AND role_id = ?",
                (user_id, role["id"]),
            )
            if current_primary == normalized_role:
                cursor = conn.execute(
                    """SELECT r.slug
                       FROM user_roles ur
                       JOIN roles r ON r.id = ur.role_id
                       WHERE ur.user_id = ?
                       ORDER BY ur.assigned_at ASC, r.name COLLATE NOCASE ASC
                       LIMIT 1""",
                    (user_id,),
                )
                next_role = cursor.fetchone()
                if next_role:
                    conn.execute(
                        "UPDATE admin_users SET role = ?, updated_at = ? WHERE id = ?",
                        (next_role["slug"], now, user_id),
                    )

        self._execute_write(_do)
        return True

    def get_effective_permissions_for_user(self, user_id: str) -> List[str]:
        permissions: set[str] = set()
        for role in self.list_user_roles(user_id):
            permissions.update(role.get("permissions", []))
        return sorted(permissions)

    def get_role_summary_for_user(self, user_id: str) -> Dict[str, Any]:
        roles = self.list_user_roles(user_id)
        primary_role = next((role["slug"] for role in roles if role.get("is_primary")), None)
        if primary_role is None and roles:
            primary_role = roles[0]["slug"]
        return {
            "primary_role": primary_role,
            "role_slugs": [role["slug"] for role in roles],
            "permissions": self.get_effective_permissions_for_user(user_id),
        }

    def create_team(
        self,
        name: str,
        slug: Optional[str] = None,
        description: Optional[str] = None,
    ) -> Dict[str, Any]:
        team_name = str(name or "").strip()
        if not team_name:
            raise ValueError("Team name is required")
        team_slug = self.normalize_slug(slug or team_name)
        if self.get_team_by_slug(team_slug):
            raise ValueError(f"Team already exists: {team_slug}")
        now = time.time()

        def _do(conn):
            conn.execute(
                """INSERT INTO teams (
                       id, slug, name, description, created_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    uuid.uuid4().hex,
                    team_slug,
                    team_name,
                    description.strip() if isinstance(description, str) and description.strip() else None,
                    now,
                    now,
                ),
            )

        self._execute_write(_do)
        created = self.get_team_by_slug(team_slug)
        if created is None:
            raise RuntimeError("Failed to create team")
        return created

    def get_team(self, team_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.*, (
                          SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id
                       ) AS member_count
                   FROM teams t
                   WHERE t.id = ?""",
                (team_id,),
            )
            row = cursor.fetchone()
        if not row:
            return None
        team = dict(row)
        team["member_count"] = int(team.get("member_count", 0) or 0)
        team["members"] = self.list_team_members(team["id"])
        return team

    def get_team_by_slug(self, slug: str) -> Optional[Dict[str, Any]]:
        team_slug = self.normalize_slug(slug)
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.*, (
                          SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id
                       ) AS member_count
                   FROM teams t
                   WHERE t.slug = ?""",
                (team_slug,),
            )
            row = cursor.fetchone()
        if not row:
            return None
        team = dict(row)
        team["member_count"] = int(team.get("member_count", 0) or 0)
        team["members"] = self.list_team_members(team["id"])
        return team

    def list_team_members(self, team_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT u.id, u.username, u.role, u.display_name, u.is_active,
                          tm.membership_role, tm.joined_at
                   FROM team_members tm
                   JOIN admin_users u ON u.id = tm.user_id
                   WHERE tm.team_id = ?
                   ORDER BY tm.joined_at ASC, u.username COLLATE NOCASE ASC""",
                (team_id,),
            )
            return [dict(row) for row in cursor.fetchall()]

    def list_user_team_memberships(self, user_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.id, t.slug, t.name, t.description, tm.membership_role, tm.joined_at
                   FROM team_members tm
                   JOIN teams t ON t.id = tm.team_id
                   WHERE tm.user_id = ?
                   ORDER BY tm.joined_at ASC, t.name COLLATE NOCASE ASC""",
                (user_id,),
            )
            return [dict(row) for row in cursor.fetchall()]

    def list_teams(self) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.*, COUNT(tm.user_id) AS member_count
                   FROM teams t
                   LEFT JOIN team_members tm ON tm.team_id = t.id
                   GROUP BY t.id
                   ORDER BY t.name COLLATE NOCASE ASC"""
            )
            rows = [dict(row) for row in cursor.fetchall()]
        for team in rows:
            team["member_count"] = int(team.get("member_count", 0) or 0)
            team["members"] = self.list_team_members(team["id"])
        return rows

    def add_team_member(
        self,
        team_id: str,
        user_id: str,
        membership_role: str = "member",
    ) -> List[Dict[str, Any]]:
        team = self.get_team(team_id)
        if team is None:
            raise ValueError("Team not found")
        user = self.get_admin_user(user_id)
        if user is None:
            raise ValueError("Admin user not found")
        normalized_membership_role = str(membership_role or "member").strip().lower() or "member"
        joined_at = time.time()

        def _do(conn):
            existing = conn.execute(
                "SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?",
                (team_id, user_id),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE team_members SET membership_role = ? WHERE team_id = ? AND user_id = ?",
                    (normalized_membership_role, team_id, user_id),
                )
            else:
                conn.execute(
                    "INSERT INTO team_members (team_id, user_id, membership_role, joined_at) VALUES (?, ?, ?, ?)",
                    (team_id, user_id, normalized_membership_role, joined_at),
                )

        self._execute_write(_do)
        return self.list_team_members(team_id)

    def remove_team_member(self, team_id: str, user_id: str) -> bool:
        def _do(conn):
            cursor = conn.execute(
                "DELETE FROM team_members WHERE team_id = ? AND user_id = ?",
                (team_id, user_id),
            )
            return cursor.rowcount > 0

        return self._execute_write(_do)

    def create_admin_user(
        self,
        username: str,
        password: str,
        role: str = "platform_admin",
        display_name: Optional[str] = None,
        is_active: bool = True,
    ) -> Dict[str, Any]:
        username = username.strip().lower()
        if not username:
            raise ValueError("Username is required")
        if self.get_admin_user_by_username(username) is not None:
            raise ValueError(f"Admin user already exists: {username}")
        role_slug = self.normalize_slug(role)
        if self.get_role_by_slug(role_slug) is None:
            raise ValueError(f"Role not found: {role_slug}")
        password_hash = self.hash_password(password)
        now = time.time()
        normalized_display_name = str(display_name or "").strip() or username
        user = {
            "id": uuid.uuid4().hex,
            "username": username,
            "password_hash": password_hash,
            "role": role_slug,
            "display_name": normalized_display_name,
            "is_active": 1 if is_active else 0,
            "created_at": now,
            "updated_at": now,
            "last_login_at": None,
        }

        def _do(conn):
            conn.execute(
                """INSERT INTO admin_users (
                       id, username, password_hash, role, display_name, is_active,
                       created_at, updated_at, last_login_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    user["id"],
                    user["username"],
                    user["password_hash"],
                    user["role"],
                    user["display_name"],
                    user["is_active"],
                    user["created_at"],
                    user["updated_at"],
                    user["last_login_at"],
                ),
            )

        self._execute_write(_do)
        if self.get_role_by_slug(role_slug) is not None:
            self.assign_role_to_user(user["id"], role_slug, set_as_primary=True)
        created = self.get_admin_user_by_username(username)
        if created is None:
            raise RuntimeError("Failed to create admin user")
        return created

    def get_admin_user_by_username(self, username: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM admin_users WHERE username = ?",
                (username.strip().lower(),),
            )
            row = cursor.fetchone()
        return dict(row) if row else None

    def get_first_admin_user(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM admin_users ORDER BY created_at ASC LIMIT 1"
            )
            row = cursor.fetchone()
        return dict(row) if row else None

    def get_admin_user(self, user_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                "SELECT * FROM admin_users WHERE id = ?",
                (user_id,),
            )
            row = cursor.fetchone()
        return dict(row) if row else None

    def list_admin_users(self) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                "SELECT id, username, role, display_name, is_active, created_at, updated_at, last_login_at "
                "FROM admin_users ORDER BY created_at ASC"
            )
            users = [dict(row) for row in cursor.fetchall()]
        for user in users:
            user["role_assignments"] = self.list_user_roles(user["id"])
            user["teams"] = self.list_user_team_memberships(user["id"])
        return users

    def admin_user_count(self) -> int:
        with self._lock:
            cursor = self._conn.execute("SELECT COUNT(*) FROM admin_users")
            return cursor.fetchone()[0]

    def update_admin_last_login(self, user_id: str) -> None:
        now = time.time()

        def _do(conn):
            conn.execute(
                "UPDATE admin_users SET last_login_at = ?, updated_at = ? WHERE id = ?",
                (now, now, user_id),
            )

        self._execute_write(_do)

    def authenticate_admin(self, username: str, password: str) -> Optional[Dict[str, Any]]:
        user = self.get_admin_user_by_username(username)
        if not user or not user.get("is_active"):
            return None
        if not self.verify_password(password, user["password_hash"]):
            return None
        return user

    def create_auth_session(
        self,
        user_id: str,
        ttl_seconds: int = 60 * 60 * 12,
        created_ip: Optional[str] = None,
        user_agent: Optional[str] = None,
    ) -> Dict[str, Any]:
        token = secrets.token_urlsafe(32)
        token_hash = self.hash_session_token(token)
        now = time.time()
        session = {
            "id": uuid.uuid4().hex,
            "user_id": user_id,
            "session_token_hash": token_hash,
            "expires_at": now + ttl_seconds,
            "created_at": now,
            "last_seen_at": now,
            "created_ip": created_ip,
            "user_agent": user_agent,
            "token": token,
        }

        def _do(conn):
            conn.execute(
                """INSERT INTO auth_sessions (
                       id, user_id, session_token_hash, expires_at, created_at,
                       last_seen_at, created_ip, user_agent
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    session["id"],
                    session["user_id"],
                    session["session_token_hash"],
                    session["expires_at"],
                    session["created_at"],
                    session["last_seen_at"],
                    session["created_ip"],
                    session["user_agent"],
                ),
            )

        self._execute_write(_do)
        stored = self.get_auth_session(token)
        if stored is None:
            raise RuntimeError("Failed to create auth session")
        stored["token"] = token
        return stored

    def get_auth_session(self, token: str) -> Optional[Dict[str, Any]]:
        token_hash = self.hash_session_token(token)
        now = time.time()
        with self._lock:
            cursor = self._conn.execute(
                """SELECT s.*, u.username, u.role, u.display_name, u.is_active
                   FROM auth_sessions s
                   JOIN admin_users u ON u.id = s.user_id
                   WHERE s.session_token_hash = ?""",
                (token_hash,),
            )
            row = cursor.fetchone()
        if not row:
            return None
        session = dict(row)
        if session["expires_at"] <= now or not session.get("is_active"):
            self.delete_auth_session(token)
            return None
        return session

    def touch_auth_session(self, token: str) -> None:
        token_hash = self.hash_session_token(token)
        now = time.time()

        def _do(conn):
            conn.execute(
                "UPDATE auth_sessions SET last_seen_at = ? WHERE session_token_hash = ?",
                (now, token_hash),
            )

        self._execute_write(_do)

    def delete_auth_session(self, token: str) -> bool:
        token_hash = self.hash_session_token(token)

        def _do(conn):
            cursor = conn.execute(
                "DELETE FROM auth_sessions WHERE session_token_hash = ?",
                (token_hash,),
            )
            return cursor.rowcount > 0

        return self._execute_write(_do)

    def purge_expired_auth_sessions(self) -> int:
        now = time.time()

        def _do(conn):
            cursor = conn.execute(
                "DELETE FROM auth_sessions WHERE expires_at <= ?",
                (now,),
            )
            return cursor.rowcount

        return self._execute_write(_do)

    def record_audit_event(
        self,
        action: str,
        resource_type: str,
        resource_id: Optional[str] = None,
        detail: Optional[Dict[str, Any]] = None,
        actor_user_id: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> Dict[str, Any]:
        event = {
            "id": uuid.uuid4().hex,
            "actor_user_id": actor_user_id,
            "action": action,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "detail": json.dumps(detail, ensure_ascii=False) if detail is not None else None,
            "created_at": time.time(),
            "ip_address": ip_address,
        }

        def _do(conn):
            conn.execute(
                """INSERT INTO audit_events (
                       id, actor_user_id, action, resource_type, resource_id,
                       detail, created_at, ip_address
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    event["id"],
                    event["actor_user_id"],
                    event["action"],
                    event["resource_type"],
                    event["resource_id"],
                    event["detail"],
                    event["created_at"],
                    event["ip_address"],
                ),
            )

        self._execute_write(_do)
        return event

    def list_audit_events(self, limit: int = 100) -> List[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT e.id, e.actor_user_id, e.action, e.resource_type, e.resource_id,
                          e.detail, e.created_at, e.ip_address,
                          u.username AS actor_username, u.display_name AS actor_display_name
                   FROM audit_events e
                   LEFT JOIN admin_users u ON u.id = e.actor_user_id
                   ORDER BY e.created_at DESC
                   LIMIT ?""",
                (limit,),
            )
            rows = [dict(row) for row in cursor.fetchall()]
        for row in rows:
            if row.get("detail"):
                try:
                    row["detail"] = json.loads(row["detail"])
                except Exception:
                    pass
        return rows

    @staticmethod
    def hash_api_token(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def create_api_token(
        self,
        name: str,
        scopes: List[str],
        created_by_user_id: Optional[str],
        description: Optional[str] = None,
    ) -> Dict[str, Any]:
        token_name = str(name or "").strip()
        if not token_name:
            raise ValueError("Token name is required")
        normalized_scopes = self._normalize_permissions(scopes)
        if not normalized_scopes:
            raise ValueError("At least one scope is required")
        raw_token = f"ha_{secrets.token_urlsafe(32)}"
        token_hash = self.hash_api_token(raw_token)
        token_prefix = raw_token[:12]
        now = time.time()
        record = {
            "id": uuid.uuid4().hex,
            "token_prefix": token_prefix,
            "token_hash": token_hash,
            "name": token_name,
            "description": description.strip() if isinstance(description, str) and description.strip() else None,
            "created_by_user_id": created_by_user_id,
            "created_at": now,
            "last_used_at": None,
            "revoked_at": None,
            "scopes": json.dumps(normalized_scopes, ensure_ascii=False),
            "is_active": 1,
        }

        def _do(conn):
            conn.execute(
                """INSERT INTO api_tokens (
                       id, token_prefix, token_hash, name, description, created_by_user_id,
                       created_at, last_used_at, revoked_at, scopes, is_active
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    record["id"],
                    record["token_prefix"],
                    record["token_hash"],
                    record["name"],
                    record["description"],
                    record["created_by_user_id"],
                    record["created_at"],
                    record["last_used_at"],
                    record["revoked_at"],
                    record["scopes"],
                    record["is_active"],
                ),
            )

        self._execute_write(_do)
        created = self.get_api_token(record["id"])
        if created is None:
            raise RuntimeError("Failed to create API token")
        created["token"] = raw_token
        return created

    def _hydrate_api_token_row(self, row: sqlite3.Row | Dict[str, Any] | None) -> Optional[Dict[str, Any]]:
        if row is None:
            return None
        token = dict(row)
        token["scopes"] = self._parse_permissions(token.get("scopes"))
        token["is_active"] = bool(token.get("is_active", 0))
        return token

    def get_api_token(self, token_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.*, u.username AS created_by_username, u.display_name AS created_by_display_name
                   FROM api_tokens t
                   LEFT JOIN admin_users u ON u.id = t.created_by_user_id
                   WHERE t.id = ?""",
                (token_id,),
            )
            row = cursor.fetchone()
        return self._hydrate_api_token_row(row)

    def list_api_tokens(self, include_revoked: bool = True) -> List[Dict[str, Any]]:
        with self._lock:
            if include_revoked:
                cursor = self._conn.execute(
                    """SELECT t.*, u.username AS created_by_username, u.display_name AS created_by_display_name
                       FROM api_tokens t
                       LEFT JOIN admin_users u ON u.id = t.created_by_user_id
                       ORDER BY t.created_at DESC"""
                )
            else:
                cursor = self._conn.execute(
                    """SELECT t.*, u.username AS created_by_username, u.display_name AS created_by_display_name
                       FROM api_tokens t
                       LEFT JOIN admin_users u ON u.id = t.created_by_user_id
                       WHERE t.revoked_at IS NULL AND t.is_active = 1
                       ORDER BY t.created_at DESC"""
                )
            rows = cursor.fetchall()
        return [self._hydrate_api_token_row(row) for row in rows]

    def revoke_api_token(self, token_id: str) -> bool:
        now = time.time()

        def _do(conn):
            cursor = conn.execute(
                "UPDATE api_tokens SET revoked_at = ?, is_active = 0 WHERE id = ? AND revoked_at IS NULL",
                (now, token_id),
            )
            return cursor.rowcount > 0

        return self._execute_write(_do)

    def get_api_token_by_secret(self, token: str) -> Optional[Dict[str, Any]]:
        token_hash = self.hash_api_token(token)
        with self._lock:
            cursor = self._conn.execute(
                """SELECT t.*, u.username AS created_by_username, u.display_name AS created_by_display_name
                   FROM api_tokens t
                   LEFT JOIN admin_users u ON u.id = t.created_by_user_id
                   WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.is_active = 1""",
                (token_hash,),
            )
            row = cursor.fetchone()
        return self._hydrate_api_token_row(row)

    def touch_api_token(self, token_id: str) -> None:
        now = time.time()

        def _do(conn):
            conn.execute(
                "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
                (now, token_id),
            )

        self._execute_write(_do)
