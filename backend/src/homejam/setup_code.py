"""The code for the first account, which becomes the admin. It is only in the log of the server: on the
internet somebody else could find the empty server first."""

import hmac
import logging
import secrets

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from homejam.models import User

logger = logging.getLogger(__name__)


class SetupCode:
    """New at every start, until there is an account."""

    def __init__(self) -> None:
        self.value = secrets.token_hex(8)

    def announce(self, session_factory: sessionmaker[Session], public_url: str) -> None:
        with session_factory() as db:
            if db.scalar(select(User.id).limit(1)) is None:
                logger.warning(
                    "There is no account yet. Setup code for the first one: %s",
                    self.value,
                    # Behind the #, so that neither a proxy nor the server gets it in an address.
                    extra={"setup_link": f"{public_url}/setup#{self.value}"},
                )

    def matches(self, code: str) -> bool:
        return hmac.compare_digest(code.strip().lower().encode(), self.value.encode())
