from typing import Any

from alembic import context
from sqlalchemy import Engine, create_engine

from betterspotify.models import Base

config = context.config
target_metadata = Base.metadata


def _include_name(table_name: str | None, referrers: Any, parent_names: Any) -> bool:
    """The FTS5 virtual table and its shadow tables are not models; autogenerate must ignore them."""
    return not (table_name or "").startswith("tracks_fts")


def _engine() -> Engine:
    engine = config.attributes.get("engine")
    if engine is not None:
        return engine
    # CLI use (`alembic revision --autogenerate`): DATABASE_URL from alembic.ini or -x url=...
    url = context.get_x_argument(as_dictionary=True).get("url") or config.get_main_option("sqlalchemy.url")
    if not url:
        raise RuntimeError("No database URL: pass -x url=sqlite:///path/to.db")
    return create_engine(url)


def run_migrations_online() -> None:
    with _engine().connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=True,
            include_name=_include_name,
        )
        with context.begin_transaction():
            context.run_migrations()
        connection.commit()


run_migrations_online()
