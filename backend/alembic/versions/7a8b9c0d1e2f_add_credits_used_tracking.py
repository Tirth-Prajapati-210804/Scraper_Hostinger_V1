"""Add credits_used tracking to scrape_logs and collection_runs.

Revision ID: 7a8b9c0d1e2f
Revises: 6f7a8b9c0d1e
Create Date: 2026-11-28 18:05:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "7a8b9c0d1e2f"
down_revision = "6f7a8b9c0d1e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "scrape_logs",
        sa.Column("credits_used", sa.Float(), nullable=True),
    )
    op.add_column(
        "collection_runs",
        sa.Column("credits_used", sa.Float(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("collection_runs", "credits_used")
    op.drop_column("scrape_logs", "credits_used")
