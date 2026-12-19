"""food logs get a slot: breakfast, lunch, dinner, snack

Revision ID: d1e2f3a4b5c6
Revises: c1d2e3f4a5b6
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "d1e2f3a4b5c6"
down_revision: Union[str, Sequence[str], None] = "c1d2e3f4a5b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("food_logs", sa.Column("slot", sa.String(length=16), nullable=True))


def downgrade() -> None:
    op.drop_column("food_logs", "slot")
