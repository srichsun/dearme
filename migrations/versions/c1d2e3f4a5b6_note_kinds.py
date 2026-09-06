"""notes get a kind: reflect, sad, grateful

Revision ID: c1d2e3f4a5b6
Revises: b0c1d2e3f4a5
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c1d2e3f4a5b6"
down_revision: Union[str, Sequence[str], None] = "b0c1d2e3f4a5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("meal_notes", sa.Column("kind", sa.String(length=16), nullable=False, server_default="reflect"))


def downgrade() -> None:
    op.drop_column("meal_notes", "kind")
