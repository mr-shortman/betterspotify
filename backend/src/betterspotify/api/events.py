"""Server-Sent Events endpoint (SPEC appendix B "Events")."""

from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, Request
from fastapi.sse import EventSourceResponse, ServerSentEvent

from betterspotify.events import EventBus, Subscriber, event_stream
from betterspotify.models import User
from betterspotify.security import current_user

router = APIRouter(prefix="/api", tags=["events"])


@router.get("/events", response_class=EventSourceResponse)
async def events(
    request: Request,
    user: User = Depends(current_user),
) -> AsyncIterator[ServerSentEvent]:
    bus: EventBus = request.app.state.events
    subscriber: Subscriber = bus.subscribe(user.id, user.role == "admin")
    async for sse in event_stream(bus, subscriber):
        yield sse
